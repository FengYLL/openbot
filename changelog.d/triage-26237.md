### Fixed

- When a task gives its answer and then continues to work by itself, for example because of a Claude Code plugin, the answer in the main chat now says "Still working on this" until the task stops. Before, the answer looked final. The agent that started the task now also sees that the task still runs. On a joined server, the server must also be on the new version.
