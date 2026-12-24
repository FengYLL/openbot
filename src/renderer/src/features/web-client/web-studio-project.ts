import { browserGamePage } from "@openbot/contracts/game-studio";
import type { MediaApprovalControls } from "@openbot/ui/features/conversation/MediaApprovalCard";
import type { PromptSuggestion } from "../conversation/prompt-suggestions";
import type { StudioProjectPort, StudioSpeedPort } from "../game-studio/studio-project-port";
import { withoutPreviewUrls } from "./web-agent-threads";
import type { WebWorkspace } from "./web-client-context";

export function webStudioProjectPort(
  workspace: WebWorkspace,
  media: MediaApprovalControls,
  suggestion: (id: string) => PromptSuggestion | undefined,
  limit: StudioProjectPort["limit"],
  speed: () => StudioSpeedPort | undefined,
): StudioProjectPort {
  const { runtime } = workspace;
  return {
    async history(input) {
      const result = await runtime.studioHistory(input);
      return result.kind === "web" ? { kind: "web", html: browserGamePage(result.html) } : result;
    },
    share: (input) => runtime.studioShare(input),
    read: async (id, before) => withoutPreviewUrls(await runtime.conversation(id, before, true)),
    markRead: (id, through) => workspace.markAgentRead(id, through),
    send: (id, text, fileIds, operation) => runtime.send(id, text, fileIds, null, operation),
    stop: (id, turnId) => runtime.stop(id, turnId),
    changeModel: (agentId, choice) => runtime.updateAgent({ agentId, ...choice }),
    get speed() {
      return speed();
    },
    rename: (agentId, name) => runtime.updateAgent({ agentId, name }),
    remove: (id) => workspace.deleteAgent(id),
    subscribe: (listener, refresh) => {
      const stop = workspace.onHostEvent((event) =>
        listener(event.type === "conversation-page" ? { ...event, page: withoutPreviewUrls(event.page) } : event),
      );
      const stopResync = workspace.onHostResync(refresh);
      return () => {
        stop();
        stopResync();
      };
    },
    approval: (id, threadId) =>
      workspace.state.approvals.find((item) => item.agentId === id && item.threadId === threadId),
    prompt: (id, threadId) => workspace.state.prompts.find((item) => item.agentId === id && item.threadId === threadId),
    async approve(request, decision) {
      await workspace.approve({ requestId: request.requestId, decision });
      return true;
    },
    async answer(prompt, answers) {
      await workspace.answer({ requestId: prompt.requestId, answers });
      return true;
    },
    suggestion,
    limit,
    media,
  };
}
