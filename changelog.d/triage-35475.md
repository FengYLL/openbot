### Fixed

- Usage now counts all of the work of Claude helper agents (subagents) in the first turn after an
  agent's Claude session starts again, for example after OpenBot restarts. Before, Usage showed too
  few tokens and too low a cost for that turn, and later turns did not add the missing amount. Update
  the server too, when your agents run on a joined server.
