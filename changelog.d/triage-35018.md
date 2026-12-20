### Fixed

- Stop an agent from starting old work again after you ask it to stop. A message that waited in the
  queue while a newer message, such as "stop", already reached the agent now tells the agent its send
  time and that a newer message came first. The agent then follows the newer message, or asks you,
  before it acts. This also applies to a message that waited in the queue for more than one hour.
  Update the server too, when your agent runs on a joined server.
