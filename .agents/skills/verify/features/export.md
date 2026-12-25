# Export

From an activity, the user downloads the edited file in its original format (lossless: unknown XML is preserved), converts it to the other format after confirming the data loss, or exports the lap table as CSV including custom columns.

## Sub-features

- `export-original` downloads `<name>_edited.<gpx|tcx>`, byte-for-byte the edited DOM. Unknown elements and attributes survive.
- `export-cross` converts GPX→TCX or TCX→GPX after the "Convert to <FMT>?" confirmation; cancel downloads nothing.
- `export-csv` downloads `<name>_laps.csv` with visible built-in columns plus custom column values.

## How to get to it (user POV)

- On an activity page, open "Export" in the toolbar. It shows "Export as <FMT> (original)" and "Export as <other FMT>".
- Choose "Export CSV" above the lap table.

## Driving it with verify.sh

Preconditions:

- Signed in, with the TCX fixture imported and edited (the `edit-laps.mjs` journey leaves the TCX at 4 laps and the GPX with "Descent renamed").

- **Unedited round trip.** Import a fixture, reload, export it as the original, and `diff` the result against `fixtures/<file>`. The only differences allowed are attribute order inside a start tag: the browser's XMLSerializer writes namespace declarations first, and that is equivalent XML. The `<?xml ...?>` declaration and the final newline must survive.
- **Original export.** On the TCX activity, run `$S browser click 'role=button[name="Export"]'`, then `$S browser download 'role=menuitem[name="Export as TCX (original)"]' export/original.tcx`. The file is saved under the evidence dir. `grep -c '<Lap ' "$EVIDENCE_DIR/export/original.tcx"` prints `4`, and `grep -c 'lapcraft-verify' …` prints `1` (the fixture's `<Creator>` survived). The split halves' `<TotalTimeSeconds>` add up to `300` and their `<Calories>` to `75`, and `grep '<Notes>'` lists `Lap 2 (1)`, `Lap 2 (2)`, `Cooldown`, then `Verify Morning Run`. `diff` against `fixtures/verify-run.tcx` shows only the lap restructuring.
- **Cross-format cancel.** Run `$S browser click 'role=button[name="Export"]'` and `$S browser click 'role=menuitem[name="Export as GPX"]'`. The alert dialog "Convert to GPX?" names the loss " (calories, lap summaries, device info, etc.)". Run `$S browser click 'role=button[name="Cancel"]'`: no download, and the dialog closes.
- **Cross-format confirm.** Reopen the dialog and run `$S browser download 'role=button[name="Export anyway"]' export/converted.gpx`. The file has 4 `<trk>` elements and no `<Calories>`. The toast reads "GPX file exported".
- **CSV.** Run `$S browser download 'role=button[name="Export CSV"]' export/laps.csv`. The header starts `#,Name,Distance,Duration,Pace,…`, and there is one line per lap. The custom columns (for example `Strokes`) are included with their values.
- **Proof.** Keep the downloaded files in `$EVIDENCE_DIR/export/`, plus a `$S browser shot export/dialog.png` of the confirmation dialog.

## Gotchas

- Downloads go through a blob link. `download` waits for the browser's download event, so pass the clicking selector to it instead of clicking first.
- The XML declaration is kept with its encoding set to `UTF-8`, because exports are written as UTF-8. Files stored before this was fixed have no declaration.
- The menu shows the original format first, and its label changes with the source: "Export as GPX (original)" on a GPX activity.
- CSV includes built-in columns that are switched on, even when the activity has no data for them (empty fields), so the header differs from the visible table.
- A renamed TCX lap carries its name as `<Notes>` after `<Track>`. The activity name is the `<Activity>`'s own `<Notes>`, after the last `<Lap>`. Check both with `grep -n '<Notes>'` on the export.
