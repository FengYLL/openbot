### Fixed

- Let an agent post to the General topic of a Telegram group with topics. Before, a post to topic 1
  failed with `telegram_400`.
- Show a Telegram group as removed when it became a supergroup while OpenBot was offline. Before, the
  old chat stayed "Connected" and each post to it failed with `telegram_400`. The agent now says why
  the post failed and that you must link the group again. On a joined server, the server must also be
  on the new version.
