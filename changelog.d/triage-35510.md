### Fixed

- A GitHub Copilot agent with Workspace only access no longer asks for approval each time it reads a
  file in its workspace, its extra folders or the shared folder. Before, each command that read one
  of these folders showed an "Access paths outside trusted directories" card. Reads of other folders
  still ask. Update the server too, when your agents run on a joined server.
