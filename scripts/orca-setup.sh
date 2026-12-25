#!/usr/bin/env bash
# Prepares a fresh worktree of this repo. Orca runs it from orca.yaml (scripts.setup) with
# the new worktree as the working directory; it is safe to re-run by hand: bash scripts/orca-setup.sh
#
# It does not start `convex dev`: that pushes this worktree's convex/ code to the shared dev
# deployment named in .env.local. Start it yourself when this worktree should own the backend.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

want="$(cat .nvmrc)"
have="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if ((have < 22)); then
  echo "orca-setup: Node $have is too old; this repo targets Node $want (.nvmrc)." >&2
  exit 1
fi
((have >= want)) || echo "orca-setup: warning: Node $have, this repo targets Node $want (.nvmrc)."

# Orca copies these at creation (orca.yaml worktree.include). Copy any still missing, for a
# worktree made with plain `git worktree add` or a file added to the primary checkout later.
primary="${ORCA_ROOT_PATH:-$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")}"
if [[ "$primary" != "$PWD" ]]; then
  for f in .env .env.local .env.verify.local .env.sentry-build-plugin; do
    [[ -e "$f" || ! -f "$primary/$f" ]] || cp -p "$primary/$f" "$f"
  done
fi
[[ -f .env.local ]] ||
  echo "orca-setup: warning: no .env.local in $primary or here; the app needs VITE_CONVEX_URL (see .env.example)."

# Hardlinks from the shared pnpm store when it already has every package; online otherwise.
pnpm install --frozen-lockfile --offline || pnpm install --frozen-lockfile

# Generates src/paraglide/, which type-checking and linting need before the first `pnpm dev`.
# Non-fatal: it fetches the inlang plugins from cdn.jsdelivr.net, and `pnpm dev` retries it.
node scripts/compile-i18n.mjs || echo "orca-setup: warning: Paraglide compile failed; 'pnpm dev' will retry it."

echo "orca-setup: ready. Run 'pnpm dev' (port 3000; pass --port <n> if another worktree is serving)."
