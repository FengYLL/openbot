### Fixed

- Agents no longer tell you that an app which uses a saved key, such as PostHog, is signed out. Before,
  the agent saw "not signed in" for each app that connects with a key, also when the key worked, and
  asked you to connect the app again or to replace the key.
  Update the server too, when your agent runs on a joined server.
