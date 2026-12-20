### Fixed

- Keep the OpenBot AppImage on Linux when an update cannot install. Before, the update deleted the
  AppImage first. When the downloaded update was gone, for example after a cache cleanup, the move of
  the new AppImage failed and no OpenBot was left on the Desktop or in the app menu. Now OpenBot puts
  the new AppImage in place in one step, and when that fails, the old AppImage stays and opens again.
