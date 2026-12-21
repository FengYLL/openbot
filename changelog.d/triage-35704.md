### Fixed

- Gemini now starts again by itself after a short network failure. OpenBot tries again after 5, 10 and 20
  seconds, and says that Gemini cannot connect to its service. Before, Gemini stayed in error until the
  next message, and the text told you to sign in with Google again although your sign-in was still valid.
  An agent on a server gets this when the server is also on this version.
