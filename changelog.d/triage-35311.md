### Fixed

- Agents get their GitHub tools again after GitHub's tool server stops partway through a connection. Before, every new
  agent session failed to load the GitHub tools with a timeout until you restarted OpenBot. Now OpenBot stops waiting
  after 20 seconds and tries again in the next session.
