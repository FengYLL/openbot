### Fixed

- An agent now finds a side thread when it searches its chats for a word that is also in the current
  chat. Before, the search stopped when the current chat had 5 matches, so the agent could tell you
  that the thread did not exist. Now the search gives the newest match of each chat first. Update the
  server too, when your agent runs on a joined server.
