import { defineMessages } from "../../../message";

export const messages = defineMessages("error.computerUse", {
  "error.computerUse.noAppToDrag": "This build of OpenBot has no application to drag.",
  "error.computerUse.helpWindowChanged": "The permission help window changed before the drag started.",
  "error.computerUse.noAppToShow": "This build of OpenBot has no application to show.",
  "error.computerUse.noDriver": "This computer has no Computer Use driver.",
  "error.computerUse.socketPathTooLong":
    "The Computer Use socket path is {length} characters, and this system allows {limit}.",
  "error.computerUse.socketDirectoryNotDirectory": "The Computer Use socket directory {path} is not a directory.",
  "error.computerUse.socketDirectoryOtherOwner": "The Computer Use socket directory {path} belongs to another user.",
  "error.computerUse.socketDirectoryShared": "The Computer Use socket directory {path} is open to other users.",
  "error.computerUse.socketNotReady": "It did not accept a connection in {seconds} seconds. {reason}",
  "error.computerUse.stoppedByUser":
    "The user stopped Computer Use for this agent. Do not use Computer Use again in this turn.",
  "error.computerUse.typingUnconfirmed":
    "type_text sent the keys, but the field showed no change, so it is not known if the text arrived.",
  "error.computerUse.typingUnconfirmedNext":
    "Read the screen before you type again. The text can already be there: type only what is missing.",
});
