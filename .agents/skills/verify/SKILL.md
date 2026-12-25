---
name: verify
description: Launch and drive Lapcraft (TanStack Start web app + Convex backend) in an isolated, disposable instance with a headless browser, and capture evidence that a change works the way a user sees it. Use to prove UI or backend behavior (auth, GPX/TCX import, lap split/merge/rename/undo, custom columns, exports) after a change, to reproduce a bug in the real app, or whenever "verify", "run the app", or "show it working" comes up in this repo.
---

# Verify Lapcraft

This skill lives in `.agents/skills/verify/`, following the repo's skill layout: `.claude/skills/verify` is a symlink to it, like the other skills. Edit the files under `.agents/`.

Lapcraft is a browser app. The user signs in, imports a GPX/TCX file, and edits laps in a table. Edits persist to Convex (XML in file storage plus metadata rows). To prove a behavior, drive that browser path and check the stored result.

`scripts/verify.sh` runs a **fully isolated instance** for each run:

- **Mirror:** a copy of the working tree (the files `git ls-files -co --exclude-standard` lists, so git decides what is ignored) at `~/.cache/lapcraft-verify/runs/<run-id>/app`, with its own `node_modules` (installed offline from the pnpm store, which takes about 1 s).
- **Backend:** a local, anonymous Convex backend owned by the mirror (`<mirror>/.convex/local/default`). It needs no login and starts with an empty database. It never touches the developer's `.env.local`, `.convex/`, or cloud deployment.
- **Servers:** the repo's own `pnpm dev` (Vite) on `127.0.0.1:3400+`, Convex on `:3410+/:3411+`, and headless Chrome with CDP on `:9400+`. Ports are the first free ones from those bases. They stay clear of 3000, 3210/3211, and 6790, so the developer's own `pnpm dev` / `convex dev` keep running untouched.
- **Evidence:** `<repo>/.context/verify/<run-id>/` (gitignored). It survives `down`.

Never drive `localhost:3000` or the developer's deployment. If you need the developer's data, ask them; don't point the harness at it.

All commands below run from the repo root. `S=.agents/skills/verify/scripts/verify.sh`.

## Launch

```bash
$S up          # about 30 s warm; the first run on a machine also downloads the Convex backend and playwright-core
```

`up` mirrors the tree, installs deps, provisions the Convex deployment, and sets `SITE_URL` + `BETTER_AUTH_SECRET` on it. It then starts `convex dev`, starts `pnpm dev` (which compiles `src/paraglide/` with `scripts/compile-i18n.mjs` before Vite), warms SSR of `/`, starts Chrome, writes fixtures, and runs `doctor`. **Ready** means `doctor` prints all `ok`. That includes `/api/auth/ok` through the app, which proves the app→Convex→Better Auth chain answers, not just that a port is open. `up` exits non-zero and names the log to read if any stage fails.

It prints `export VERIFY_RUN_ID=<id>`. Commands default to the last run `up` created. Set `VERIFY_RUN_ID` when several runs exist (`$S list`). Two runs can be up side by side.

Requirements: Node ≥ 22 (the repo targets 24, see `.nvmrc`; `up` warns on 22), pnpm, git, rsync, curl, ss, setsid, pgrep, and Chrome or Chromium (override with `CHROME_BIN`). Network on first use: the Convex backend binary, `cdn.jsdelivr.net` (the inlang plugins in `project.inlang/settings.json`), and npm (playwright-core). The map loads CARTO tiles from the internet. Without network the tiles are blank and nothing else is affected.

Optional secrets for features that call external services go in `<repo>/.env.verify.local` (gitignored by `.env.*.local`), in `.env` format. `up` appends them to the mirror's `.env.local`. `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET` and `STRIPE_WEBHOOK_CONVEX_SECRET` are also set on the Convex deployment. Without them, those features are unverifiable: report them as skipped, don't stub them.

| Feature | Needs |
| --- | --- |
| Trail Companion chat | `OPENAI_API_KEY` |
| Stripe checkout / portal | `STRIPE_SECRET_KEY` (test mode), `STRIPE_WEBHOOK_SECRET` |
| Strava import | `VITE_STRAVA_CLIENT_ID`, `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, plus a Strava account |

## Doctor

```bash
$S doctor
```

Read-only. Checks:

- each service's session is alive and was started by this run (one of its processes has its cwd or cmdline inside the run dir)
- port 3400+ is held by our Vite
- the Convex backend answers, and functions were pushed
- `/api/health` is healthy and `/api/auth/ok` answers
- the deployment's `SITE_URL` equals the app URL
- CDP answers

It also reports `WARN mirror differs` when the working tree has changes the instance hasn't seen. Run it first whenever anything looks off. A FAIL means don't drive: read `.context/verify/<id>/logs/{convex,vite,chrome}.log`, or `down` and `up` again.

## Keep the instance current

The instance runs the mirror, not your checkout. After editing code:

```bash
$S sync        # copy by checksum; prints changed paths, and deletes files that left the tree
```

Vite HMR picks up `src/` changes. `convex dev` re-pushes `convex/` changes: `tail .context/verify/<id>/logs/convex.log` and wait for a fresh `Convex functions ready` (or read the push error) before driving. If `package.json` or `pnpm-lock.yaml` changed, `down` and `up` again.

## Drive

```bash
$S browser open /                                    # paths resolve against the app URL; / redirects to /en
$S browser click 'role=button[name="Export CSV"]'
$S browser fill '#auth-email' 'a@example.com'
$S browser upload .context/verify/<id>/fixtures/verify-run.tcx   # sets the hub's hidden file input
$S browser wait 'role=row[name=/^4 laps /]'
$S browser text 'role=row[name=/^1 Lap 1 /]'
$S browser aria 'role=dialog'                        # ARIA snapshot: the fastest way to find handles
$S browser shot step.png                             # relative paths land in the evidence dir
$S browser download 'role=button[name="Export CSV"]' csv/laps.csv
$S browser eval 'location.pathname'
$S browser run .agents/skills/verify/journeys/edit-laps.mjs
```

Selectors are Playwright selector strings, and actions are strict: two matches is an error. Scope the selector, or add `>> nth=0`. Prefer, in order:

1. `role=<role>[name="<accessible name>"]`, taken from `aria` output
2. element ids that exist in the source (`#auth-email`, `#auth-password`, `#auth-name`, `#col-name`, `#split-point`, `#num-parts`)
3. `title` attributes (`button[title="Undo (Ctrl+Z)"]`)

Never use coordinates. UI strings come from `messages/en.json`; the app runs in English under `/en`.

The browser, page, and session persist between commands. Each command reconnects to the same tab.

**Journeys** are ES modules that run a whole flow in one call and write numbered evidence. The module exports `default async ({ page, step, check, note, download, fixtures, url, args }) => {}`:

- `step(label)` writes `NN-label.png` and `NN-label.aria.txt`
- `check(cond, msg)` asserts and logs
- console errors are saved to `console-errors.txt`
- a failure writes `FAILED.png` and exits 1

Shipped journeys are in `journeys/`:

- `sign-up.mjs [email] [password]` creates an account through the form. It is the precondition for everything behind auth, because each instance starts with an empty database.
- `fill-columns.mjs` creates a manual column on a fresh activity, then types, pastes, undoes and rejects values.
- `edit-laps.mjs` imports both fixtures, then does split, merge, undo, and rename, each with a reload-persistence check.

Write a new journey next to them when you map a new flow.

**Fixtures** are generated, because `*.gpx` and `*.tcx` are gitignored. `up` writes them to `.context/verify/<id>/fixtures/`, and `$S fixtures [dir]` regenerates them. See the header of `scripts/make-fixtures.mjs` for their exact shape:

- `verify-run.tcx`: "Verify Morning Run", 3 × 1 km laps with HR, cadence, and elevation
- `verify-ride.gpx`: 2 tracks, "Climb" and "Descent"

**Side effects** go through the instance's own Convex CLI:

```bash
$S convex data                                        # list tables
$S convex data activities --format jsonl              # name, lapCount, distance, slug, xmlStorageId...
$S convex data columnDefinitions --format jsonl
$S convex data columnValues --format jsonl
$S convex data user --component betterAuth --format jsonl
$S convex env list
```

## Evidence

Everything goes under `<repo>/.context/verify/<run-id>/`:

- `logs/`: install, convex-provision, convex, vite, chrome
- `fixtures/`
- `<journey>/`: numbered png + aria pairs, `journey.log`, and any downloads
- anything you save with relative paths

Proof standards:

- Drive the real user path: the auth form, the hub file input, the row menu, the dialog buttons. Don't call Convex mutations or set React state to fake a step. `convex data` is for **reading** side effects only.
- Capture the action and the resulting state (before and after `step`s), not only the final screen.
- Prove persistence with a second view. Reload the page (it re-reads the XML from Convex storage), and read the row with `convex data` or the exported file. A toast or an in-memory table update is not proof that anything was saved.
- Report what you could not reach (missing secret, plan limit) as skipped, with the reason. Don't verify through a different entry point and call it the mapped one.

## Cleanup

```bash
$S down        # stops Chrome, pnpm dev, and Convex (sessions this run started), deletes the run dir
```

`down` stops only the sessions recorded in the run's state (each service is started with `setsid`), and only after confirming they still belong to the run dir. Sessions, not process groups: pnpm 12 moves the script it runs into a new process group, so a group kill would leave Vite running. It then waits for, and if needed kills, stray processes whose command line contains the run dir (Chrome's crashpad handler leaves the session). Never `pkill node`/`vite`/`convex`: the developer may be running their own. `down` removes the mirror, the Convex data, and the Chrome profile. It keeps `.context/verify/<run-id>/` and prints the path. Run `down` after every failed attempt too. Delete old evidence by hand when it's no longer needed.

## Helpers

| Path | What it does |
| --- | --- |
| `scripts/verify.sh` | `up`, `doctor`, `sync`, `browser`, `convex`, `fixtures`, `env`, `list`, `down`. With no args it prints usage. |
| `scripts/browser.mjs` | CDP driver behind `verify.sh browser`. Its header lists every command. |
| `scripts/make-fixtures.mjs` | `node scripts/make-fixtures.mjs <dir>` writes the GPX/TCX fixtures |
| `journeys/*.mjs` | `verify.sh browser run <file> [args]` |

`$S env` prints the run's variables (`APP_URL`, `APP_DIR`, `EVIDENCE_DIR`, ports, session ids) as `export` lines: `eval "$($S env)"`.

## Feature map

`features/README.md` indexes the user-facing features, with entry points, recipes, and end states. Use the matching file as the recipe, and cover every entry point it lists. Keep it current as the app changes: when a flow, handle, or end state changes, update its feature file in the same change, and run the matching journey to prove the new recipe.
