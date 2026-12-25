# Custom columns

From an activity, the user opens "Customize columns" and manages a per-user library of extra lap columns. Manual columns hold typed values. Computed columns are a formula over built-in stats and manual columns. The "This activity" tab only shows or hides columns, including built-ins. The "My columns" tab creates, edits, marks as default, and deletes them. Deleting is soft and can be undone or restored.

## Sub-features

- `columns-create-manual` creates a manual column; it shows on the current activity.
- `columns-create-computed` creates a computed column from two operands and an operator.
- `columns-value` types a value into a lap's cell; it persists when the cell loses focus.
- `columns-paste` pastes a list or a spreadsheet block from a cell down and right, with Undo in the toast.
- `columns-hide-show` hides or shows a column on this activity, keeping its values.
- `columns-builtin-toggle` hides or shows a built-in column ("Distance", "Avg HR", …).
- `columns-default` marks a column "Default" so new activities get it automatically.
- `columns-delete-restore` deletes everywhere (confirmation dialog with impact) and restores from "Recently deleted".
- `columns-duplicate` warns when a name already exists ("Use the existing one" / "Create anyway").
- `columns-free-limit` allows 1 custom column per activity on the Free plan.

## How to get to it (user POV)

- On an activity page, choose "Customize columns" above the lap table.
- With no columns yet, choose "Create a column" in the "This activity" tab. It jumps to "My columns".
- Choose the "My columns" tab, then "Manual column" or "Computed column".
- In the lap table, click a custom column cell (it shows "—" when empty) and type. Enter goes to the next lap, and pasting several lines fills downwards.

## Driving it with verify.sh

Preconditions:

- Signed in, with an imported activity open (for example after `edit-laps.mjs`, or the **TCX import** step of `import-activity.md`). No custom columns exist yet.

- **Open dialog.** Run `$S browser click 'role=button[name="Customize columns"]'`. Dialog "Customize columns" opens on tab "This activity" [selected], with built-in switches and "You have no custom column yet."
- **Create manual.** Run `$S browser click 'role=button[name="Create a column"]'`, `$S browser click 'role=button[name="Manual column"]'`, `$S browser fill '#col-name' 'Strokes'`, and `$S browser click 'role=dialog >> role=button[name="Create"]'`. "My columns" lists "Strokes 1 activity" with "Default", "Edit column — Strokes", and "Delete “Strokes” everywhere". The free-plan banner appears.
- **Shown here.** Run `$S browser click 'role=tab[name="This activity"]'`. `switch "Strokes Show “Strokes” on this activity" [checked]` is present. Close the dialog with `$S browser press Escape`, and the table header gains `Strokes`.
- **Type a value.** Run `$S browser fill 'role=textbox[name="Strokes, Climb"]' 42` (or the name of your first lap) and `$S browser press Enter 'role=textbox[name="Strokes, Climb"]'`. The value is saved and the focus moves to the next lap's cell. Clicking elsewhere, Tab and the up/down arrows save too; Escape restores the saved value.
- **Whole flow.** `$S browser run .agents/skills/verify/journeys/fill-columns.mjs` types, navigates, pastes a list, undoes it, tries an invalid value, and checks the result after a reload.
- **Persisted value.** Run `$S browser open "$($S browser url)"`: row 1 still shows `42`. `$S convex data columnValues --format jsonl` has a row with `"value":42`, and `$S convex data columnDefinitions --format jsonl` has `"name":"Strokes"`.
- **Hide keeps values.** In "This activity", run `$S browser click 'role=switch[name=/Show “Strokes”/]'`. The column leaves the table. Toggle it back and `42` returns.
- **Computed.** In "My columns", choose "Computed column", name it, and pick operands and the operator in the "Formula" selects (`$S browser aria 'role=dialog'` lists them). Create it. Its cells show the formula result per lap.
- **Delete and restore.** Run `$S browser click 'role=button[name="Delete “Strokes” everywhere"]'`. The confirm dialog "Delete “Strokes” everywhere?" lists the impact. Then `$S browser click 'role=button[name="Delete everywhere"]'`. "Recently deleted" shows "Strokes" with "Restore". Choose "Restore": the toast reads "Column “Strokes” restored" and the value `42` is back.
- **Proof.** Run `$S browser shot columns/table.png` and `$S browser aria 'role=table' --out columns/table.aria.txt` after each state change, plus the `convex data` reads.

## Gotchas

- A manual cell is always a textbox named "<column>, <lap name>". Its value is not part of the row's text: read it with `inputValue()` or `aria`.
- Free plan: after 1 custom column on an activity, the dialog shows "Free plan: 1 custom column per activity…" and won't add a second one to that activity. Verifying `columns-create-computed` next to a manual column on the same activity needs a Premium user (no Stripe keys means no upgrade path; report it as skipped), or a column on another activity.
- The library is per user, so a column created on one activity appears under "My columns" everywhere. Only "Default" columns appear on *new* activities automatically.
- Deleted columns are soft-deleted (`deletedAt` set) and purged after 30 days by a daily cron. A read of `columnDefinitions` still returns them, so check `deletedAt`.
- Splitting or merging a lap clears that lap's custom values.
