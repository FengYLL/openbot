### Fixed

- Let a Codex agent with "Workspace only" access on Linux run a long job after its turn ends and
  continue with the result. Before, OpenBot told the agent to detach the job, but the sandbox
  stopped a detached job when its command ended, so the result and the routine wake-up never came.
  OpenBot also no longer stops Codex while such a job runs. Update the server too, when your agent
  runs on a joined server.
