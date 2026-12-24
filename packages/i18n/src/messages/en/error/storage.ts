import { defineMessages } from "../../../message";

export const messages = defineMessages("error.storage", {
  "error.storage.unsupported": "Storage is not supported by this server.",
  "error.storage.agentMissing": "The agent does not exist.",
  "error.storage.unreadableFile": "OpenBot cannot read {path}. The file is damaged.",
  "error.storage.studioToolsInUse": "App Studio is using its tools. Try again when it is done.",
});
