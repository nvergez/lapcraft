# Import an activity

A signed-in user imports a GPX or TCX file from the hub. The file is parsed in the browser and saved to Convex, then the browser navigates to the activity's own page at `/activities/<slug>`, and the activity appears in the sidebar list.

## Sub-features

- `import-tcx` imports a TCX: one lap per `<Lap>`, laps named "Lap 1..n", activity named from `<Notes>` (or Sport).
- `import-gpx` imports a GPX: one lap per `<trk>`, lap names from `<trk><name>`. The activity is named from `<metadata><name>` (GPX 1.0: the root `<name>`), or after the first track when the file has no file-level name.
- `import-sidebar` lists the activity in the sidebar ("Activities (n)") with its date and distance.
- `import-slug` makes `/activities/<slug>` open the activity directly after a reload.
- `import-reject` rejects a file with no laps ("No tracks/laps found in this file") and silently ignores other extensions.
- `import-limit` blocks import after 10 activities on the Free plan.
- `import-strava` imports from Strava (only when Strava is configured).

## How to get to it (user POV)

- On the hub (`/` when signed in), click the "Import file" drop zone, or drop a file on it.
- From an activity page, choose "Import activity" in the sidebar to get back to the hub.
- Strava: the hub's second zone, "Connect Strava" or "Import from Strava". It is hidden when `VITE_STRAVA_CLIENT_ID` is unset.

## Driving it with verify.sh

Preconditions:

- Signed in (run `journeys/sign-up.mjs`), on the hub, with fewer than 10 activities.
- `eval "$($S env)"` so that `$EVIDENCE_DIR/fixtures/` resolves.

- **TCX import.** Run `$S browser upload "$EVIDENCE_DIR/fixtures/verify-run.tcx"`, then `$S browser wait 'role=heading[name="Verify Morning Run"]'`. `$S browser url` ends `/en/activities/verify-morning-run-2026-06-01-<4 chars>`. `$S browser text 'role=row[name=/^3 laps /]'` shows `3.01 km` and `15m 00s`, and the stats strip shows Avg HR `152 bpm`.
- **Stored row.** Run `$S convex data activities --format jsonl`. The newest row has `"name":"Verify Morning Run"`, `"sourceFormat":"tcx"`, `"lapCount":3`, and an `xmlStorageId`.
- **Sidebar.** Run `$S browser aria` and find a `link` named "Verify Morning Run …3.01 km" under "Activities (1)".
- **Slug reload.** Run `$S browser open "$($S browser url)"` and then `$S browser wait 'role=row[name=/^3 laps /]'`. The same activity renders from storage.
- **GPX import.** Run `$S browser click 'role=link[name="Import activity"]'`, `$S browser upload "$EVIDENCE_DIR/fixtures/verify-ride.gpx"`, and `$S browser wait 'role=heading[name="Climb"]'`. Rows "1 Climb" and "2 Descent" appear, and the footer is `2 laps`.
- **Reject.** Write an empty-laps TCX (`<TrainingCenterDatabase><Activities><Activity Sport="Running"/></Activities></TrainingCenterDatabase>`) to `$EVIDENCE_DIR/empty.tcx` and run `$S browser upload "$EVIDENCE_DIR/empty.tcx"`. The toast "No tracks/laps found in this file" appears, the URL stays on the hub, and `convex data activities` has no new row.
- **Limit.** Import until there are 10 activities, then open the hub. It shows "You've reached the free plan limit of 10 activities…" with an "Upgrade" link instead of the drop zone.
- **Proof.** Use the `edit-laps` journey's `01-tcx-imported` and `08-gpx-imported` steps, or `$S browser shot import/<name>.png` after each import.

## Gotchas

- The file input is hidden (`input[type=file]`, accept `.gpx,.tcx`). `upload` sets it directly. Clicking the zone opens a native picker, which headless Chrome cannot use.
- Each upload creates a new activity even for the same file. The slug gets a random 4-character suffix, so match it with a regex.
- The GPX fixture has no `<metadata><name>` (like Strava and Garmin exports), so its activity is called "Climb" after the first track. A file with a `<metadata><name>` is named after that instead.
- For a GPX with a single track, the editor shows an "Only 1 lap detected" hint banner. That is expected, not an error.
- Strava import needs real OAuth credentials and a Strava account (see SKILL.md). Without them, report `import-strava` as skipped.
