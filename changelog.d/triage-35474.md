### Fixed

- An agent no longer stays on "working" after its turn stopped while a model change waited for that
  turn. Before, when the stopped turn left its message open, the model change and the queued messages
  waited without end, until you selected the agent's current model again. Update the server too, when
  your agents run on a joined server.
