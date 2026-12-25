#!/usr/bin/env bash
# Lapcraft verification harness. See ../SKILL.md for the full recipe.
#
#   verify.sh up                 launch an isolated instance (mirror + local Convex + Vite + headless Chrome)
#   verify.sh doctor             read-only health check of the instance
#   verify.sh sync               copy working-tree edits into the instance (HMR / convex push pick them up)
#   verify.sh browser <cmd> ...  drive the headless browser (see browser.mjs)
#   verify.sh convex <args> ...  run the Convex CLI against the instance's own deployment
#   verify.sh fixtures [dir]     (re)generate the GPX/TCX fixtures
#   verify.sh env                print the instance's variables as shell exports
#   verify.sh list               list runs on this machine
#   verify.sh down               stop the instance and delete its scratch state (evidence is kept)
#
# Run selection: VERIFY_RUN_ID=<id> picks a run; default is the last one `up` created.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$SCRIPT_DIR/../../../.." && pwd)"
VERIFY_HOME="${LAPCRAFT_VERIFY_HOME:-${XDG_CACHE_HOME:-$HOME/.cache}/lapcraft-verify}"
TOOLS_DIR="$VERIFY_HOME/tools"
PLAYWRIGHT_CORE_VERSION="1.66.1"

die() { echo "verify: $*" >&2; exit 1; }
log() { echo "verify: $*" >&2; }

run_id() {
  if [[ -n "${VERIFY_RUN_ID:-}" ]]; then echo "$VERIFY_RUN_ID"; return; fi
  [[ -f "$VERIFY_HOME/current" ]] || die "no run selected and no current run; run 'verify.sh up' first"
  cat "$VERIFY_HOME/current"
}

load_run() {
  RUN_ID="$(run_id)"
  RUN_DIR="$VERIFY_HOME/runs/$RUN_ID"
  [[ -f "$RUN_DIR/run.env" ]] || die "run $RUN_ID has no state at $RUN_DIR/run.env (already down?)"
  # shellcheck disable=SC1091
  source "$RUN_DIR/run.env"
}

port_free() { ! ss -ltnH "sport = :$1" | grep -q .; }

free_port() {
  local p="$1"
  while ! port_free "$p"; do p=$((p + 1)); done
  echo "$p"
}

# Pick N consecutive-ish free ports starting at $1, never handing out the same port twice.
pick_ports() {
  local start="$1" count="$2" out=() p="$1"
  for ((i = 0; i < count; i++)); do
    p="$(free_port "$p")"
    out+=("$p")
    p=$((p + 1))
  done
  echo "${out[@]}"
}

wait_for() { # wait_for <seconds> <description> <command...>
  local secs="$1" what="$2"; shift 2
  local deadline=$((SECONDS + secs))
  until "$@" >/dev/null 2>&1; do
    ((SECONDS < deadline)) || return 1
    sleep 1
  done
  log "$what: ready"
}

# Every service runs in its own session (setsid). Sessions, not process groups, are the
# unit of ownership: pnpm 12 moves the script it runs into a new process group, but
# nothing here leaves the session, so "kill the session" is exactly "kill what we started".
session_pids() { ps -eo pid=,sid= | awk -v s="$1" '$2 == s { print $1 }'; }

# A session belongs to this run only if one of its processes runs inside RUN_DIR (cwd or
# command line). Guards against reused ids after a reboot.
owned_session() {
  local sid="$1" pid cwd cmd
  [[ -n "$sid" ]] || return 1
  for pid in $(session_pids "$sid"); do
    cwd="$(readlink "/proc/$pid/cwd" 2>/dev/null || true)"
    cmd="$(tr '\0' ' ' 2>/dev/null <"/proc/$pid/cmdline" || true)"
    [[ "$cwd" == "$RUN_DIR"* || "$cmd" == *"$RUN_DIR"* ]] && return 0
  done
  return 1
}

start_session() { # start_session <name> <cwd> <logfile> <command...>  -> echoes the session id
  local name="$1" cwd="$2" logfile="$3"; shift 3
  (cd "$cwd" && exec setsid "$@" >"$logfile" 2>&1 </dev/null) &
  local pid=$!
  sleep 0.5
  local sid; sid="$(ps -o sid= -p "$pid" 2>/dev/null | tr -d ' ')"
  [[ -n "$sid" ]] || die "$name exited immediately; see $logfile"
  echo "$sid"
}

stop_session() { # TERM every process in the session, wait up to 10 s, then KILL what is left
  local sid="$1" pids
  owned_session "$sid" || return 0
  pids="$(session_pids "$sid")"
  [[ -n "$pids" ]] && kill -TERM $pids 2>/dev/null || true
  for _ in $(seq 1 20); do
    [[ -z "$(session_pids "$sid")" ]] && return 0
    sleep 0.5
  done
  pids="$(session_pids "$sid")"
  [[ -n "$pids" ]] && kill -KILL $pids 2>/dev/null || true
}

chrome_bin() {
  if [[ -n "${CHROME_BIN:-}" ]]; then echo "$CHROME_BIN"; return; fi
  local c
  for c in google-chrome google-chrome-stable chromium chromium-browser; do
    command -v "$c" >/dev/null && { command -v "$c"; return; }
  done
  c="$(ls -d "$HOME"/.cache/ms-playwright/chromium-*/chrome-linux*/chrome 2>/dev/null | sort -V | tail -1 || true)"
  [[ -n "$c" ]] && { echo "$c"; return; }
  die "no Chrome/Chromium found; set CHROME_BIN"
}

ensure_tools() {
  if [[ ! -f "$TOOLS_DIR/node_modules/playwright-core/package.json" ]]; then
    log "installing playwright-core@$PLAYWRIGHT_CORE_VERSION into $TOOLS_DIR (one-time)"
    mkdir -p "$TOOLS_DIR"
    npm install --silent --no-audit --no-fund --prefix "$TOOLS_DIR" "playwright-core@$PLAYWRIGHT_CORE_VERSION" >&2
  fi
}

# Copy the working tree into $APP_DIR and print the paths whose content changed.
# "Working tree" is what git says it is: tracked + untracked files, minus ignored and
# deleted ones (rsync's own .gitignore parsing gets negations like `!settings.json` wrong).
# Files that left the tree since the last sync are deleted from the mirror, so generated
# and ignored files there (node_modules, .env.local, .convex, src/paraglide) are kept.
# Compares by checksum: tools touch mtimes without changing content.
# Pass -n for a dry run that changes nothing.
mirror_sync() {
  local dry="" list="$RUN_DIR/mirror-files.txt" next
  [[ "${1:-}" == "-n" ]] && dry="-n"
  next="$(mktemp)"
  git -C "$REPO" ls-files -co --exclude-standard --deduplicate \
    | grep -vxFf <(git -C "$REPO" ls-files -d) >"$next" || true
  rsync -a --checksum --itemize-changes $dry --files-from="$next" "$REPO/" "$APP_DIR/" \
    | grep -vE '^\.[df]\.\.t\.|^cd\+\+|^\.d' || true
  if [[ -f "$list" ]]; then
    local gone
    while IFS= read -r gone; do
      echo "*deleting $gone"
      [[ -z "$dry" ]] && rm -f -- "$APP_DIR/$gone"
    done < <(LC_ALL=C comm -23 <(LC_ALL=C sort "$list") <(LC_ALL=C sort "$next"))
  fi
  if [[ -z "$dry" ]]; then mv "$next" "$list"; else rm -f "$next"; fi
}

write_state() {
  cat >"$RUN_DIR/run.env" <<EOF
RUN_ID=$RUN_ID
RUN_DIR=$RUN_DIR
APP_DIR=$APP_DIR
EVIDENCE_DIR=$EVIDENCE_DIR
APP_PORT=$APP_PORT
APP_URL=http://127.0.0.1:$APP_PORT
CONVEX_PORT=$CONVEX_PORT
CONVEX_SITE_PORT=$CONVEX_SITE_PORT
CONVEX_URL=http://127.0.0.1:$CONVEX_PORT
CONVEX_SITE_URL=http://127.0.0.1:$CONVEX_SITE_PORT
CDP_PORT=$CDP_PORT
CDP_URL=http://127.0.0.1:$CDP_PORT
CONVEX_SID=${CONVEX_SID:-}
VITE_SID=${VITE_SID:-}
CHROME_SID=${CHROME_SID:-}
EOF
}

# Optional secrets for features that call external services. Lines from
# <repo>/.env.verify.local are appended to the instance's .env.local (Vite side);
# keys listed in CONVEX_SIDE_KEYS are also set on the instance's Convex deployment.
CONVEX_SIDE_KEYS="STRAVA_CLIENT_ID STRAVA_CLIENT_SECRET STRIPE_WEBHOOK_CONVEX_SECRET"
apply_passthrough_env() {
  local f="$REPO/.env.verify.local"
  [[ -f "$f" ]] || return 0
  log "applying optional secrets from .env.verify.local"
  grep -vE '^\s*(#|$)|^(CONVEX_DEPLOYMENT|VITE_CONVEX_URL|VITE_CONVEX_SITE_URL|VITE_SITE_URL|SITE_URL)=' "$f" >>"$APP_DIR/.env.local" || true
  local key val
  for key in $CONVEX_SIDE_KEYS; do
    val="$(grep -E "^$key=" "$f" | tail -1 | cut -d= -f2- || true)"
    [[ -n "$val" ]] && (cd "$APP_DIR" && npx convex env set "$key" "$val" >/dev/null) && log "convex env $key set"
  done
}

cmd_up() {
  for bin in rsync setsid ss curl pnpm npx openssl; do command -v "$bin" >/dev/null || die "missing $bin"; done
  local node_major; node_major="$(node -p 'process.versions.node.split(".")[0]')"
  ((node_major >= 22)) || die "node $node_major is too old; repo targets $(cat "$REPO/.nvmrc")"
  ((node_major >= $(cat "$REPO/.nvmrc"))) || log "warning: node $node_major, repo targets $(cat "$REPO/.nvmrc")"

  RUN_ID="${VERIFY_RUN_ID:-$(date +%Y%m%d-%H%M%S)-$$}"
  RUN_DIR="$VERIFY_HOME/runs/$RUN_ID"
  APP_DIR="$RUN_DIR/app"
  EVIDENCE_DIR="$REPO/.context/verify/$RUN_ID"
  [[ ! -e "$RUN_DIR" ]] || die "run $RUN_ID already exists"
  mkdir -p "$APP_DIR" "$EVIDENCE_DIR/logs"
  local LOGS="$EVIDENCE_DIR/logs"

  # Ports stay clear of the defaults (3000 app, 3210/3211 Convex, 6790 dashboard) so a
  # developer's own `pnpm dev` / `convex dev` are never touched.
  read -r APP_PORT <<<"$(pick_ports 3400 1)"
  read -r CONVEX_PORT CONVEX_SITE_PORT <<<"$(pick_ports 3410 2)"
  read -r CDP_PORT <<<"$(pick_ports 9400 1)"
  write_state
  echo "$RUN_ID" >"$VERIFY_HOME/current"
  log "run $RUN_ID  app :$APP_PORT  convex :$CONVEX_PORT/:$CONVEX_SITE_PORT  cdp :$CDP_PORT"

  log "mirroring working tree -> $APP_DIR"
  mirror_sync >/dev/null

  log "installing dependencies in mirror (offline from the pnpm store when possible)"
  (cd "$APP_DIR" && { pnpm install --frozen-lockfile --offline >"$LOGS/install.log" 2>&1 \
    || pnpm install --frozen-lockfile >>"$LOGS/install.log" 2>&1; }) || die "pnpm install failed; see $LOGS/install.log"

  log "provisioning a local anonymous Convex deployment"
  local CONVEX_FLAGS=(--local --local-cloud-port "$CONVEX_PORT" --local-site-port "$CONVEX_SITE_PORT" --typecheck disable)
  # The first push fails by design: convex/http.ts needs SITE_URL, which can only be set
  # once the deployment exists. The deployment and .env.local survive the failed push.
  (cd "$APP_DIR" && CONVEX_AGENT_MODE=anonymous npx convex dev --once "${CONVEX_FLAGS[@]}" >"$LOGS/convex-provision.log" 2>&1) || true
  grep -q '^CONVEX_DEPLOYMENT=anonymous:' "$APP_DIR/.env.local" 2>/dev/null \
    || die "Convex provisioning did not write an anonymous deployment; see $LOGS/convex-provision.log"
  (cd "$APP_DIR" && npx convex env set SITE_URL "http://127.0.0.1:$APP_PORT" >/dev/null \
    && npx convex env set BETTER_AUTH_SECRET "$(openssl rand -base64 32)" >/dev/null) \
    || die "could not set Convex env vars"
  echo "VITE_SITE_URL=http://127.0.0.1:$APP_PORT" >>"$APP_DIR/.env.local"
  apply_passthrough_env

  log "starting convex dev"
  CONVEX_SID="$(start_session convex "$APP_DIR" "$LOGS/convex.log" env CONVEX_AGENT_MODE=anonymous npx convex dev "${CONVEX_FLAGS[@]}" --tail-logs always)"
  write_state
  wait_for 180 "convex functions" grep -q "Convex functions ready" "$LOGS/convex.log" \
    || die "convex dev never became ready; see $LOGS/convex.log"

  # The repo's own dev command: compiles src/paraglide/ (scripts/compile-i18n.mjs), then vite dev.
  log "starting pnpm dev"
  VITE_SID="$(start_session vite "$APP_DIR" "$LOGS/vite.log" pnpm dev --host 127.0.0.1 --port "$APP_PORT" --strictPort)"
  write_state
  wait_for 120 "app /api/health" curl -fsS "http://127.0.0.1:$APP_PORT/api/health" \
    || die "app never answered /api/health; see $LOGS/vite.log"
  # First SSR of / compiles the whole client graph; do it now so the first drive is not slow.
  wait_for 120 "app / (SSR warm-up)" curl -fsS -o /dev/null "http://127.0.0.1:$APP_PORT/" \
    || die "app / never rendered; see $LOGS/vite.log"

  log "starting headless Chrome"
  CHROME_SID="$(start_session chrome "$RUN_DIR" "$LOGS/chrome.log" "$(chrome_bin)" --headless=new \
    --remote-debugging-address=127.0.0.1 --remote-debugging-port="$CDP_PORT" \
    --user-data-dir="$RUN_DIR/chrome-profile" --no-first-run --no-default-browser-check \
    --window-size=1440,900 about:blank)"
  write_state
  wait_for 30 "chrome CDP" curl -fsS "http://127.0.0.1:$CDP_PORT/json/version" \
    || die "Chrome never opened CDP; see $LOGS/chrome.log"

  ensure_tools
  node "$SCRIPT_DIR/make-fixtures.mjs" "$EVIDENCE_DIR/fixtures" >/dev/null

  cmd_doctor
  cat <<EOF

Instance up. To target this run from another shell:
  export VERIFY_RUN_ID=$RUN_ID
App:       http://127.0.0.1:$APP_PORT
Evidence:  $EVIDENCE_DIR
Fixtures:  $EVIDENCE_DIR/fixtures
EOF
}

cmd_doctor() {
  load_run
  local ok=0
  check() { # check <label> <command...>
    local label="$1"; shift
    if "$@" >/dev/null 2>&1; then echo "  ok    $label"; else echo "  FAIL  $label"; ok=1; fi
  }
  echo "doctor: run $RUN_ID"
  check "convex dev session $CONVEX_SID is ours" owned_session "$CONVEX_SID"
  check "pnpm dev session $VITE_SID is ours" owned_session "$VITE_SID"
  check "chrome session $CHROME_SID is ours" owned_session "$CHROME_SID"
  check "port $APP_PORT is held by our vite" bash -c "ss -ltnpH 'sport = :$APP_PORT' | grep -q 'pid=' && \
    for p in \$(ss -ltnpH 'sport = :$APP_PORT' | grep -o 'pid=[0-9]*' | cut -d= -f2); do \
      [[ \$(ps -o sid= -p \$p | tr -d ' ') == $VITE_SID ]] && exit 0; done; exit 1"
  check "convex backend answers on :$CONVEX_PORT" curl -fsS "$CONVEX_URL/version"
  check "convex functions pushed (log says ready)" grep -q "Convex functions ready" "$EVIDENCE_DIR/logs/convex.log"
  check "app /api/health is healthy" bash -c "curl -fsS '$APP_URL/api/health' | grep -q '\"status\":\"healthy\"'"
  check "auth chain app->convex->better-auth (/api/auth/ok)" bash -c "curl -fsS '$APP_URL/api/auth/ok' | grep -q '\"ok\":true'"
  check "SITE_URL on deployment matches $APP_URL" bash -c "cd '$APP_DIR' && [[ \$(npx convex env get SITE_URL) == '$APP_URL' ]]"
  check "chrome CDP answers on :$CDP_PORT" curl -fsS "$CDP_URL/json/version"
  check "playwright-core installed" test -f "$TOOLS_DIR/node_modules/playwright-core/package.json"
  local drift
  drift="$(mirror_sync -n | grep -c . || true)"
  if [[ "$drift" == 0 ]]; then echo "  ok    mirror matches working tree"
  else echo "  WARN  mirror differs from working tree in $drift path(s): run 'verify.sh sync'"; fi
  return "$ok"
}

cmd_sync() {
  load_run
  local changes; changes="$(mirror_sync)"
  if [[ -z "$changes" ]]; then log "mirror already up to date"; return; fi
  echo "$changes"
  if grep -qE 'pnpm-lock.yaml|package.json' <<<"$changes"; then
    log "dependencies changed: run 'verify.sh down' then 'verify.sh up' for a fresh install"
  fi
  log "synced; vite HMR and convex dev pick the changes up (watch $EVIDENCE_DIR/logs/convex.log for 'Convex functions ready')"
}

cmd_browser() {
  load_run
  [[ -f "$TOOLS_DIR/node_modules/playwright-core/package.json" ]] || ensure_tools
  APP_URL="$APP_URL" CDP_URL="$CDP_URL" EVIDENCE_DIR="$EVIDENCE_DIR" PLAYWRIGHT_DIR="$TOOLS_DIR/node_modules/playwright-core" \
    node "$SCRIPT_DIR/browser.mjs" "$@"
}

cmd_convex() {
  load_run
  (cd "$APP_DIR" && npx convex "$@")
}

cmd_env() {
  load_run
  sed 's/^/export /' "$RUN_DIR/run.env"
}

cmd_list() {
  local cur=""; [[ -f "$VERIFY_HOME/current" ]] && cur="$(cat "$VERIFY_HOME/current")"
  shopt -s nullglob
  for d in "$VERIFY_HOME"/runs/*/; do
    local id; id="$(basename "$d")"
    local mark=" "; [[ "$id" == "$cur" ]] && mark="*"
    echo "$mark $id  $( [[ -f "$d/run.env" ]] && grep '^APP_URL=' "$d/run.env" | cut -d= -f2-)"
  done
}

cmd_down() {
  load_run
  local name
  for name in CHROME VITE CONVEX; do
    stop_session "$(eval echo "\${${name}_SID:-}")"
  done
  # Helpers that leave the session (Chrome's crashpad handler) still carry the run dir,
  # which is unique to this run, in their command line. Wait for them, then kill them.
  for _ in $(seq 1 20); do [[ -z "$(pgrep -f -- "$RUN_DIR")" ]] && break; sleep 0.5; done
  local stragglers; stragglers="$(pgrep -f -- "$RUN_DIR" || true)"
  if [[ -n "$stragglers" ]]; then
    log "killing leftover processes of this run: $(echo $stragglers)"
    kill -KILL $stragglers 2>/dev/null || true
  fi
  for port in "$APP_PORT" "$CONVEX_PORT" "$CONVEX_SITE_PORT" "$CDP_PORT"; do
    port_free "$port" || log "warning: port $port still in use after teardown"
  done
  rm -rf "$RUN_DIR"
  [[ -f "$VERIFY_HOME/current" && "$(cat "$VERIFY_HOME/current")" == "$RUN_ID" ]] && rm -f "$VERIFY_HOME/current"
  log "run $RUN_ID down; scratch state removed"
  log "evidence kept at $EVIDENCE_DIR"
}

cmd_fixtures() {
  local out="${1:-}"
  if [[ -z "$out" ]]; then load_run; out="$EVIDENCE_DIR/fixtures"; fi
  node "$SCRIPT_DIR/make-fixtures.mjs" "$out"
}

sub="${1:-}"; shift || true
case "$sub" in
  up) cmd_up "$@" ;;
  doctor) cmd_doctor "$@" ;;
  sync) cmd_sync "$@" ;;
  browser) cmd_browser "$@" ;;
  convex) cmd_convex "$@" ;;
  fixtures) cmd_fixtures "$@" ;;
  env) cmd_env "$@" ;;
  list) cmd_list "$@" ;;
  down) cmd_down "$@" ;;
  *) sed -n '2,15p' "$0"; exit 2 ;;
esac
