### Fixed

- OpenBot uses less memory when it runs for a long time. Before, each browser tab recording, each
  WhatsApp reconnection, and each ended agent turn could leave data in memory until OpenBot closed.
- An app server that runs as a local command now stops 5 minutes after its agent session leaves it.
  Before, some versions of OpenCode left one more process running each time they connected again. On a
  joined server, the server must also be on the new version.
- When you change an app server that an OpenCode agent uses, the old process now stops with the last
  session that uses it. Before, it could run until all sessions of the folder closed.
- The web client releases the memory of saved files. Before, it kept them until
  you closed the page.
- Private browser tabs, sign-in windows and human check windows release their memory when they close.
  Before, each one kept about 1 MB until OpenBot closed.
