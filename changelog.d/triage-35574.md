### Fixed

- On Windows, OpenBot now stops itself 10 seconds after quit when its exit stalls, as it already does
  on macOS and Linux. Before, a stalled OpenBot could stay open in the background for days. The next
  OpenBot then could not save website sign-ins of the built-in browser, so they were lost at the next
  restart. An OpenBot that is already stalled stays until you end it in Task Manager or restart the
  computer.
