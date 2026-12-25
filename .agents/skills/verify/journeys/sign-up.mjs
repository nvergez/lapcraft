// Creates an account through the auth form and lands on the activity hub.
// Precondition journey for everything behind auth; run it first on a fresh instance.
//
//   verify.sh browser run .agents/skills/verify/journeys/sign-up.mjs [email] [password]
//
// Credentials are written to <evidence>/sign-up/account.json for sign-in later.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export default async ({ page, step, check, evidence, args, url }) => {
  const email = args[0] ?? `verify-${Date.now()}@example.com`
  const password = args[1] ?? 'verify-pass-123'

  await page.goto(url('/'), { waitUntil: 'networkidle' })
  await page.locator('#auth-email').waitFor()
  await step('auth-form')

  // Two "Sign up" buttons exist (mode toggle and footer link); the first is the toggle.
  await page.locator('role=button[name="Sign up"] >> nth=0').click()
  await page.locator('#auth-name').fill('Verify Bot')
  await page.locator('#auth-email').fill(email)
  await page.locator('#auth-password').fill(password)
  await step('sign-up-filled')

  await page.locator('button[type=submit]').click()
  await page.locator('text=Import file').waitFor()
  await page.locator('role=region[name=/Notifications/] >> text=Account created').waitFor()
  await step('hub-after-sign-up')
  check(await page.locator(`role=button[name=/${email.replace(/[.+]/g, '\\$&')}/]`).isVisible(), `user menu shows ${email}`)
  check(await page.locator('text=No activities yet').isVisible(), 'sidebar shows no activities for a new account')

  // Session survives a reload (cookie set, Convex token exchange works).
  await page.reload({ waitUntil: 'networkidle' })
  await page.locator('text=Import file').waitFor()
  await step('hub-after-reload')
  check(true, 'session persists across reload')

  writeFileSync(join(evidence, 'account.json'), JSON.stringify({ email, password }, null, 2) + '\n')
}
