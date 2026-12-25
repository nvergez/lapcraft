# Lapcraft verification map

This directory is the maintained source for verifying the user-facing behavior of Lapcraft. Read this index before you drive the app, then use the matching feature file as the recipe. Commands assume `S=.agents/skills/verify/scripts/verify.sh`, run from the repo root.

## Baseline preconditions

- An instance launched with `$S up`, with `$S doctor` all `ok` (mirror drift is a `WARN`: run `$S sync` first).
- The instance starts with an **empty database**. Behind auth, every recipe needs `$S browser run .agents/skills/verify/journeys/sign-up.mjs` first. The account is on the **Free** plan: 20 credits, at most 10 activities, and 1 custom column per activity.
- Fixtures are in `$EVIDENCE_DIR/fixtures/` (`eval "$($S env)"` sets `EVIDENCE_DIR`): `verify-run.tcx` (3 laps) and `verify-ride.gpx` (2 laps).
- Never drive an instance this run did not start, and never drive `localhost:3000`.

## Driving conventions

- Prefer ARIA roles and accessible names taken from `$S browser aria`, then source ids, then `title` attributes. Never use coordinates.
- Lap rows are named by their visible cells, for example `role=row[name=/^2 Lap 2 /]` (index, then name). The footer row reads `<n> laps ...`: `role=row[name=/^4 laps /]` is the lap count the user sees.
- The row action menu button has no accessible name. Reach it as `role=row[name=/^<i> <lap name> /] >> role=button`.
- Toasts are in `role=region[name=/Notifications/]`. Treat them as a signal, never as proof.
- Saves are debounced by 500 ms and then upload the XML. Wait for network idle (about 1.2 s) before you reload to prove persistence.
- Run multi-step flows as journeys (`$S browser run <file>`). Use single `browser` commands to explore.

## Proof and skip reporting

- UI proof is a numbered screenshot plus an ARIA snapshot for each action and its result (`step()` in a journey).
- Mutation proof needs a second view. Either reload the page (the XML is re-read from Convex storage), or read the row with `$S convex data <table> --format jsonl`, or open an exported file.
- Record the feature file and entry point with every artifact. Journeys write `journey.log` with PASS/FAIL.
- If an entry point is unreachable (missing secret, plan limit, external account), report the command you tried and the unmet precondition. Don't report it as verified through another path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections, in this order:

1. `Sub-features` lists short IDs, one line per behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with verify.sh` starts with `Preconditions:`, then uses labeled bullets that pair each user action with an exact command and an observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

## Features

- [Account and session](./auth.md) covers sign-up, sign-in, sign-out, and session persistence.
- [Import an activity](./import-activity.md) covers TCX/GPX file import from the hub and sidebar, slugs, rejection, and the Strava and plan-limit entry points.
- [Edit laps](./edit-laps.md) covers split, merge, rename (lap and activity), undo/redo, and persistence.
- [Custom columns](./custom-columns.md) covers creating manual and computed columns, entering values, show/hide, delete/restore, and the free-plan limit.
- [Export](./export.md) covers the lossless original export, cross-format export with confirmation, and CSV.

## Not mapped yet

These surfaces exist but have no recipe. Add a file when you first need to verify one:

- activity search (`⌘K` / sidebar "Search…") and activity deletion from the sidebar
- the Compare page (`/compare`)
- the map, elevation/HR/pace charts, and lap hover highlighting
- Trail Companion AI chat (needs `OPENAI_API_KEY`)
- pricing and Stripe checkout/portal (needs Stripe test keys)
- the admin dashboard (`/admin`, needs an admin-role user)
- the French locale (`/fr`) and the settings dialog
