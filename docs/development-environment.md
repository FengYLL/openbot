# Development environment

Fixes for problems of the local dev stack and of local probes. Read this before you report a
product bug from a dev run. The commands are in [README.md — Commands](../README.md#commands), and
the smoke test rules are in the [smoke skill](../.agents/skills/smoke/SKILL.md).

## The dev app does not start

- **The stack stops after an edit in `src/main`.** `patches/electron-vite@6.0.0.patch` makes
  `electron-vite` wait for the old Electron process to close before it starts the new one. Without the
  patch, the new process does not get the single-instance lock, exits, and the full stack stops. Run
  `bun install` if the patch is not applied. The patch also adds the CommonJS shim without a parse of
  the main bundle. When you update `electron-vite`, keep both changes or confirm that upstream has them.
- **The log stops after "electron preload scripts built successfully".** `scripts/dev-services.ts`
  starts the Auth API, Signal, the app build, the profile seed and the voice runtime at the same time.
  Electron starts only when all of them are ready: the renderer dev server waits for the file
  `.openbot-build/dev-services-ready-<supervisor pid>`
  (`scripts/dev-services-ready-vite-plugin.ts`). Look in the log for the service that is not ready.
- **The CDP port accepts a connection but sends no reply, and Electron uses 0% CPU.** After an
  Electron upgrade, a macOS Keychain prompt for the new binary can block the main process. Run
  `ps -axo pid,etime,command | grep SecurityAgent`. If it started with the app, click "Always Allow".
  When nobody can click it, add `app.commandLine.appendSwitch("use-mock-keychain");` to the
  development branch of `src/main/index.ts` for the test only, and do not commit it. The saved account
  sessions then cannot be decrypted, so sign in again.
- **macOS says that it cannot find a keychain to store "OpenBot".** The app runs with a `HOME` that has
  no `Library/Keychains/login.keychain-db`. The dev app then uses the Chromium mock keychain, so the
  dialog does not show. A branch without this check still shows it: click "Cancel", not "Reset To
  Defaults", and merge `main` into the branch.
- **A Chromium switch has no effect.** `ELECTRON_CLI_ARGS` does not reach the dev app: the
  `electron-vite` CLI replaces it with the arguments after `--`, and `scripts/dev-services.ts`
  removes `ELECTRON_EXTRA_LAUNCH_ARGS`. Add a temporary switch in the main process code.
- **An Electron script never gets `ready`.** In an ESM main script, do not `await app.whenReady()`
  at the top level. Electron sends `ready` only after the entry module has loaded, so the await waits
  for itself. Use `app.whenReady().then(...)`.

## Profile and data

- **Server settings shows a 403 `remote_permission_denied` in a worktree.** `--shared` opens the
  shared `OpenBot Dev` profile, but the local D1 in `apps/auth-api/.wrangler/state/` belongs to each
  checkout, and a new worktree's D1 is empty. The profile's host then has no membership there. Use
  the default profile of the worktree.
- **localStorage values are lost after a restart.** First compare the renderer port: a new port is a
  new origin. Start with `OPENBOT_DEV_RENDERER_PORT=<old port>` to keep it. If the port is the same,
  read `Local Storage/leveldb/LOG` in the profile. `Corruption: checksum mismatch` shows a torn
  record: Chromium then drops the rest of that 32 KB block at each start, also the new writes. To
  continue with the profile, write one key of about 40 KB, wait for the flush, and remove the key.
  New records then go to the next block. Stop the app with `bun run dev:stop` so that it writes
  the pending values.
- **The disk is full.** Each worktree that ran `bun run dev` keeps the profiles
  `OpenBot Dev wt-<hash>` and `OpenBot Dev Test Client wt-<hash>` in the application data folder.
  `<hash>` is the SHA-256 of the worktree path (`developmentInstanceIdForWorktree` in
  `src/main/development-profile.ts`). T3 Code removes old worktrees, but not these profiles.
  `bun run worktree:clean` lists merged worktrees and the profiles of removed worktrees. Ask the
  owner before you add `--apply`, which deletes them.
  - `remove`: the commits are in a merged PR, or the worktree has no commits and its T3 thread is
    settled. No process, open thread, open PR or other worktree uses it.
  - `review`: it can hold something that is not in Git, such as a different `.env`, or a script, patch
    or repository in `.openbot-build`. Look at the reason, then accept it with `--also=<name>`.
  - `keep`: `--also` cannot accept it.
  - A profile is deleted only when its worktree path is known: from T3, Git, or the file
    `openbot-dev-worktree.txt` that `bun run dev` saves in the profile.
  - Test output in `.openbot-build` (pictures, video, sound, JSON, logs and databases) does not
    cause a `review`. Move results that you want to keep out of the worktree.
  - The command stops when it cannot read GitHub, Git, T3 or the open files. It reads them again
    before each deletion, so a stop in the middle leaves the other items.
- **The computer is slow and `kernel_task`, `fseventsd` or `mds` use much CPU.** Look at memory
  first: `sysctl vm.swapusage` and the compressor lines of `vm_stat`. A full swap makes
  `kernel_task` compress and swap all the time. Dev stacks that nobody uses keep 1 to 4 GB each:
  `bun run dev:status` lists them. Each dev service and Storybook has a guard process
  (`scripts/dev-automation/supervisor-guard.ts`) that stops its process group within about 7
  seconds after its supervisor dies, also after `SIGKILL`. A dev profile does not use the Chromium
  HTTP disk cache, because the renderer loads thousands of Vite modules and each cache write
  causes file events that `fseventsd` and Spotlight must process. Storybook stops after 30 minutes
  with no open page. A dev app stack stops after 1 hour without use; `OPENBOT_DEV_IDLE_MINUTES`
  changes the time (5 or more), and `0` keeps it running. Each of these is a use: an agent that
  works, a client that was used in the last 5 minutes, input in a focused window, a
  `dev:automation` command, an open debugging connection, or an edit of a file that the renderer
  loaded. Time in which the computer sleeps does not count. A stack with `--slack` or `--tunnel` stops by itself only
  when its worktree is removed; each stack does that within 1 minute. Its profile stays, so
  `bun run dev` continues where it stopped. To stop a stack sooner, use `bun run dev:stop`.
- **E2E scripts on Storybook are slow and use much CPU.** The Storybook dev server sends thousands of
  modules for each page load, about 14 CPU-seconds. For a script with many page loads, use
  `bun run storybook:static` and pass its URL as `--storybook=<url>`. It makes a static build in
  `.openbot-build/storybook-static` and serves it. The next start uses the same build when no source
  file changed. It stops after 30 minutes with no request, also when a page is open. It does not
  follow edits: start it again after an edit, or use `bun run storybook`
  while you edit.
- **A dev server stops with `JavaScript heap out of memory`.** Storybook, the API server and
  `electron-vite` each have a heap limit of 1536 MB (`scripts/dev-server-command.ts`). Set
  `OPENBOT_DEV_SERVER_HEAP_MB` to a larger number and start the server again. The limit does not
  apply to Electron or to the provider CLIs.
- **On Linux, builds and tests use much system CPU time.** Vite, Vitest, Storybook and `electron-vite`
  use Rolldown, whose memory allocator asks the kernel for huge pages. When the free memory is in small
  parts, the kernel tries to move memory for each request and usually fails. The scripts of this
  repository set `MIMALLOC_ALLOW_THP=0`, so the allocator does not ask. When you start a bundler
  directly, for example with `bunx vitest`, set it yourself. A new script that starts a bundler uses
  `bundlerEnvironment` (`scripts/dev-server-command.ts`). To see the problem, compare
  `grep compact_ /proc/vmstat` before and after a build: `compact_stall` and `compact_fail` increase
  quickly.

## Linux probes in Docker

The Linux E2E scripts (`scripts/linux-*-e2e.ts`) run only on Linux. On a Mac, run them in a Linux
container:

- Docker Desktop has no DRM device. GPU driver failures cannot occur there, and compositors that need
  a GPU, such as Hyprland or new KWin releases, do not start. Use Xvfb, `weston --backend=headless`
  (`--renderer=pixman` for screenshots), or headless sway. Test Hyprland on a Linux computer with a
  GPU.
- The Chromium SUID sandbox needs `--cap-add SYS_ADMIN --security-opt seccomp=unconfined
  --security-opt apparmor=unconfined`, or start Electron with `--no-sandbox`.
- On X11, a window made with `focusable: false` is override-redirect. It never takes keyboard input,
  and a later `setFocusable(true)` does not change that.
- Give each `docker run` a unique `--name`, so that an old stop timer does not stop the new container.
  Use `--tmpfs` for `/tmp` and the runtime folder: the shared Docker disk fills up. Do not prune
  images or build cache of other users.

## Native crash offsets on macOS

A crash report can show only `Electron Framework +<offset>`. To find the function, download
`electron-v<version>-darwin-arm64-symbols.zip` from the Electron release on GitHub. In
`breakpad_symbols/Electron Framework/<id>/Electron Framework.sym`, find the `FUNC` line whose range
contains the offset in hexadecimal. For frame 1 and higher, which are return addresses, look up the
offset minus 1. `partition_alloc::internal::OnNoMemoryInternal` there means that the process ran out
of memory, not a native bug.
