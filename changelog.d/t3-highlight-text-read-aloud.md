### Added

- Select the voice model for **Read selected text aloud** in Settings > **Read aloud**: Supertonic 3 on this computer, or an ElevenLabs or xAI model with your own API key. Supertonic 3 stays the default. A cloud model gets the text that OpenBot reads, without the passwords and API keys that OpenBot recognizes.
- **Keep the model loaded** in Settings > **Read aloud** makes **Read selected text aloud** start faster with Supertonic 3. It uses more memory and is off by default.

### Changed

- The pop-up of **Read selected text aloud** is smaller, changes its size smoothly, and shows moving dots while the voice model starts.
- When you use **Read selected text aloud** often, Supertonic 3 stays loaded for 10 minutes. Before, it unloaded after 60 seconds, or immediately when you stopped it while it prepared audio.
- **Read selected text aloud** now has its own page in Settings, **Read aloud**, with its switch, shortcut, voice and speed. Before, it was on the Keyboard page.

### Fixed

- When another app uses the shortcut for **Read selected text aloud**, the notice about it stays open after OpenBot starts. Before, it closed immediately.
- The messages about the Accessibility permission for **Read selected text aloud** and Computer Use also give its new name on macOS 27, **System & App Protection Override**.
