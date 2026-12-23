### Fixed

- Agents no longer lose up to 1.5 seconds on browser steps when a page, or a frame in it, is sandboxed
  with no scripts, such as some ad frames. Waiting for such a page to become quiet no longer times out.
- An agent no longer sees "Blocked script execution" errors that OpenBot itself caused in a sandboxed
  frame with no scripts.
- On a joined server, these fixes need the new version on the server too.
