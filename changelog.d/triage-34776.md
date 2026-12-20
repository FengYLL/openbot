### Fixed

- The remote desktop of a server (server mode or a hosted server) shows its screen again. Before, the
  server showed a desktop notification when a remote session started. On a server without a working
  notification service, this stopped the server for up to 110 seconds, and the viewer stayed on
  "Connecting" until the session ended. The server must also be on this version.
