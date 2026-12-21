### Fixed

- The web client could start a second WebRTC connection when a server answered quickly. It now finishes the first connection and sends each network address once.
- Joining a server could fail if the server sent a network address before its WebRTC answer. Desktop and web clients now keep the address until the answer arrives.
- The web client could disconnect from a busy server that still answered other requests. It now keeps the connection when a recent reply confirms that the server is available.
