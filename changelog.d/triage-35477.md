### Fixed

- An agent's browser tab no longer stays blocked after OpenBot restarts when its saved page does not
  answer. Before, each later navigate, reload, screenshot or script on that tab failed with "An earlier
  action on this tab did not finish" until the tab was closed. Now OpenBot stops opening the saved page
  again after a time limit, and the agent can use the tab. Update the server too, when your agents run
  on a joined server.
