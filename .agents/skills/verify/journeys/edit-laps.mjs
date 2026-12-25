// Imports the TCX and GPX fixtures, then splits, merges, undoes and renames laps, and
// proves each structural edit survives a reload (it was saved to Convex, not just the DOM).
// Precondition: signed in (run sign-up.mjs first on a fresh instance).
//
//   verify.sh browser run .agents/skills/verify/journeys/edit-laps.mjs
//
// The lap count and activity totals are read from the table footer row ("<n> laps ..."),
// which is what the user sees.

const footer = (n) => `role=row[name=/^${n} laps /]`
const row = (i, name) => `role=row[name=/^${i} ${name.replace(/[()+]/g, '\\$&')} /]`
const toast = (text) => `role=region[name=/Notifications/] >> text=${text}`

export default async ({ page, step, check, note, fixtures, url }) => {
  const menu = async (i, name, item) => {
    await page.locator(`${row(i, name)} >> role=button`).click()
    await page.locator(`role=menuitem[name="${item}"]`).click()
  }
  // Footer cells by header label, e.g. totals().Distance === '3.01 km'.
  // textContent, not innerText: the headers are uppercased by CSS.
  const totals = async () => {
    const text = (els) => els.map((e) => e.textContent.trim())
    const headers = await page.locator('thead th').evaluateAll(text)
    const cells = await page.locator('role=row[name=/^\\d+ laps /] >> role=cell').evaluateAll(text)
    const byHeader = Object.fromEntries(headers.map((h, i) => [h, cells[i]]))
    for (const key of ['Distance', 'Duration', 'Cal']) {
      if (!byHeader[key]) throw new Error(`footer has no "${key}" total (headers: ${headers.join(', ')})`)
    }
    return byHeader
  }
  const lapNames = () => page.locator('tbody tr td:nth-child(2)').allInnerTexts()
  // Saves are debounced 500 ms, then upload XML + a mutation. Wait for the network to settle.
  const settle = async () => {
    await page.waitForTimeout(1200)
    await page.waitForLoadState('networkidle')
  }

  // --- TCX import ---------------------------------------------------------------
  await page.goto(url('/'), { waitUntil: 'networkidle' })
  await page.locator('text=Import file').waitFor()
  await page.locator('input[type=file]').setInputFiles(`${fixtures}/verify-run.tcx`)
  await page.locator('role=heading[name="Verify Morning Run"]').waitFor()
  await page.locator(footer(3)).waitFor()
  await step('tcx-imported')
  check(/\/activities\/verify-morning-run-/.test(page.url()), `navigated to the activity slug (${page.url()})`)
  check(await page.locator('role=link[name=/Verify Morning Run/]').count() > 0, 'sidebar lists the new activity')
  const before = await totals()
  note(`  totals before edits: ${before.Distance}, ${before.Duration}, ${before.Cal} cal`)

  // --- Split lap 2 into 2 equal parts ------------------------------------------------
  await menu(2, 'Lap 2', 'Split')
  await page.locator('role=dialog[name="Split “Lap 2”"]').waitFor()
  await step('split-dialog')
  await page.locator('role=button[name="Split into 2"]').click()
  await page.locator(toast('Lap split into 2 parts')).waitFor()
  await page.locator(footer(4)).waitFor()
  await step('after-split')
  check(await page.locator(row(2, 'Lap 2 (1)')).isVisible(), 'row 2 is "Lap 2 (1)"')
  check(await page.locator(row(3, 'Lap 2 (2)')).isVisible(), 'row 3 is "Lap 2 (2)"')
  const afterSplit = await totals()
  check(
    afterSplit.Distance === before.Distance && afterSplit.Duration === before.Duration,
    `split keeps activity distance and duration (${afterSplit.Distance}, ${afterSplit.Duration})`,
  )
  check(afterSplit.Cal === before.Cal, `split keeps total calories (${afterSplit.Cal})`)

  // --- Merge lap 1 with the next one -----------------------------------------------------
  await menu(1, 'Lap 1', 'Merge with next')
  await page.locator(toast('Laps merged')).waitFor()
  await page.locator(footer(3)).waitFor()
  await step('after-merge')
  check(await page.locator(row(1, 'Lap 1 + Lap 2 (1)')).isVisible(), 'row 1 is "Lap 1 + Lap 2 (1)"')
  const afterMerge = await totals()
  check(
    afterMerge.Distance === before.Distance &&
      afterMerge.Duration === before.Duration &&
      afterMerge.Cal === before.Cal,
    `merge keeps activity distance, duration and calories (${afterMerge.Distance}, ${afterMerge.Duration}, ${afterMerge.Cal})`,
  )

  // --- Undo the merge ----------------------------------------------------------------
  await page.locator('role=button[name="Undo (Ctrl+Z)"]').click()
  await page.locator(footer(4)).waitFor()
  await step('after-undo')
  check(await page.locator('role=button[name="Redo (Ctrl+Shift+Z)"]').isEnabled(), 'redo is enabled after undo')

  // --- Rename a TCX lap (stored in the lap's <Notes>) ---------------------------------
  await menu(4, 'Lap 3', 'Rename')
  const tcxInput = page.locator('role=table >> role=textbox')
  await tcxInput.fill('Cooldown')
  await tcxInput.press('Enter')
  await page.locator(row(4, 'Cooldown')).waitFor()
  await step('tcx-after-rename')

  // --- Persistence: reload re-reads the XML from Convex file storage -------------------
  await settle()
  await page.reload({ waitUntil: 'networkidle' })
  await page.locator(footer(4)).waitFor()
  await step('tcx-after-reload')
  check(true, 'split survived reload (4 laps), undone merge stayed undone')
  const names = (await lapNames()).join(' | ')
  check(
    names === 'Lap 1 | Lap 2 (1) | Lap 2 (2) | Cooldown',
    `TCX lap names survived reload (${names})`,
  )
  check(
    await page.locator('role=heading[name="Verify Morning Run"]').isVisible(),
    'activity name is unchanged by lap names',
  )
  const reloaded = await totals()
  check(
    reloaded.Distance === before.Distance && reloaded.Cal === before.Cal,
    `reloaded totals match the original (${reloaded.Distance}, ${reloaded.Cal} cal)`,
  )

  // --- GPX import + rename (GPX stores lap names in <trk><name>) -----------------------
  await page.locator('role=link[name="Import activity"]').click()
  await page.locator('text=Import file').waitFor()
  await page.locator('input[type=file]').setInputFiles(`${fixtures}/verify-ride.gpx`)
  await page.locator('role=heading[name="Climb"]').waitFor()
  await page.locator(footer(2)).waitFor()
  await step('gpx-imported')
  await menu(2, 'Descent', 'Rename')
  const input = page.locator('role=table >> role=textbox')
  await input.fill('Descent renamed')
  await input.press('Enter')
  await page.locator(row(2, 'Descent renamed')).waitFor()
  await step('gpx-after-rename')
  await settle()
  await page.reload({ waitUntil: 'networkidle' })
  await page.locator(row(2, 'Descent renamed')).waitFor()
  await step('gpx-after-reload')
  check(true, 'GPX lap rename survived reload')

  // --- GPX activity name and lap 1 name are independent --------------------------------
  // The fixture has no <metadata><name>, so the activity starts named after track 1.
  await page.locator('role=button[name="Rename activity"]').click()
  const title = page.locator('role=main >> role=textbox')
  await title.fill('Saturday Ride')
  await title.press('Enter')
  await page.locator('role=heading[name="Saturday Ride"]').waitFor()
  await step('gpx-after-activity-rename')
  check(await page.locator(row(1, 'Climb')).isVisible(), 'renaming the activity keeps lap 1 "Climb"')
  await menu(1, 'Climb', 'Rename')
  await input.fill('Hill repeats')
  await input.press('Enter')
  await page.locator(row(1, 'Hill repeats')).waitFor()
  check(
    await page.locator('role=heading[name="Saturday Ride"]').isVisible(),
    'renaming lap 1 keeps the activity name',
  )
  await settle()
  await page.reload({ waitUntil: 'networkidle' })
  await page.locator(row(1, 'Hill repeats')).waitFor()
  await step('gpx-names-after-reload')
  check(
    await page.locator('role=heading[name="Saturday Ride"]').isVisible(),
    'after reload the heading is still "Saturday Ride"',
  )
  check(
    await page.locator('role=link[name=/Saturday Ride/]').count() > 0,
    'sidebar (stored activity name) shows "Saturday Ride"',
  )
}
