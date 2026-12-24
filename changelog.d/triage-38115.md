### Fixed

- When OpenBot closes Claude Code while a subagent or a background command still works, the agent now knows. This occurs when you turn off, edit, remove or sign out of an MCP server, when an agent loses access to one, and when Claude restarts. With your next message, the agent says what stopped and continues the work that you still need. Before, the work stopped and the agent did not know. After a restart of Claude, the subagent card no longer shows the stopped subagent as running. On a joined server, the server must also be on the new version.
