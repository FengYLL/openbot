### Fixed

- Keep a Pi agent on a custom provider working when its chat almost fills the model's context window.
  OpenBot now always asks the model for an answer of at least 16 tokens, so Pi can compact the chat
  and continue the task. Before, Pi could ask for an answer of 1 token, an OpenAI or Azure endpoint
  refused it with a 400 error, and each later message in the chat failed the same way until a new
  chat. When compacting the chat does not make enough room, the agent now says so and tells you to
  send the message again or start a new chat. Update the server too, when your agent runs on a
  joined server.
