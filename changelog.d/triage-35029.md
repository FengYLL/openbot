### Fixed

- Show "Cursor had an error on its side, so the reply stopped. Send your message again, or choose
  another model." when Cursor answers with only a `NonRetriableError` text. Before, the raw English
  error became the agent's answer, a teammate that asked got it as the reply, and a backup model did
  not take the message. Update the server too, when your agent runs on a joined server.
