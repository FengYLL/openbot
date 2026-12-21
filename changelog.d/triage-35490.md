### Fixed

- A workflow that starts from a Slack mention now gives the files of that message, such as a voice
  clip, to each agent step that the Slack trigger connects to directly, so the agent can open or
  transcribe them. Before, the agent got only the file names, or no files at all. Update the server too, when your workflows run on a joined server.
- A Slack file that arrives with no download link, such as some voice clips, now reaches the agent.
  Before, OpenBot dropped it with no warning. When OpenBot cannot get a file, the agent now gets its
  name and the reason.
