### Changed

- Long chats react faster when you type, when a message arrives and when you open the @ list.
- Long tables, code blocks and HTML blocks stay smooth while a reply arrives.
- OpenBot starts faster after an interrupted reply, finds messages faster, and starts faster with many
  agents. The first start after this update prepares a new search index, which can take some seconds
  with a very large chat history.
- Browser screenshots with photos are much smaller, so agents use less data for them.
- Local MCP servers start at the first tool call and not with each chat, so unused servers use no memory.
  This applies to OpenCode agents, to Workspace only Pi agents, and to Claude agents whose server has a
  working folder.
- Chats with ChatGPT agents write less data to the disk, and the usage report opens faster.
- Agent email writes only the thread that changed to the disk.
- Threads on a joined server use much less data. The server must also be on the new version.
- The home page and the changelog page of the OpenBot website load less data. Each month of the changelog
  has its own page. The live preview on the home page loads after the page, and only when it is near the
  screen.

### Fixed

- An email with damaged HTML no longer stops OpenBot for some seconds.
