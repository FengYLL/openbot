### Fixed

- On Windows, a routine tries again after 5, 15 and 30 minutes when Windows or a security program stops the agent's program from starting. Before, the run failed at once with "spawn UNKNOWN". This is for custom agents and for providers that run on Pi, such as DeepSeek and OpenRouter.
- When a chat message or a teammate's request fails for this reason, OpenBot says what can be the cause and what to do. On a joined server, the server must also be on the new version.
