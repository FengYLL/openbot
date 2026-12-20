### Fixed

- Give the agents the new tool descriptions of an MCP server after a test in Marketplace > Apps, or after
  the agent tests the server, when only the descriptions or the input fields of the tools changed.
  Before, a test that found the same tool names did not restart the server for the agents, and Codex
  agents kept their old copy of the tool list, so they kept the old descriptions. Update the server
  too, when your agent runs on a joined server.
