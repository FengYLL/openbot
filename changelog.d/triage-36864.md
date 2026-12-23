### Fixed

- Keep a message that a local script sends to an agent whose provider is signed out. The message waits
  in the agent's queue, your phone gets a notice, and the message starts after you sign in. Before, the
  script got only "internal error" and the message was lost.
- Tell a local script why a message was refused when the agent's provider does not start. Before, the
  script got only "internal error".
- Send the sign-in notice to your phone for waiting work also when no other provider is ready.
