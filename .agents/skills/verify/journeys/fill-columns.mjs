/* global document, DataTransfer, ClipboardEvent */
// Fills a manual column from the keyboard and by pasting, and proves what was saved by reloading.
// Precondition: signed in (run sign-up.mjs first), with no custom column in the library yet.
//
//   verify.sh browser run .agents/skills/verify/journeys/fill-columns.mjs

export default async ({ page, step, check, fixtures, url }) => {
  const cells = page.locator('input[data-manual-cell]')
  const values = () => cells.evaluateAll((els) => els.map((e) => e.value).join('|'))
  const focused = () => page.evaluate(() => document.activeElement?.dataset?.manualCell ?? null)
  const expectValues = async (wanted, msg) => {
    await page
      .waitForFunction(
        (w) =>
          [...document.querySelectorAll('input[data-manual-cell]')].map((e) => e.value).join('|') === w,
        wanted,
        { timeout: 5000 },
      )
      .catch(() => {})
    const got = await values()
    check(got === wanted, `${msg} (${got})`)
  }
  const reload = async () => {
    await page.waitForTimeout(800)
    await page.reload({ waitUntil: 'networkidle' })
    await cells.first().waitFor()
  }
  const paste = (text) =>
    page.evaluate((t) => {
      const data = new DataTransfer()
      data.setData('text/plain', t)
      document.activeElement.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      )
    }, text)

  await page.goto(url('/'), { waitUntil: 'networkidle' })
  await page.locator('text=Import file').waitFor()
  await page.locator('input[type=file]').setInputFiles(`${fixtures}/verify-run.tcx`)
  await page.locator('role=heading[name="Verify Morning Run"]').waitFor()
  await page.locator('role=button[name="Customize columns"]').click()
  await page.locator('role=button[name="Create a column"]').click()
  await page.locator('role=button[name="Manual column"]').click()
  await page.locator('#col-name').fill('RPE')
  await page.locator('role=dialog >> role=button[name="Create"]').click()
  await page.locator('role=button[name="Edit column — RPE"]').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('role=dialog').waitFor({ state: 'detached' })
  await cells.first().waitFor()
  await step('empty-column')

  await cells.first().click()
  await page.keyboard.type('3')
  await page.keyboard.press('Enter')
  check((await focused()) === '1:0', 'Enter moves to the next lap')
  await page.waitForTimeout(1000)
  check((await focused()) === '1:0', 'the focus survives the save coming back')
  await page.keyboard.type('4,5')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.type('6')
  await page.locator('role=heading[name="Verify Morning Run"]').click()
  await expectValues('3|4.5|6', 'typed values show, the last one saved by clicking elsewhere')
  await reload()
  await expectValues('3|4.5|6', 'typed values survive a reload')
  await step('typed')

  await cells.nth(1).click()
  await page.keyboard.type('9')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Tab')
  await expectValues('3|4.5|6', 'Escape restores the saved value')

  await cells.nth(1).click()
  await page.keyboard.type('abc')
  await page.keyboard.press('Enter')
  await page.locator('text="abc" is not a number').waitFor()
  await expectValues('3|4.5|6', 'an invalid value is refused with a message')
  await step('invalid')

  await cells.first().click()
  await paste('7\n\n8,5\n9\n')
  await expectValues('7|4.5|8.5', 'a pasted list fills down and a blank line leaves its lap alone')
  await page.locator('text=Values pasted: 2').waitFor()
  await page.locator('text=Cells skipped: 1').waitFor()
  await step('pasted')
  await reload()
  await expectValues('7|4.5|8.5', 'pasted values survive a reload')

  await cells.first().click()
  await paste('1\n2\n3')
  await expectValues('1|2|3', 'a second paste overwrites')
  await page.locator('role=region[name=/Notifications/] >> role=button[name="Undo"]').click()
  await expectValues('7|4.5|8.5', 'Undo brings the previous values back')

  await cells.nth(1).click()
  await page.keyboard.press('Delete')
  await page.keyboard.press('Enter')
  await reload()
  await expectValues('7||8.5', 'clearing a cell empties it for good')

  // Descending by average HR: Lap 3, Lap 2, Lap 1. Sorting clones the rows, which once sent
  // pasted values to the wrong lap.
  const sortByHr = page.locator('role=columnheader[name=/Avg HR/] >> role=button')
  const names = () => page.locator('tbody tr td:nth-child(2)').allInnerTexts()
  const before = (await names()).join('|')
  for (let i = 0; i < 2 && (await names()).join('|') === before; i++) await sortByHr.click()
  const [first, second, third] = await names()
  check([first, second, third].join('|') !== before, `the table is sorted (${first}, ${second}, ${third})`)
  await cells.first().click()
  await paste('10\n20\n30')
  await expectValues('10|20|30', 'pasting in a sorted table follows the displayed order')
  await cells.nth(1).click() // leave the first cell, so clicking it selects its value again
  await cells.first().click()
  await page.keyboard.type('11')
  await page.keyboard.press('Enter')
  check((await focused()) === '1:0', 'Enter moves down in a sorted table')
  await reload()
  const cell = (name) => page.locator(`role=textbox[name="RPE, ${name}"]`).inputValue()
  const saved = [await cell(first), await cell(second), await cell(third)].join('|')
  check(saved === '11|20|30', `each value was saved on the lap it was pasted on (${saved})`)
  await step('final')
}
