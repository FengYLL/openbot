---
name: mobile-release-version
description: Release a new store version of the OpenBot mobile app from start to end. Wait for named pull requests to merge, bump the version (major, minor or patch), merge the release notes, run the Release mobile pipeline, fix what fails in a separate worktree, and notify the user when the build is on TestFlight and Google Play. Use when asked to release, bump or ship a new mobile version, or to send the app to TestFlight or Google Play.
---

# Release a mobile version

Input: the increment (`patch`, `minor` or `major`) or a version, and optionally pull requests to wait
for and one platform (`ios` or `android`). The default is a patch for both platforms.

Example: `/mobile-release-version minor, wait for #38136 and #38138`.

When the user invokes this skill, they approve these actions for this release only, and only when
each gate before them is green:

- the merge of the version PR;
- the start of `release-mobile.yml` on `main`, which sends the builds to TestFlight and to the Google
  Play internal track;
- the merge of a fix PR that this release needs, when the pipeline fails on it.

This skill does not approve: the merge of the pull requests that the release waits for, a release to
the App Store or to Google Play production, an OTA update, or a second version bump. Stop and ask for these.

A change that phones can get as an OTA update needs no store version. When no native file changed
since the last `mobile-build/*` tags (`bun run mobile:ota:check`), tell the user that
`release-mobile-ota` is possible, and continue with the store release that they asked for.

## Step 0 — prepare

1. Keep a checklist in `TASKS.md` with one item per step.
2. Work in a clean worktree. `git fetch origin main --tags`. Run `bun install --frozen-lockfile`.
3. Find the version of `main` (`apps/mobile/app.json`) and compute the next version. When the user
   gave a version, it must be the result of one increment. When it is not, stop and ask.
4. List the last runs of each of `release-mobile.yml`, `release-ios.yml` and `release-android.yml`
   (`gh run list --workflow <file> --limit 3`). The last two start the same pipeline. When a release
   runs or waits, stop and ask.

## Step 1 — wait for the pull requests

For each pull request that the user named:

1. Read its state, its checks and its merge state.
2. Merged: continue. Closed with no merge: stop and ask.
3. Open: watch it with `watch_pull_request` when that tool exists. Otherwise poll at most once each
   2 minutes. Do not merge it, and do not push to it, unless the user asks.
4. When a check fails, or the pull request has a merge conflict, tell the user at once which pull
   request blocks the release and why. Then continue the wait.

When all are merged, `git fetch origin main` and confirm that `origin/main` contains each merge commit.

## Step 2 — audit and bump

1. Run the `release-upgrade-safety` gates that apply to mobile for the range from the last
   `mobile-build/*` tag to `origin/main`. A stop there is a stop here.
2. Make the branch `mobile-release/prepare-<version>` from `origin/main`.
3. Run `bun run mobile:release:patch` (or `minor`, `major`). When it says that an older version is
   still in review on both stores, stop and ask: the user must mark it as available or as skipped.
4. Read the new section in `apps/mobile/CHANGELOG.md`. Correct wrong or duplicate notes.
5. Check it before you push: `bun run mobile:release:check version --platform <all, ios or android>`.
6. Commit, push, open the PR, and take it through gates 2 to 5 of the `ship` skill. The title is
   `release: prepare the mobile app v<version>`.
7. Wait until the merge commit is on `origin/main`.

## Step 3 — run the pipeline

```bash
gh workflow run release-mobile.yml --ref main -f platform=<both, ios or android> -f expect_version=<version>
```

Use `both` only when the user did not name one platform.

The workflow file `.github/workflows/release-mobile.yml` is one graph:

| Stage | Jobs | A failure means |
| --- | --- | --- |
| Prechecks | version, source, core flows, bundles, Google Play, App Store Connect | Nothing was built and no build number was used |
| Builds | iOS, Android, Wear OS | The native compile failed |
| Uploads | TestFlight, Google Play, Wear OS | The signed builds are saved, so a re-run does not build again |
| Store check | On TestFlight, On Google Play, On Wear OS | The store did not finish the processing |

Find the run ID, and give the user the link. Watch the run in the background
(`gh run watch <run-id> --exit-status --interval 60`). Do other work or end the turn during the wait.

## Step 4 — when a job fails

Read only the failed log: `gh run view <run-id> --log-failed`. Name the cause, then choose:

| Cause | Action |
| --- | --- |
| Network, runner lost, store API timeout | `gh run rerun <run-id> --failed`, one time for each job |
| Upload failed after a good build | `gh run rerun <run-id> --failed`. Do not start a new run |
| The upload worked, only the store check failed | Do not upload again. Read the state in the store, then rerun the failed job |
| Code, native patch, bundle, or a connection or chat protocol test | Fix it, as below |
| Expired agreement, certificate, provisioning profile, missing Play track | Only the user can correct it. Tell them the exact page or command, and wait |

To fix code:

1. Make a new worktree and a new branch from `origin/main`. Do not reuse the worktree of the release.
2. Make the smallest fix. Run the precheck that failed, locally when it can run there
   (`bun run mobile:release:check bundle --platform <platform>`, or the named test).
3. Run the `ship` skill on that branch.
4. Start `release-mobile.yml` again from Step 3, with the same `expect_version`. The version does not
   change: no store has it. When one platform is already on its store, use `platform` for the other.

Never weaken or skip a check to make the pipeline green. When the same job fails two times on the
same cause after a fix, stop and report it.

Do not remove the worktree of a fix before its PR is merged.

## Step 5 — notify the user

The user wants one message when each selected platform is ready. The store check job of each one must
be green (**On TestFlight**, and **On Google Play** with **On Wear OS**): an accepted upload is not
enough.

Send it with the push notification tool when one exists, and write it as the last message:

- the version, and the build number of each platform. Say when Wear OS failed or was not built;
- the run link and the time that it took;
- the fix PRs of this release;
- **Test the app by hand.** The pipeline does not start it. Check sign-in with an email code and with a
  QR code, chat speed and streaming, and voice mode;
- the next steps after that test, which the user does: submit the build for review in App Store Connect, promote it in
  Play Console, then `bun run mobile:release` (3) when a store makes it available.

When one selected platform is ready and another needs the user, say so at once. Do not wait for both.
