---
name: merge-as
description: Switch the current branch to a second GitHub account. Use the saved gh sign-in of the account or open a new one, make the account the author of the developer's commits, use it for the later work on the branch in this thread, and approve the open pull request. Never merges. Use only when the user types /merge-as.
disable-model-invocation: true
---

# Merge as

`/merge-as` gives the current branch to a second GitHub account. The skill
changes the commit author and approves the open pull request. The later work on
this branch in this thread then uses that account.

The account signs in one time on each computer. All branches, worktrees and
threads then use the saved sign-in.

| Command | Action |
| --- | --- |
| `/merge-as` | Use the saved account. With no saved account, sign in. |
| `/merge-as <account>` | Use this saved account. |
| `/merge-as new` | Sign in to one more account, and use it. |
| `/merge-as logout [<account>]` | Do only "Sign out" below. |

This skill never merges and never opens a pull request. The user asks for that
after it.

`/as` is a short name for this skill (`.agents/skills/as/`). No other skill
knows about this one, and all its rules are in this file. To remove it, a person
deletes these two folders.

When the user invokes this skill, they approve one author rewrite of this
branch, one `--force-with-lease` push of it, and an approval of its pull
request when Step 4 permits it. Do not start this skill when the user did not
type its command: a saved sign-in does not stop you.

The owner of the account gives their consent for all later uses on this computer
when they approve the sign-in. Never ask for their password or token.

In the commands below, write the real values in place of `<...>`. Do not keep
them in shell variables: a later command does not see them.

- `<branch>`: `git branch --show-current`. Stop when it is `main`, but not for
  `/merge-as logout`.
- `<account>`: the second account. Step 1 finds it.
- `<folder>`: `~/.config/gh-merge-as/<account>`, the saved sign-in.
- `<new-folder>`: `~/.config/gh-merge-as/.new-<branch>`, with `-` for each `/`
  in the branch name. It holds a sign-in until its account is known.

## Step 1: Sign in

Other sessions on this computer use the default account at the same time. Never
run `gh auth switch` to the second account, and never sign out the default
account.

1. Write down the default account: `gh api user --jq .login`.
2. Select the account. Use the first line that applies:
   - The command is `/merge-as new`: go to item 4.
   - The command names an account: use it. When it has no folder, go to item 4.
   - `TASKS.md` has an account line for `<branch>`: use that account.
   - `ls ~/.config/gh-merge-as` shows one account: use it. When it shows more
     than one, ask the user which one. When it shows none, go to item 4.
3. Run `GH_CONFIG_DIR=<folder> gh api user --jq .login`:
   - It prints `<account>`: the sign-in is good. Go to item 8.
   - It prints `HTTP 401`, or it says to run `gh auth login`: go to item 4.
   - It gives a different result, such as a network error: stop and give the
     reason. Do not start a new sign-in.
4. Start the sign-in in the background:

```
mkdir -p <new-folder> && chmod 700 ~/.config/gh-merge-as <new-folder>
GH_CONFIG_DIR=<new-folder> BROWSER=true gh auth login --hostname github.com \
  --git-protocol https --insecure-storage --web --scopes workflow \
  </dev/null ><new-folder>/login.log 2>&1
```

   `--insecure-storage` keeps the token as plain text in this private folder.
   The system keychain is shared by all folders, so a second sign-in there can
   change the default account. GitHub refuses a push that changes a workflow
   file without the `workflow` scope.
5. Read the link and the one-time code from `<new-folder>/login.log`. Show both
   to the user before you wait, the link as a clickable link. The code expires
   after 15 minutes. Also say that:
   - the account that is active in the browser becomes the author;
   - the sign-in stays on this computer for all branches until
     `/merge-as logout`. When the account belongs to a different person, that
     person must agree to this.
6. When the command ends, also when it fails, `gh api user --jq .login` must
   still print the default account. If not, run
   `gh auth switch --user <default account>` and check again. Then, when the
   sign-in was not possible or expired, delete `<new-folder>`, stop and give the
   reason. Change nothing else.
7. Write down `<account>`: `GH_CONFIG_DIR=<new-folder> gh api user --jq .login`.
   When it is the default account, or not the account that item 2 selected,
   delete `<new-folder>`, tell the user to select the correct account in the
   browser, and stop. If not, save the sign-in. This also replaces an old token
   of the same account:

```
rm <new-folder>/login.log
mkdir -p <folder> && chmod 700 <folder>
mv -f <new-folder>/*.yml <folder>/ && rmdir <new-folder>
```

8. When `<account>` is the default account, there is nothing to switch: tell the
   user and stop.
9. `gh api repos/openbot-hub/openbot/collaborators/<account>/permission --jq .permission`
   must print `write` or `admin`. If not, tell the user that `<account>` has no
   write access and that `/merge-as new` adds a different account, and stop.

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
5. Before a merge that the user asked for, do these checks on the head SHA. To
   turn on auto-merge is to merge, so do them before that too. Before a later
   push, run `GH_CONFIG_DIR=<folder> gh pr merge <pr> --disable-auto`. After the
   push, do them again before you turn it on.
   - `Check` and `NorbiAI review` are success, and no `blocker` finding or review
     conversation is open. If not, do not merge directly. Auto-merge can be on
     before that: GitHub requires both checks and waits for them. It does not
     wait for checks such as `Release notes`: they must pass first.
   - The changes touch no protected area of Step 4, or a person approved this
     head SHA. If not, do not merge.
   - The pull request has an approval from `<account>`. If not, do Step 4. A
     later push does not remove an approval. When Step 4 skips the approval,
     continue with the merge.
6. After the merge, read the author on `main`:
   `gh api repos/openbot-hub/openbot/commits/<merge-sha> --jq .author.login`.
   Then stop the use of the account as the next section says.

## Stop the use of the account

Do this after the merge, or when the user asks for it. Delete the account line in
`TASKS.md`. Keep `<folder>`: other branches use the same sign-in.

An older version of this skill made a folder for each branch. When
`~/.config/gh-merge-as-<branch>` exists, with `-` for each `/` in the branch name,
delete it too.

## Sign out

Do this only for `/merge-as logout`, or when the user asks to sign out:

1. Select the account: the one in the command, or the only saved one. When there
   is more than one, ask.
2. Delete its folder with `rm -r <folder>`. Never run `gh auth logout`. It also
   deletes the tokens in the system keychain, which other sessions use. Also
   delete the folder of the older version for `<branch>`, as the section above
   says.
3. Delete the account line in `TASKS.md` when it names this account.
4. Tell the user that other branches on this computer cannot use the account now,
   and that the token stays valid on GitHub. To end it there, the owner revokes
   "GitHub CLI" at https://github.com/settings/applications. This also ends the
   other `gh` sign-ins of that account.

## Report format

| Step | Result | Evidence |
| --- | --- | --- |
| Sign-in | new / saved | active account, default account |
| Author | changed / already correct | old SHA, new SHA |
| Approval | done / skipped / refused, with the reason | head SHA |

Then state:

- the commits of other people that did not change;
- the author on `main` after a squash merge. It is the account that opens the
  pull request. When a different account already opened it, `<account>` is only
  a co-author;
- that the account stays in use for this branch in this thread. In a new thread,
  the user runs `/merge-as` again. It needs no new sign-in.
