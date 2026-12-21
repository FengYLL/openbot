### Fixed

- When you sent a picture with a short text, for example a screenshot of a dashboard that you
  built, the agent could continue by itself and then show "The agent stopped before the request was
  done", because the finish check did not know about the picture. The check now knows which files
  you attached, so a shared picture is not taken as a task. A request such as "fix the error in this
  screenshot" still continues until it is done. Update the server too, when your agents run on a
  joined server.
