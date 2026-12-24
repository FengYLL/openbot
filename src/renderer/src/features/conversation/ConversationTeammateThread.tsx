import type { JSX } from "@solidjs/web";
import { createEffect, createMemo } from "solid-js";
import { ConversationSideThread } from "./ConversationSideThread";
import { useConversationViewScope } from "./conversation-scope";

export function ConversationTeammateThread(props: { agentId: string; taskId: string; resizer: JSX.Element }) {
  const { props: view } = useConversationViewScope();
  const threads = createMemo(() => view.teammateThreads?.threads(props.agentId));
  const holdThread = createMemo(() => view.teammateThreads?.hold);
  createEffect(holdThread, (hold) => hold?.(props.agentId, props.taskId));
  return (
    <ConversationSideThread
      threadId={props.taskId}
      teammate={{
        agent: view.agents.find((agent) => agent.id === props.agentId),
        threads: threads(),
        onOpenChat: () => view.onSelectAgent(props.agentId, props.taskId),
      }}
      resizer={props.resizer}
    />
  );
}
