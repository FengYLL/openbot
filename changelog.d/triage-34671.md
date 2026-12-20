### Fixed

- Show a plain rate-limit message when an OpenCode model provider refuses a request because of its
  rate limit, with the wait time when the provider gives one, for example "It accepts requests again
  in about 5 min". Before, the chat showed the raw "Internal error: …" text when the provider's own
  text did not contain the words "rate limit". Update the server too, when your agent runs on a
  joined server.
