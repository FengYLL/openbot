### Fixed

- On Windows, start Hermes Agent from a custom Hermes folder that you saved in `HERMES_HOME` in the
  Windows settings while OpenBot was open. Before, the Providers page showed "Hermes Agent could not
  start" until a restart, although `hermes --version` worked in a new terminal.
