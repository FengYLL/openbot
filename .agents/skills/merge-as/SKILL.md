---
name: merge-as
description: Switch the current branch to a second GitHub account that is already signed in to gh on this computer, with no one-time code. Make the account the author of the developer's commits, use it for the later work on the branch in this thread, and let it approve and merge the pull request when the user asks for the merge. Use only when the user types /merge-as.
disable-model-invocation: true
---

# Merge as

`/merge-as` gives the current branch to a second GitHub account. The skill
changes the commit author. The later work on this branch in this thread then uses
that account. When the user asks for the merge, the account approves the pull
request and immediately merges it.

The skill uses an account that is already signed in to `gh` on this computer. It
never starts a sign-in and never asks for a code.

| Command | Action |
| --- | --- |
| `/merge-as` | Use the second account in `gh`. |
| `/merge-as <account>` | Use this account. Necessary only with more than one second account. |
| `/merge-as logout [<account>]` | Do only "Sign out" below. |

This skill never merges and never opens a pull request by itself. The user asks
for that after it.

`/as` is a short name for this skill (`.agents/skills/as/`). No other skill
knows about this one, and all its rules are in this file. To remove it, a person
deletes these two folders.

When the user invokes this skill, they approve one author rewrite of this
branch, one `--force-with-lease` push of it, and the end of auto-merge on its pull
request. When they later ask for the merge, they also permit the approval
immediately before it. Do not start this skill when the user did not type its
command: no sign-in stops you.

When the second account belongs to a different person, that person must agree to
these uses. Never ask for a password or a token, and never print a token.

In the commands below, write the real values in place of `<...>`:

- `<branch>`: `git branch --show-current`. Stop when it is `main`, but not for
  `/merge-as logout`.
- `<default>`: the active account of `gh`. Other sessions on this computer use it
  at the same time. Never run `gh auth switch`, and never sign it out.
- `<account>`: the second account. Step 1 finds it.
- `<use-account>`: this text. It runs one command as `<account>` and does not
  change `<default>`:

```
T="$(gh auth token --user <account>)" && GH_TOKEN="$T"
```

   Keep the `&&`. With an empty `GH_TOKEN`, `gh` uses `<default>` and gives no
   error.

## Step 1: Find the account

1. Write down `<default>`: `gh api user --jq .login`.
2. List the accounts: `gh auth status --hostname github.com`. Select `<account>`,
   which is not `<default>`. Use the first line that applies:
   - the account in the command;
   - the account in the account line of `TASKS.md` for `<branch>`;
   - the only other account in the list;
   - with more than one other account, ask the user which one.
3. `<use-account> gh api user --jq .login` must print `<account>`.
4. `gh api repos/openbot-hub/openbot/collaborators/<account>/permission --jq .permission`
   must print `write` or `admin`.
5. When `git diff --name-only origin/main...HEAD` lists a file in
   `.github/workflows/`, `gh auth status` must list the `workflow` scope for
   `<account>`. GitHub refuses the push without it.

When an item fails, stop and tell the user why. Change nothing, and do not start a
sign-in. When the list has no second account, or its token or scope is not good,
say that `gh` cannot use an account that is signed in only in the browser. When
`~/.config/gh-merge-as/` exists, also say that an older version kept a token
there, and that `/merge-as logout` deletes it. Give
the user this command. They run it one time for each computer, in their own
terminal, with the second account active in the browser. GitHub shows a one-time
code for this step only:

```
gh auth login --hostname github.com --git-protocol https --web --scopes workflow && gh auth switch --hostname github.com --user <default>
```

The second part makes `<default>` active again. Until then, other sessions use the
second account.

## Step 2: Change the author

Change only the commits of the developer who runs this skill. When a commit has
another person as its author, keep it and name it in the report.

1. Confirm that `git status --short` prints nothing. Run `git fetch origin main`.
2. Get the head on GitHub: `git ls-remote origin refs/heads/<branch>`. When it
   prints a SHA that is not `git rev-parse HEAD`, stop and ask.
3. Get `<email>`, the public address of the account. Do not use a private
   address: `gh api users/<account> --jq '"\(.id)+\(.login)@users.noreply.github.com"'`.
4. List the commits: `git log --format='%h %an <%ae>' origin/main..HEAD`. When
   `<account>` is already the author of each commit of the developer, go to
   Step 3. The developer can have more than one address in this list: write down
   each one. When you are not sure that an address is theirs, ask.
5. Write down `<old-sha>`: `git rev-parse HEAD`.
6. Rewrite the author. The files, the messages and the committer do not change,
   and merge commits stay:

```
FILTER_BRANCH_SQUELCH_WARNING=1 git filter-branch -f --env-filter '
  case "$GIT_AUTHOR_EMAIL" in
    "<developer email 1>" | "<developer email 2>")
      export GIT_AUTHOR_NAME="<account>" GIT_AUTHOR_EMAIL="<email>" ;;
  esac' origin/main..HEAD
```

7. List the commits again: no address of the developer remains. Then compare the
   two histories. This command must print nothing:

```
diff <(git log --format='%T %B' origin/main..<old-sha>) <(git log --format='%T %B' origin/main..HEAD)
```

   If not, run `git reset --keep <old-sha>` and stop.
8. When the branch is on GitHub, push it with a lease:

```
<use-account> git -c credential.helper= -c credential.helper='!gh auth git-credential' \
  push --force-with-lease=refs/heads/<branch>:<old-sha> \
  https://github.com/openbot-hub/openbot.git HEAD:refs/heads/<branch>
```

   When the lease fails, another person pushed. Stop and ask. When the branch
   is not on GitHub, do not push.

## Step 3: Keep the account for this thread

1. Write one line in `TASKS.md` at the worktree root. Git ignores this file, and
   it stays available after the context is summarized:

```
Account for <branch>: <account> <email>. Obey "Use the account" in .agents/skills/merge-as/SKILL.md.
```

2. When the branch has an open pull request with auto-merge on, turn it off:
   `<use-account> gh pr merge <pr> --disable-auto`. If not, GitHub can merge it
   before the approval.
3. Older versions of this skill kept a token in `~/.config/gh-merge-as/<account>`
   and `~/.config/gh-merge-as-<branch>`, with `-` for each `/` in the branch name.
   Delete these two folders when they exist.

Stop here and give the report. Do not approve the pull request and do not merge
it.

## Use the account

Obey this section for all later work on `<branch>` in this thread, until the
pull request is merged. It also applies when the user starts a different skill
that commits, pushes, or uses `gh`: do the steps of that skill, and add the
account to its commands.

1. Read the account line in `TASKS.md` when the values are not in the context.
2. Run `<use-account> gh api user --jq .login`. When it does not print
   `<account>`, stop and ask the user to run `/merge-as` again. Do not use
   `<default>` in its place.
3. Put `<use-account>` before each `gh` command that writes to GitHub. Push with
   the command form of Step 2, item 8, without the lease option. A push to
   `origin` can use `<default>`. For the same reason, do not approve or merge
   with a different tool than `gh`.
4. Put `GIT_AUTHOR_NAME=<account> GIT_AUTHOR_EMAIL=<email>` before each
   `git commit` and `git merge`.
5. Open a new pull request with `<default>`: `gh pr create --head <branch>`, with
   no `<use-account>`. GitHub refuses an approval from the account that opened
   the pull request, and it cannot change that account later.
6. Do not turn on auto-merge, also when a different skill says so, such as
   `/ship`. GitHub would merge before the approval. Wait for the checks, then
   obey "Approve and merge".

## Approve and merge

Do this only when the user asked for the merge, also through a skill such as
`/ship`. Do not approve before that, and do not approve when you cannot merge
immediately after it.

1. Get the pull request:
   `gh pr view <pr> --json number,state,isDraft,author,headRefOid,mergeStateStatus,reviewDecision,autoMergeRequest,reviews,files`.
   Stop when it is not open or is a draft. When `autoMergeRequest` is not `null`,
   turn it off as Step 3 says. `mergeStateStatus` must be `CLEAN`. `UNKNOWN` means
   that GitHub calculates it: read it again. `BLOCKED` is permitted only when
   `reviewDecision` is `REVIEW_REQUIRED` and an approval is the only missing item.
   Stop for each other value.
2. Each check must be success or skipped on the head SHA: `gh pr checks <pr>`.
   `NorbiAI review` must be success, and no `blocker` finding or review
   conversation can be open. If not, do not approve and do not merge.
3. Read the changed files. A change to a database migration, `AGENTS.md`, secret
   redaction, or the renderer-to-main trust boundary is a protected area: a
   person must approve this head SHA. If no person did, do not merge. If a person
   did, go to item 5: `<account>` does not approve a protected area.
4. Approve with no text, and write down the review `id`:

```
<use-account> gh api -X POST repos/openbot-hub/openbot/pulls/<pr>/reviews \
  -f commit_id=<head-sha> -f event=APPROVE --jq '{id, state, user: .user.login}'
```

   Skip this item when `<account>` already approved this head SHA, or when
   `<account>` opened the pull request. An approval of an older commit is not
   sufficient.
   The approval is a mark that the account accepts the pull request. It is not a
   code review: do not call it one in the report.
5. Merge immediately, with the same account:

```
<use-account> gh pr merge <pr> --squash --match-head-commit <head-sha>
```

   Do not use `--admin`. For a 5xx or `Merge already in progress`, GitHub can
   still do the merge: obey "Direct merge" in `.agents/skills/ship/SKILL.md`, with
   `<use-account>` and with no auto-merge.
   When the merge does not occur, remove the approval of item 4, so that no
   approval stays on a pull request that did not merge:

```
<use-account> gh api -X PUT repos/openbot-hub/openbot/pulls/<pr>/reviews/<id>/dismissals \
  -f event=DISMISS -f message='The merge did not complete.' --jq .state
```

   When the head changed, start again at item 1. For each other reason, stop and
   report it. Only some accounts can merge to `main`: when `<account>` cannot, a
   maintainer must merge.
6. Read the author on `main`:
   `gh api repos/openbot-hub/openbot/commits/<merge-sha> --jq .author.login`.
   Report the approval (done, or skipped with the reason), the account that
   merged, and the author.
7. Delete the account line in `TASKS.md`. Do not sign out: the user does that with
   `/merge-as logout`.

## Sign out

Do this only for `/merge-as logout`, or when the user asks to sign out:

1. Write down `<default>`. Select the account: the one in the command, or the only
   other account in `gh` and in the folder names of `~/.config/gh-merge-as/`. When
   there is more than one, ask. When it is `<default>`, stop: other sessions use
   it.
2. When `gh auth status` lists the account, run
   `gh auth logout --hostname github.com --user <account>`. Always give `--user`.
3. `gh api user --jq .login` must still print `<default>`, and
   `gh auth token --user <account>` must fail. Do not print its output. If not,
   tell the user.
4. Delete the account line in `TASKS.md` when it names this account. Always delete
   the two folders of Step 3, item 3, also when `gh` did not list the account.
5. Tell the user that the next `/merge-as` needs the command of Step 1 again, and
   that the token stays valid on GitHub. To end it there, the owner revokes
   "GitHub CLI" at https://github.com/settings/applications. This also ends the
   other `gh` sign-ins of that account.

## Report format

| Step | Result | Evidence |
| --- | --- | --- |
| Account | found / stopped, with the reason | second account, default account |
| Author | changed / already correct | old SHA, new SHA |
| Auto-merge | turned off / was off | pull request |

Then state:

- the commits of other people that did not change;
- the account that opened the pull request. GitHub cannot change it, and it is the
  author on `main` after a squash merge. `<account>` is then a co-author. When
  `<account>` opened the pull request, there is no approval;
- that the account approves immediately before the merge, when the user asks for
  the merge in this thread. A merge by hand on GitHub gets no approval;
- that the account stays in use for this branch in this thread. In a new thread,
  the user runs `/merge-as` again.
