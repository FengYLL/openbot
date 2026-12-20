### Fixed

- Start the message of a Codex agent when the Codex chat history is busy for a short time. Before,
  the message failed with the raw text "database is locked" when many Codex agents worked at the same
  time. Now OpenBot tries to open the chat again for up to 15 seconds. If the history is still busy,
  the chat shows a plain message that tells you to send your message again. Update the server too,
  when your agent runs on a joined server.
