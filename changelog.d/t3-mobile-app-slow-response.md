### Fixed

- Large schedules could slow the server and delay other requests. The server now reads routines in batches. The desktop app no longer loads a full month of runs each time it connects.
- A joined server with many routines could send more data than one reply could hold. Updated clients can read the calendar in pages when the server also has this update.
