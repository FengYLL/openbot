### Fixed

- Stop the Computer Use helper and the other tool servers of a Cursor agent when its chat, routine
  run or task becomes idle. Before, all Cursor agents shared one Cursor process that never stopped
  while the agents worked, and each routine run, task or reopened chat left one more set of these
  helpers running, until the computer ran out of memory. Now each Cursor chat has a Cursor process
  of its own, and OpenBot keeps only the process of the chat that answered last. So the first reply
  in a Cursor chat after a pause, or after another Cursor chat answered, can start a few seconds
  later.
- Cursor agents that start at the same time now each run on their own model. Before, an agent could
  run a turn on the model of another Cursor agent that started a few moments later, with no error.
