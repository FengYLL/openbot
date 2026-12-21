### Fixed

- Start a hosted server on its new machine at the first try after a large move. Before, the disk was
  still busy with the copied files, the start waited too long and stopped, and the server stayed
  offline for about 5 more minutes until it started again.
