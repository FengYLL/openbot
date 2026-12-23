---
name: merge-as
description: Switch the current branch to a second GitHub account. Open a gh sign-in, make the account that signs in the author of the developer's commits, use it for the later work on the branch in this thread, and approve the open pull request. Never merges. Use only when the user types /merge-as.
disable-model-invocation: true
---

# Merge as

`/merge-as` gives the current branch to a second GitHub account. It has no
arguments: the account is the one that approves the sign-in. The skill changes
the commit author and approves the open pull request. The later work on this
branch in this thread then uses that account.

This skill never merges and never opens a pull request. The user asks for that
after it.

`/as` is a short name for this skill (`.agents/skills/as/`). No other skill
knows about this one, and all its rules are in this file. To remove it, a person
deletes these two folders.

When the user invokes this skill, they approve one author rewrite of this
branch, one `--force-with-lease` push of it, and an approval of its pull
request when Step 4 permits it. The owner of the account gives their consent
for this branch when they approve the sign-in. Never ask for their password or
token.

In the commands below, write the real values in place of `<...>`. Do not keep
them in shell variables: a later command does not see them.

- `<branch>`: `git branch --show-current`. Stop when it is `main`.
- `<folder>`: `~/.config/gh-merge-as-<branch>`, with `-` for each `/` in the
  branch name.
- `<account>`: the account that signed in to `<folder>`. Step 1 finds it. Do not
  ask the user for it.

## Step 1: Sign in

Each branch has its own sign-in folder. Other sessions on this computer use the
default account at the same time. Never run `gh auth switch` to the second
account, and never sign out the default account.

To sign out of `<folder>`, delete it with `rm -r <folder>`: it holds the only
copy of the token. Never run `gh auth logout`. It also deletes the tokens in the
system keychain, which other sessions use. After each sign-out, do item 7.

1. Write down the default account: `gh api user --jq .login`.
2. Run `GH_CONFIG_DIR=<folder> gh api user --jq .login`. When it prints an
   account, the owner already signed in for this branch. Go to item 6. Do not
   use the sign-in of a different branch. Sign in again when the branch changes a
   workflow file and `GH_CONFIG_DIR=<folder> gh auth status` does not list the
   `workflow` scope.
3. Start the sign-in in the background:

```
mkdir -p <folder> && chmod 700 <folder>
GH_CONFIG_DIR=<folder> BROWSER=true gh auth login --hostname github.com \
  --git-protocol https --skip-ssh-key --insecure-storage --web \
  </dev/null ><folder>/login.log 2>&1
```

   `--insecure-storage` keeps the token as plain text in this private folder.
   The system keychain is shared by all folders, so a second sign-in there can
   change the default account.
   When `git diff --name-only origin/main...HEAD` lists a file in
   `.github/workflows/`, add `--scopes workflow`: GitHub refuses the push
   without it. If not, do not ask for that scope.
4. Read the link and the one-time code from `<folder>/login.log`. Show both to
   the user before you wait, the link as a clickable link. Say that the account
   that is active in the browser becomes the author. The code expires after 15
   minutes.
5. When the command ends, delete `<folder>/login.log`. When the sign-in is not
   possible or expires, stop and give the reason. Change nothing else.
6. Write down `<account>`: `GH_CONFIG_DIR=<folder> gh api user --jq .login`.
   When it is the default account, there is nothing to switch. Sign out of
   `<folder>`, tell the user to select a different account in the browser, and
   stop.
7. `gh api user --jq .login` must still print the default account. If not, run
   `gh auth switch --user <default account>` and check again.
8. `gh api repos/openbot-hub/openbot/collaborators/<account>/permission --jq .permission`
   must print `write` or `admin`. If not, sign out of `<folder>`, tell the user
   to select a different account in the browser, and stop.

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
GH_CONFIG_DIR=<folder> git -c credential.helper= -c credential.helper='!gh auth git-credential' \
  push --force-with-lease=refs/heads/<branch>:<old-sha> \
  https://github.com/openbot-hub/openbot.git HEAD:refs/heads/<branch>
```

   When the lease fails, another person pushed. Stop and ask. When the branch
   is not on GitHub, do not push.

## Step 3: Keep the account for this thread

Write one line in `TASKS.md` at the worktree root. Git ignores this file, and it
stays available after the context is summarized:

```
Account for <branch>: <account> <email>, folder <folder>. Obey "Use the account" in .agents/skills/merge-as/SKILL.md.
```

## Step 4: Approve the pull request

Find the pull request:
`GH_CONFIG_DIR=<folder> gh pr view --json number,state,isDraft,author,headRefOid,files`.
Skip this step, and give the reason in the report, when:

- there is no open pull request. `<account>` opens it later, and GitHub refuses
  an approval from the account that opened the pull request;
- `<account>` opened the pull request;
- the pull request is a draft.

The approval is a mark that the account accepts the pull request. It is not a
code review: do not call it one in the report. Do not wait for CI or the NorbiAI
review: "Use the account", item 5, checks them before the merge.

Read the changed files first. Do not approve a change to a database migration,
`AGENTS.md`, secret redaction, or the renderer-to-main trust boundary. A person
must review it.

Approve with no text:

```
GH_CONFIG_DIR=<folder> gh api -X POST repos/openbot-hub/openbot/pulls/<pr>/reviews \
  -f commit_id=<head-sha> -f event=APPROVE --jq '{state, user: .user.login}'
```

When the user started `/merge-as`, stop here and give the report. Do not merge.

## Use the account

Obey this section for all later work on `<branch>` in this thread, until the
pull request is merged. It also applies when the user starts a different skill
that commits, pushes, or uses `gh`: do the steps of that skill, and add the
account to its commands.

1. Read the account line in `TASKS.md` when the values are not in the context.
2. Run `GH_CONFIG_DIR=<folder> gh api user --jq .login`. When it does not print
   `<account>`, stop and ask the user to run `/merge-as` again. Do not use
   the default account.
3. Put `GH_CONFIG_DIR=<folder>` before each `gh` command. Do not export it.
   Push with the command form of Step 2, item 8, without the lease option. A
   push to `origin` can use the default account. Add `--head <branch>` to
   `gh pr create`, because this push sets no upstream branch.
4. Put `GIT_AUTHOR_NAME=<account> GIT_AUTHOR_EMAIL=<email>` before each
   `git commit` and `git merge`.
5. Before a merge that the user asked for, do these checks on the head SHA:
   - `Check` and `NorbiAI review` are success, and no `blocker` finding or review
     conversation is open. If not, do not merge. GitHub does not require the
     NorbiAI review, so it does not stop the merge.
   - The changes touch no protected area of Step 4, or a person approved this
     head SHA. If not, do not merge.
   - The pull request has an approval from `<account>`. If not, do Step 4. A
     later push does not remove an approval. When Step 4 skips the approval,
     continue with the merge.
6. After the merge, read the author on `main`:
   `gh api repos/openbot-hub/openbot/commits/<merge-sha> --jq .author.login`.
   Then remove the account as "Remove the account" says.

## Remove the account

Do this after the merge, or when the user asks to stop the use of the account:

1. Sign out of `<folder>` as Step 1 says.
2. Delete the account line in `TASKS.md`.

## Report format

| Step | Result | Evidence |
| --- | --- | --- |
| Sign-in | new / already done for this branch | active account, default account |
| Author | changed / already correct | old SHA, new SHA |
| Approval | done / skipped / refused, with the reason | head SHA |

Then state:

- the commits of other people that did not change;
- the author on `main` after a squash merge. It is the account that opens the
  pull request. When a different account already opened it, `<account>` is only
  a co-author;
- that the account stays in use for this branch in this thread. In a new thread,
  the user runs `/merge-as` again. It uses the same sign-in.
