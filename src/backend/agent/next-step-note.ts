import type { AgentProviderRef } from "@openbot/contracts/agent-providers";
import { isAcpNoteItemId } from "@openbot/contracts/conversation-narration";
import { type ConversationMessage, latestTurnAnswer } from "@openbot/contracts/ipc";
import { answerFilePaths } from "./answer-file-paths";
import { onlyAnnouncesNextStep, onlyClosesSteps } from "./plan-continuation";

export function isAnnouncement(answer: ConversationMessage, provider: AgentProviderRef | undefined): boolean {
  return (
    isAcpNoteItemId(answer.id, provider) &&
    !answer.attachments?.length &&
    !answer.imageGeneration &&
    !answer.videoGeneration &&
    onlyAnnouncesNextStep(answer.text) &&
    answerFilePaths(answer.text).length === 0
  );
}

export function moveAnnouncementsToSteps(
  messages: readonly ConversationMessage[],
  turnIds: readonly string[],
  provider: AgentProviderRef | undefined,
): void {
  for (const turnId of turnIds) {
    const answer = latestTurnAnswer(messages, turnId);
    if (answer && isAnnouncement(answer, provider)) answer.itemType = "commentary";
  }
}

export function closesStepsAfterAnswer(
  messages: readonly ConversationMessage[],
  noteId: string | null,
  earlierTurnIds: readonly string[],
  provider: AgentProviderRef | undefined,
  onlyUpdatedStepList: boolean,
): boolean {
  const note = messages.find((message) => message.id === noteId);
  if (!note || answerFilePaths(note.text).length > 0) return false;
  if (!isAnnouncement(note, provider) && !onlyClosesSteps(note.text, onlyUpdatedStepList)) return false;
  return earlierTurnIds.some((turnId) => {
    const answer = latestTurnAnswer(messages, turnId);
    return answer !== undefined && !isAnnouncement(answer, provider);
  });
}

export function turnAnswerOrAnnouncement(
  messages: readonly ConversationMessage[],
  turnId: string,
  provider: AgentProviderRef | undefined,
): ConversationMessage | undefined {
  const answer = latestTurnAnswer(messages, turnId);
  if (answer) return answer;
  const note = messages.findLast(
    (message) => message.turnId === turnId && message.itemType === "commentary" && message.text.trim() !== "",
  );
  return note && isAnnouncement(note, provider) ? note : undefined;
}
