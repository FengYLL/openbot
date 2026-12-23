### Changed

- A chat with many code blocks uses much less memory. Only the code blocks near the screen have syntax
  colors; the others get them before you scroll to them.
- OpenBot now pauses the page in the browser panel after 2 minutes when the OpenBot window is hidden or
  minimized. The page continues when you show the window. A page that uploads a file is not paused.
- A browser tab that an agent used is now paused 15 seconds after the agent finishes, not 2 minutes.
- Live text during dictation on your computer uses less processor time on slow computers. The live text
  can update less often there. The final text does not change.

### Fixed

- Lines in code blocks now have the correct height when you use a small or a large chat text size.
