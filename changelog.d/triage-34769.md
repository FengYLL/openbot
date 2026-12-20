### Fixed

- Keep chats with IFM models on an OpenCode custom endpoint working after the first message. Before,
  each later message failed with "Add a supported thinking field to each assistant message". OpenBot
  now sends the earlier thinking of the agent back to IFM, also when it is empty. Update the server
  too, when your agent runs on a joined server.
