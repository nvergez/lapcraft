# Edit laps

On an activity page the user reshapes laps from the lap table: split a lap into parts, merge a lap with the next, and rename laps or the activity. Undo/redo covers each change. Edits mutate the XML in the browser and save to Convex shortly after, so a reload shows the edited activity.

## Sub-features

- `laps-split-equal` splits a lap into N equal parts with the split dialog ("Equal split").
- `laps-split-manual` splits at a chosen trackpoint ("Manual" mode, `#split-point` slider).
- `laps-merge` merges a lap with the next one ("Merge with next"; not offered on the last lap).
- `laps-rename` renames a lap inline (row menu "Rename", Enter commits, Escape cancels).
- `laps-rename-activity` renames the activity (the "Rename activity" button next to the title). On GPX the activity name and lap 1's name are independent.
- `laps-undo-redo` reverts and reapplies edits (toolbar buttons, Ctrl+Z / Ctrl+Shift+Z).
- `laps-persist` saves each edit: after a reload the lap structure, the lap names, and the activity totals match what was shown.
- `laps-totals` keeps the activity's distance, duration, and calories unchanged through split and merge.

## How to get to it (user POV)

- Open an activity, then open the "⋯" button at the end of a lap row: "Rename", "Split", "Merge with next".
- Use the toolbar above the stats: "Rename activity", "Undo (Ctrl+Z)", "Redo (Ctrl+Shift+Z)".
- Use the keyboard: Ctrl+Z and Ctrl+Shift+Z while focus is outside a text field.
- Use Trail Companion chat (renameLap, splitLap, mergeLaps tools). This needs `OPENAI_API_KEY`; otherwise report it as skipped.

## Driving it with verify.sh

Preconditions:

- Signed in (run `journeys/sign-up.mjs`), with fewer than 9 activities (the journey imports 2).

- **Whole flow.** Run `$S browser run .agents/skills/verify/journeys/edit-laps.mjs`. `edit-laps/journey.log` ends `PASS edit-laps`, with 12 numbered steps (png + aria) from `01-tcx-imported` to `12-gpx-names-after-reload`. It asserts that totals stay `3.01 km`, `15m 00s`, and `225` cal through split, merge, and reload, and that the TCX names `Lap 1 | Lap 2 (1) | Lap 2 (2) | Cooldown` survive a reload. On GPX, renaming the activity to "Saturday Ride" keeps lap 1 "Climb", and renaming lap 1 to "Hill repeats" keeps the activity name, in the heading and in the sidebar after a reload.
- **Split.** On row 2, run `$S browser click 'role=row[name=/^2 Lap 2 /] >> role=button'`, then `$S browser click 'role=menuitem[name="Split"]'`. Dialog "Split “Lap 2”" shows "60 points, 1.00 km." Run `$S browser click 'role=button[name="Split into 2"]'`: the toast reads "Lap split into 2 parts", rows 2–3 are "Lap 2 (1)" / "Lap 2 (2)", and the footer is `4 laps` with the same `3.01 km` / `15m 00s` / `225` cal as before.
- **Merge.** Run `$S browser click 'role=row[name=/^1 Lap 1 /] >> role=button'`, then `$S browser click 'role=menuitem[name="Merge with next"]'`. The toast reads "Laps merged", row 1 is "Lap 1 + Lap 2 (1)", and the footer is `3 laps`.
- **Undo.** Run `$S browser click 'role=button[name="Undo (Ctrl+Z)"]'`. The footer is back to `4 laps`, and "Redo (Ctrl+Shift+Z)" is enabled.
- **Persisted structure.** Wait about 1.5 s, run `$S browser open "$($S browser url)"`, then `$S browser wait 'role=row[name=/^4 laps /]'`. Then `$S convex data activities --format jsonl` shows that activity with `"lapCount":4`.
- **GPX rename.** On the "Climb" activity, run `$S browser click 'role=row[name=/^2 Descent /] >> role=button'`, `$S browser click 'role=menuitem[name="Rename"]'`, `$S browser fill 'role=table >> role=textbox' 'Descent renamed'`, and `$S browser press Enter 'role=table >> role=textbox'`. After a reload, `role=row[name=/^2 Descent renamed /]` is visible.
- **Rename activity.** Run `$S browser click 'role=button[name="Rename activity"]'`, `$S browser fill 'role=main >> role=textbox' 'Saturday Ride'`, and `$S browser press Enter 'role=main >> role=textbox'`. The heading shows the new name, and on GPX lap 1 keeps its name. After a reload the name persists, in the heading, the sidebar, and `convex data activities` `name`.
- **Proof.** Keep the journey's `edit-laps/` folder, plus the `convex data activities` output saved next to it (`$S convex data activities --format jsonl > "$EVIDENCE_DIR/edit-laps/activities.jsonl"`).

## Gotchas

- TCX has no lap-name element. Lapcraft stores a lap's name in the lap's `<Notes>`, and only when it differs from the positional default `Lap <n>`. A lap without `<Notes>` is named by position, so a file nobody renamed stays byte-identical. Check names after a reload, not only in the session.
- Split and merge keep the device-recorded totals. A TCX lap's summary includes the gap up to the next lap, so the last part of a split takes the remainder and calories are shared by time. Compare footer totals before and after any change to split or merge. To read them, use `textContent`: the headers are uppercased by CSS, so `innerText` returns `DISTANCE`.
- "Split" is disabled for laps with fewer than 3 points. "Merge with next" is absent on the last row.
- Splitting or merging a lap clears its custom column values (the toast description says so).
- Undo history is in memory: a reload starts with Undo disabled.
- Lap row names include every visible cell. Anchor the regex with `^<index> <name> ` so that "Lap 1" doesn't also match "Lap 1 + …".
