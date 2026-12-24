### Fixed

- A Gemini (Antigravity) agent no longer stays "working" after its reply while a command that it started still runs. In the agent's own chat, the turn now ends when the reply is complete, and your waiting messages start. The chat shows "Waiting for background work…" until the command ends, and then the agent continues by itself. Before, this did not work with current versions of the Antigravity CLI: the reply could stay hidden until you pressed Stop, and Stop also ended the command. The server must also be on the new version.
