### Fixed

- Close a question card from a workflow step or a routine run when the run stops waiting for the
  answer. Before, the card stayed open in the agent's chat after the run had ended with no answer.
  An answer to it was marked as answered, but it went to the agent as a new chat message, and the
  workflow did not continue. Now the card shows "Questions expired". To use an answer, start the
  run again. Questions in a normal chat still stay open after 10 minutes, as before. Update the
  server too, when your agent runs on a joined server.
