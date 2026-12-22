### Fixed

- A file that you attach reaches the agent complete, also when the computer makes a bad copy of it.
  Before, a PDF on a Linux server could arrive at twice its size with an empty first half, and the
  agent could not open it. OpenBot now compares each copy with the original file, and makes the copy
  again when they are different. For agents on a server, update the server too.
