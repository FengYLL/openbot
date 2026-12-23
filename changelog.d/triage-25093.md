### Fixed

- A ChatGPT agent keeps its recent work steps when OpenBot must start a new Codex session in the
  same chat: after a change of the agent's instructions, description, skills or apps, or when the
  chat became too long. Before, the new session got only a part of the chat and no work steps, so
  the agent asked again about work that it had already done.
