### Fixed

- The app could start a second connection when a server answered quickly. It now finishes the first connection and sends each network address once.
- Joining a server could fail if the server sent a network address before its WebRTC answer. The app now keeps the address until the answer arrives.
- When you returned to the app, a slow connection check could disconnect a server that still answered other requests. The app now keeps that connection.
- Home no longer reloads all running task lists each time the screen updates.
- A late task list could show a deleted task again or reopen a closed task. The app now keeps the latest changes.
