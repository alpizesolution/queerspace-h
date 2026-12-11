# Member accounts: guest, or a permanent username and password

Two completely separate sign-in systems:

| | Who | How | Where |
|---|---|---|---|
| **Members** | everyone using QUEERSPACE | Guest (no login), or an optional permanent **username + password** | `src/services/memberAccount.ts`, `api/account.js` |
| **Administrators** | the team | **Google sign-in** plus an `admins/{uid}` document | `src/services/adminService.ts`, `isAdmin()` in `firestore.rules`, `requireAdmin` in `api/_lib.js` |

Members never see Google sign-in, and a username login can never be an administrator: admin status needs a Google sign-in token *and* the
`admins/{uid}` document, exactly as before. `src/components/AuthBoundaries.test.ts` and the rules tests `UN-01..03` enforce this.

## Who counts as a member (enforced on the server)

Firebase authenticates whatever it is given, including a new Email/Password account on a Gmail address made by calling Firebase directly. So
being signed in is **not** enough. `isAuthenticated()` in `firestore.rules` (behind every grant) and `isMemberCredential()` in `api/_lib.js`
(behind every endpoint) accept exactly four things:

| Kind | Condition |
|---|---|
| Guest | anonymous sign-in with no email and no provider attached |
| Username member | login `<username>@u.queerspace.invalid` **and** `usernames/<username>.uid` is this uid |
| Administrator | Google sign-in **and** `admins/{uid}` |
| Grandfathered | `grandfatheredAccounts/{uid}` exists |

Everything else gets `permission-denied` from Firestore and `403 not_allowed` from the API. The one grant outside this is reading your own
`admins/{uid}`, so `/admin` can tell a Google account it is not an admin. `api/account.js` does not require membership (it runs before a name is
registered) and applies its own stricter check. A signed-in account that is refused, on a device with no saved profile, sees the retry screen
with a **Sign out** button.

Covered by `test/api/member-credential.test.js` (every `allow` rule and every handler), `test/api/member-credential.integration.test.js` (real
sign-ins, direct Firestore, the API, the takeover below) and the rules tests `MC-01..05`. To run the whole rules suite as another kind of
member: `RULES_PERSONA=username` or `RULES_PERSONA=grandfathered` (the default persona is a guest).

### What this does not prevent

Firebase still lets a modified client create a real-email account, or move a signed-in account's login email (`verifyBeforeUpdateEmail`; tested
against a throwaway project with email enumeration protection on). The address is then stored **in Firebase Auth**. It gets no access, and the
audit reports it. Preventing the storage itself would need Identity Platform blocking functions or turning off Email/Password sign-up, and the
first does not cover every path; neither is part of this release.

If a member moves their own login email, they lose access, and Firebase frees the internal address. Somebody else can then register it in
Firebase, but **ownership in `usernames/` never moves**, so they get nothing under that name. The original member can no longer sign in with the
username; putting that right is a manual job for the project owner.

## Grandfathered accounts

`grandfatheredAccounts/{uid}` lists, one uid at a time, accounts that existed before usernames and would otherwise lose their data. No client
and no API writes it: the project owner creates each document by hand in the Firebase Console, like `admins/`. The document's fields are not read
(record why, for example `reason: legacy email member`; never the email address). A real email on its own never qualifies.

| Existing category | Treatment |
|---|---|
| Email/Password member with data | list it |
| Non-admin Google account with a completed profile | list it |
| Email/Password accounts with no data (apparent team tests) | not listed |
| Non-admin Google accounts with no profile | not listed |
| Guests, the administrator | need nothing |

Only accounts created before `GRANDFATHER_CUTOFF` (`scripts/audit-member-credentials.mjs`) belong on the list.

## Checking for problems (read-only)

```
GCLOUD_ACCESS_TOKEN="$(gcloud auth print-access-token)" node scripts/audit-member-credentials.mjs --project <projectId>
```

Reports username accounts whose login email changed, internal addresses held by another account, unlisted real-email accounts, unexpected
providers, registry mismatches and bad grandfather records. It changes nothing. Exit code 2 means something was found.

## Legacy email accounts

A few members saved their account with their own email address and a password before usernames existed. Once listed as grandfathered (below)
they are kept exactly as they are:

- **Sign In** accepts "Username or email". An address signs in directly as that Firebase account (same uid). Errors are the same generic ones.
- Settings shows **Saved with email** (never the address) with **Change password**. They are not guests and are never offered a username.
- Nothing migrates them, and **no new account can be created with an email**: Create account only takes a username.
- `/api/account` refuses them. It serves only guests and username logins; Google, email and every other sign-in get 403.

There is no member sign-in for Google. A grandfathered non-administrator Google account keeps working on a device that still holds its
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
"taken" for a new login; the registry adds server-side format and reserved-word enforcement, makes a claim visible before the link, and records
who owns what. **Ownership is permanent and decides access**: a username login is a member only if the registry names that uid.

1. `reserve`: validates (3-20 of `a-z 0-9 _ .`, lowercase, no leading/trailing/doubled dot, not reserved) and records a *pending* claim in a transaction.
2. The app links the password to the guest account.
3. `settle`: reads Firebase (the truth). Linked -> claim becomes *active*. Not linked -> pending claim released.

| Failure | Result |
|---|---|
| link refused (taken, weak password...) | the app settles; claim released |
| app closed after reserving | claim stays pending; the next person who asks gets it once it is older than 10 minutes **and** that account still has no sign-in at all |
| link succeeded but the reply was lost | the account works. A newcomer asking for the name is told it is **taken** (the server checks Firebase before ever reusing a claim, and promotes it to active), at any age of the claim |
| unknown outcome (timeout) | the app reloads the user to see what Firebase holds, then settles; if even that fails a reminder (`queerspace_username_settle`) is kept and the next start settles it |
| a modified client links a name without reserving | `settle` registers it if free and valid, otherwise reports it; nothing is unlinked |

One documented change from the requested rule: a username cannot start or end with `.` or contain `..`, because those are not valid in the local
part of an email address (which is how Firebase stores the login).

## Before deploying (project owner)

Already in place in the production project (`queerkscape`): **Anonymous**, **Email/Password** and **Google** sign-in are enabled, and
**Email enumeration protection** is on. Leave them as they are.

In this order, because publishing the rules before the list exists would lock the grandfathered members out:

1. Run the audit above (read-only) and confirm the uids to grandfather.
2. Create `grandfatheredAccounts/{uid}` for each, in the Firebase Console. The current rules ignore it.
3. **Authentication -> Settings -> Password policy:** require a minimum length of **8**, in "require" mode so a modified client cannot set a
   weaker one. Leave **force upgrade on sign-in off**, so a legacy member with a shorter password is not locked out. No composition rules.
4. Publish the updated `firestore.rules`, as described in `docs/deploying-firebase.md`.
5. Release the site and API to Cloud Run `queerspace-production`, as described in the same page. Until then the old API accepts any sign-in,
   so do this straight after step 4.
6. Run the audit again.

## Blocks belong to the account

The record is `users/{uid}/private/settings.blockedPartnerIds`. The app only ever adds to it (`src/services/blockSync.ts`); profile saves do not
carry it. There is no unblock feature.

- A block is filed on the device under the blocker's uid (`qs_pending_blocks`) before any network call and removed once the server confirms it.
  It is retried on app start, on reconnecting and when the app becomes visible again.
- Pending blocks are sent only to the account they are filed under. A member's survive signing out; a guest's are dropped with the guest account.
- A list saved by an older version has no owner on it. It is uploaded only when the profile held on the device (same pseudonym, no differing
  birthday) shows it is the signed-in account's. Otherwise it keeps hiding those members on that device and is never uploaded.
- Not recoverable: a block already erased by an earlier sign-out or cleared browser data, or still unsent when browser data is cleared.

## Creating a username does not interrupt live updates

Firestore re-checks every live listener when the sign-in token changes, and a refused listener stays dead until reload. `createMemberAccount`
closes the database connection while the credential is linked and reopens it once the new token is in place. Other tabs open at the same
moment are not covered.

## What stays on one device

Intentionally device-only: theme, text size, mute, mature-content choice (a new device starts at "Always hide"), sticker recents and
favourites, dismissed install and test prompts, the Purity Test score, and which reaction you picked on Echoes and room messages (the counts
are in the cloud; the picks are cleared when signing out or switching).

Affects who can reach a member, so it should follow the account but does not yet: the matching filters (age range, location and gender
expression switches, locations after the first). On a new device they are off until set again.

**For a future release (matching filters):** the age range is also stored server-side (`matchPrefs`), but a device that has none sends empty
values when a match is started, and `api/match.js` then deletes the stored range. So matching from a new or cleared device silently removes
the member's age limit there too. The fix is to load the stored filters onto a new device before matching, and to treat "not set on this
device" differently from "turned off by the member".
