### Fixed

- An agent now closes its open waits more reliably after a routine or a script continues them. Before,
  a finished wait could stay in the chat as "Woke, not closed" for hours. OpenBot now tells the agent to
  close the wait before it writes its answer. When the agent still forgets, OpenBot reminds it once with
  your next message in that chat. On a joined server, the server must also be on the new version.
