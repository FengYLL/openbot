### Fixed

- Measure an agent's HTML preview at the width that the agent asked for, also when the display is
  narrower or not available. Before, on Linux the preview window was first made as narrow as the
  display, sometimes 1 pixel. Then the agent got a much too large page height and a picture with a
  large empty area. Update the server too, when your agent runs on a joined server.
