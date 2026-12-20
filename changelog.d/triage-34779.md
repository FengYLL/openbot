### Fixed

- Let a Pi agent with "Workspace only" access on macOS prepare its context compaction in the
  background again. Before, the sandbox blocked the folder of the background copy, so each try failed
  with "EPERM: operation not permitted" and a provider error, and the agent compacted in the chat
  instead.
