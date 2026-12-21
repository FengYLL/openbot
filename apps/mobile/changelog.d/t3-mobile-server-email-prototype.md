### Added

- Email on the phone (experimental). Open it from Server settings > Experimental > Email, or from
  Email in the server drawer, which shows the unread count. It shows the mail of all email accounts
  of that server. Tap the title to choose a place (Inbox, Unread, Starred, Drafts, Sent, Archive), a
  folder or a tag. You can search, filter, read, star, tag, move and archive mail, and file mail from
  a sender into a folder. You can also edit folders and tags, and write, reply, attach files, use
  templates and signatures, get suggested replies, and dictate. Owners and admins can connect,
  rename and remove email accounts and edit their aliases. The server must have email (OpenBot with
  email on the server).
- Swipe left on a message for More and Archive. To mark a message as read or unread, tap More.
  A full left swipe archives the message. In Archive, a left swipe shows only More.
- The mail header now shows Undo when you archive or move mail, add a tag, or change a sender rule.
  For moves and archives, Undo needs the new message IDs from the mail server.
  You can also use Undo after you scroll down.
- Pull down at the top of a mailbox to refresh messages and unread counts.
  The envelope stays visible while mail updates. With haptics on, you feel small taps as you pull
  and a strong tap when you can release to refresh. A soft tap tells you when you pull back too far.

### Fixed

- Mark all as read is available in Inbox, Unread and individual folders when no search or filter
  is active. It can no longer mark unrelated messages as read from a tag or Starred.
- Checking a server with Email off keeps the other servers' mailboxes in memory.
- The last update shows the date and time after 24 hours.
- A new message uses the default account. Replies use the Reply-To address. Reply All keeps the
  addresses you put in Cc.
- The save button and the draft status tell you when the draft excludes attachments.
- If Save draft fails, the editor stays open. When you change the sender, the previous draft
  stays until the new account saves or sends the message.
- When an admin turns off Email, the app clears the mailbox and hides the Email entry.
- You can download email attachments larger than 10 MB. The server limit is 100 MB.
- Formatted mail opens faster and keeps its layout, links and embedded pictures.
  The app reuses recently opened messages in memory and no longer shows a plain text copy
  while the formatted message loads.
  The Inbox prepares the first message in advance. On iPhone, a preview can show the
  formatted message while the reader starts.
  Tap Show pictures to load external pictures for that message.
- Sent now shows the recipient's name or email address and picture. It used to show your own.
  Update the server to see recipients.
- On Android, screen readers no longer find an extra unnamed button when you open a menu.
- The mail title moves smoothly when a status and Undo appear or disappear. The update time stays
  clear at the top of the list. The header blurs the messages as you scroll.
- When you undo a send, the message opens with the keyboard hidden until you tap a field.
- The message preview opens faster when you use a signature card without a template.
- The Email unread count in the sidebar uses the same color as the Members count.
- Mail refreshes the unread count once per server update. It also does less work when you scroll
  through mail in an account with many folders.
- A right swipe on a closed mail row no longer blocks the Back gesture.
- When you remove a message, the next row moves up. The mailbox title used to move down.
- The envelope beside the send status stays in view. It used to bounce past the edge of the line.
