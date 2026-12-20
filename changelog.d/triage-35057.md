### Fixed

- An agent no longer tells you that one of its threads is done when the thread stopped with plan steps
  still open. Before, the main chat called such a thread "done", although its last answer named a
  blocker. Update the server too, when your agent runs on a joined server.
