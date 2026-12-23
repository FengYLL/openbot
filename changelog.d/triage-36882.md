### Fixed

- When ChatGPT refuses to compact a long chat, OpenBot now shows one notice that says so and what you
  can do. Before, a general text hid the reason. If the refusal also stops your message, OpenBot
  starts a new ChatGPT session with the recent chat history and sends the message again one time.
  Before, each message in that chat failed until you started a new chat. A server must also be on
  this version.
