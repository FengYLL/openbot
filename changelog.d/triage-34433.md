### Fixed

- Keep replies fast for an agent on a custom endpoint, such as a local model server. Before, after
  each turn that used a tool, OpenBot sent a finish check to the same model with a different prompt.
  On a server that keeps only one prompt in its cache, the next message then had to process the whole
  chat again, which took more than a minute on a long chat. OpenBot now sends no finish check and no
  chat title request to the agent's own custom endpoint model. Such an agent no longer continues by
  itself when it stops before the work is done, and a new chat keeps the title from its first
  message. Update the server too, when your agent runs on a joined server.
