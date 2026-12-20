### Fixed

- Stop suggesting Whisper for languages that it transcribes badly, such as Georgian, Lao, Armenian or
  Bengali. Before, Settings → Voice gave the local Whisper large-v3 turbo and the Groq Whisper models
  a good grade for every Whisper language, so a Georgian speaker chose Whisper and each recording
  failed with "OpenBot could not understand this recording". Now these languages show grade C for
  Whisper, and the model list says when no model knows a language well yet. You can still choose
  Whisper.
