# Publishing Firestore rules and indexes

Production is **Google Cloud Run**, service `queerspace-production` (region `asia-southeast1`), in the project `queerkscape`. It is not
Vercel, and pushing to `main` does not release it (see [Releasing the site](#releasing-the-site)). Firestore **rules** and **indexes** are
separate from the site: they live in Firebase and have to be published on their own, or a feature that needs a new rule (or index) fails
in production even though the site is up.

## Releasing the site

1. Get the change onto `live/cloud-run`, the branch production is built from, and check that branch out with no local changes.
2. Run `prepare-cloudbuild.cmd`. It refuses any other branch or uncommitted work, collects the build settings without printing them, and
   prints (but does not run) the `gcloud builds submit` command and the image name.
3. Run the printed command. It builds the image from the `Dockerfile` and pushes it to Artifact Registry.
4. Deploy that image to the Cloud Run service `queerspace-production`. Building an image does not release it.

Runtime settings (server-only secrets and variables) belong to the Cloud Run service, not to the build.

## Rules for doing it safely

- A rules publish replaces the project's **whole** ruleset. Never run it against a project you have not confirmed is the one this
  site uses.
- The scripts below never choose a project for you. You always name it, and a placeholder, an emulator (`demo-…`) id or a
  rules file from another app is refused.
- The production project id is `queerkscape` (the `Dockerfile` and `prepare-cloudbuild.ps1` fix it as `VITE_FIREBASE_PROJECT_ID`).

## From your computer

Sign in once (`npx firebase login`), then, from the `queerspace-h` folder:

```
npm run check:firebase -- --project <id>     # read-only: which indexes the project is missing
npm run deploy:firebase -- --project <id> --print   # shows exactly what would run
npm run deploy:firebase -- --project <id>    # publishes rules and indexes (add --rules or --indexes for one)
```

`.firebaserc.example` shows the file to copy to `.firebaserc` if you would rather set the project once.

## From GitHub

Actions → **Deploy Firestore rules and indexes** → Run workflow. It runs the rules tests first, then publishes. It needs the
repository variable `FIREBASE_PROJECT_ID` and the secret `FIREBASE_SERVICE_ACCOUNT` (see the workflow's header), ideally on a
`production` environment with required reviewers. It never runs by itself.

## After a deploy

- `npm run check:firebase -- --project <id>` should say every index is there. A missing composite index shows up in the app as
  "Couldn't load …" with a retry, not as an empty list.
- Try the feature that needed the change.

## Production builds

`npm run build` first runs `scripts/check-env.mjs`, which warns about missing or placeholder Firebase settings. It only *fails* a build
marked `VERCEL_ENV=production`, which Cloud Build does not set, so for production the check that counts is `prepare-cloudbuild.ps1`.
