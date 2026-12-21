### Fixed

- Stop now ends a Claude task, side thread or channel turn that stays "working" after Claude closed
  its chat. Before, Stop and closing the task failed with "Unknown Claude thread", and the task's
  queued messages waited until OpenBot restarted. Update the server too, when your agents run on a
  joined server.
