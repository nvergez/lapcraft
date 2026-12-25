# Account and session

A visitor creates an email/password account or signs in from the form on `/`, then lands on the activity hub. The session survives reloads until they sign out from the user menu.

## Sub-features

- `auth-sign-up` creates an account (name, email, password) and signs in.
- `auth-sign-in` signs an existing account in.
- `auth-bad-credentials` rejects a wrong password with an error toast and stays on the form.
- `auth-session` keeps the user signed in across a reload.
- `auth-sign-out` signs out from the user menu and returns to the form.

## How to get to it (user POV)

- Open `/` (it redirects to `/en`) while signed out. The form shows "Welcome back".
- Choose the "Sign up" toggle at the top of the form, or the "Sign up" link under it.
- Open the user menu in the sidebar footer (the button shows name and email) and choose "Sign out".

## Driving it with verify.sh

Preconditions:

- A fresh instance (`$S up`), signed out. A fresh Chrome profile has no session cookie.

- **Sign up.** Run `$S browser run .agents/skills/verify/journeys/sign-up.mjs`. It writes `sign-up/` evidence and `sign-up/account.json`. `journey.log` ends `PASS sign-up`, and `03-hub-after-sign-up.png` shows "Edit your activities", a "No activities yet" sidebar, and "20 credits Free".
- **Stored user.** Run `$S convex data user --component betterAuth --format jsonl`. There is one row with the journey's email.
- **Sign out.** Run `$S browser click 'role=button[name=/@example.com/]'`, then `$S browser aria 'role=menu'` to find the item, then `$S browser click 'role=menuitem[name="Sign out"]'`. Then `$S browser wait '#auth-email'`: the "Welcome back" form returns.
- **Bad credentials.** Run `$S browser fill '#auth-email' "<email>"`, `$S browser fill '#auth-password' wrong-pass`, and `$S browser click 'button[type=submit]'`. Then `$S browser aria 'role=region[name=/Notifications/]'` shows an error toast, and `#auth-email` is still visible.
- **Sign in.** Fill the email and password from `account.json` and run `$S browser click 'button[type=submit]'`. `$S browser wait 'text=Import file'` passes, and the toast reads "Welcome back".
- **Session.** Run `$S browser open /` and then `$S browser wait 'text=Import file'`: the user is still signed in after the reload.
- **Proof.** Run `$S browser shot auth/signed-in.png` and `$S browser aria --out auth/signed-in.aria.txt`.

## Gotchas

- "Sign in" and "Sign up" each appear twice: a mode toggle and the submit button or footer link. Use `button[type=submit]` to submit, and `role=button[name="Sign up"] >> nth=0` for the toggle.
- The Name field is always in the DOM, collapsed when in sign-in mode. Filling it in sign-in mode does nothing visible.
- Auth runs through `/api/auth/*` on the app, proxied to the Convex site URL. `SITE_URL` on the deployment must equal the app URL (`doctor` checks this). Opening the app as `localhost` instead of `127.0.0.1` breaks the origin match.
- Email verification is off, so sign-up signs in immediately.
