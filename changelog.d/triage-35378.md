### Fixed

- When an OpenCode agent continues by itself after a background task, and its model takes more than
  15 seconds to start the reply after a step, the chat no longer shows "OpenCode did some steps but
  did not answer" before the answer. OpenBot now waits for the reply as it does for a message that
  you send, and the answer shows in the same turn. Update the server too, when your agent runs on a
  joined server.
