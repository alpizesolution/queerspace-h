# Member accounts: guest, or a permanent username and password

Two completely separate sign-in systems:

| | Who | How | Where |
|---|---|---|---|
| **Members** | everyone using QUEERSPACE | Guest (no login), or an optional permanent **username + password** | `src/services/memberAccount.ts`, `api/account.js` |
| **Administrators** | the team | **Google sign-in** plus an `admins/{uid}` document | `src/services/adminService.ts`, `isAdmin()` in `firestore.rules`, `requireAdmin` in `api/_lib.js` |

Members never see Google sign-in, and a username login can never be an administrator: admin status needs a Google sign-in token *and* the
`admins/{uid}` document, exactly as before. `src/components/AuthBoundaries.test.ts` and the rules tests `UN-01..03` enforce this.

## Legacy email accounts

A few members saved their account with their own email address and a password before usernames existed. They are kept exactly as they are:

- **Sign In** accepts "Username or email". An address signs in directly as that Firebase account (same uid). Errors are the same generic ones.
- Settings shows **Saved with email** (never the address) with **Change password**. They are not guests and are never offered a username.
- Nothing migrates them, and **no new account can be created with an email**: Create account only takes a username.
- `/api/account` refuses them. It serves only guests and username logins; Google, email and every other sign-in get 403.

There is no member sign-in for Google. A non-administrator account that has Google linked keeps working on a device that still holds its
session, but has no way to sign in on a new one; deciding what to do for those is still open.

## Never overwriting a profile that has not been read

On a new device the app knows nothing about the member until their cloud profile is read. Until then it shows a loading screen, or a
retry screen if the read fails (including an offline cache answering "not found"): never the birthday or profile forms. For the same
account, nothing is written to the profile and no pseudonym is reserved until that read has succeeded in this visit, and a save can never
turn a completed profile back into an unfinished one. Covered by `src/components/ProfileOverwrite.test.tsx`.

## Four different things

| | What it is | Changes? | Seen by others? |
|---|---|---|---|
| **Firebase uid** | the permanent internal account id | never | no |
| **Username** | the permanent login name | never | **no, never** |
| **Password** | the credential | yes, while signed in | no |
| **Pseudonym** | the public name | per the existing profile rules | yes |

The username is stored in Firebase Auth as the Email/Password address `<username>@u.queerspace.invalid` (`.invalid` is a reserved TLD and can
never receive mail). No screen shows or builds that address; screens receive only the username.

## Flows

**First visit (no saved session on the device).** `Root.tsx` waits for Firebase to restore a session. None -> Welcome:

- **Get Started** -> birthday -> profile -> *account choice* (Create an account / Continue as Guest)
- **Continue as Guest** -> birthday -> profile -> straight in (never asked again; Settings holds the upgrade)
- **Sign In** -> username (or legacy email) + password -> that account, with its own cloud profile (no birthday or profile again)

The guest (anonymous) account is created only when Get Started or Continue as Guest is chosen (`allowAnonymousSignIn()`), never before.
Signing in therefore leaves no unused anonymous account behind. A device that already has a session skips Welcome entirely, so existing
members see no change. `/admin` never goes through `Root`.

**Guest -> account** (account choice, or Settings -> Account & Security -> Create account). `linkWithCredential` on the existing guest user: the
uid, profile, birthday, pseudonym, posts, Signals and Stardust stay exactly where they are. Nothing is copied; no second account exists.

**Another device.** Welcome -> Sign In -> `signInWithEmailAndPassword` -> same uid -> same cloud profile loads.

**Signing in over a guest session** (Settings -> "Sign in to a different account") first explains that the current guest profile is not saved to
an account and cannot be brought back, offers "Create an account instead", and never merges anything.

**Forgotten password.** There is no reset in this release (the login has no real email behind it). Changing the password while signed in works
(re-enter the current one). The create-account screen says so. A recovery code can be added later without touching authentication: the
`usernameOwners/{uid}` record is the natural place for it.

## Username reservation (`api/account.js`, `api/_account.js`)

Server-only collections `usernames/{key}` and `usernameOwners/{uid}` (rules deny every client read and write). Firebase Auth is the final judge of
"taken"; the registry adds server-side format and reserved-word enforcement, makes a claim visible before the link, and remembers who holds what.
**It is not an authorization mechanism: nothing is allowed or denied because of it.**

1. `reserve`: validates (3-20 of `a-z 0-9 _ .`, lowercase, no leading/trailing/doubled dot, not reserved) and records a *pending* claim in a transaction.
2. The app links the password to the guest account.
3. `settle`: reads Firebase (the truth). Linked -> claim becomes *active*. Not linked -> pending claim released.

| Failure | Result |
|---|---|
| link refused (taken, weak password...) | the app settles; claim released |
| app closed after reserving | claim stays pending; the next person who asks, once it is older than 10 minutes **and** Firebase shows it was never linked, gets it |
| link succeeded but the reply was lost | the account works. A newcomer asking for the name is told it is **taken** (the server checks Firebase before ever reusing a claim, and promotes it to active), at any age of the claim |
| unknown outcome (timeout) | the app reloads the user to see what Firebase holds, then settles; if even that fails a reminder (`queerspace_username_settle`) is kept and the next start settles it |
| a modified client links a name without reserving | `settle` registers it if free and valid, otherwise reports it; nothing is unlinked |

One documented change from the requested rule: a username cannot start or end with `.` or contain `..`, because those are not valid in the local
part of an email address (which is how Firebase stores the login).

## Before deploying (project owner)

Already in place in the production project (`queerkscape`): **Anonymous**, **Email/Password** and **Google** sign-in are enabled, and
**Email enumeration protection** is on. Leave them as they are.

1. **Authentication -> Settings -> Password policy:** require a minimum length of **8**, in "require" mode so a modified client cannot set a
   weaker one. Leave **force upgrade on sign-in off**, so a legacy member with a shorter password is not locked out. No composition rules.
2. Publish the updated `firestore.rules` (adds deny-all rules for `usernames` and `usernameOwners`), as described in
   `docs/deploying-firebase.md`.
3. Release the site to Cloud Run `queerspace-production`, as described in the same page.

**Verify in a throwaway Firebase project, not production** (creating a test user in production would modify production data): with enumeration
protection on, a signed-in Email/Password user calling `updateEmail` should be refused (`auth/operation-not-allowed`). The emulator does not model this
policy, so it cannot be proven in the automated tests; `AuthBoundaries.test.ts` instead guarantees the app contains no call that changes a login address.
