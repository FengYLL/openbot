import { attachmentReferences } from "@openbot/contracts/attachment-references";
import { RichMessageText, type RichMessageTextProps } from "@openbot/ui/features/conversation/RichMessageText";
import { createMemo, For, Show } from "solid-js";

type UserMessageTextProps = Pick<
  RichMessageTextProps,
  "body" | "agents" | "attachments" | "onSelectAgent" | "onOpenLink" | "onOpenAttachment"
>;

interface TextPart {
  text: string;
  marker: boolean;
}

export function UserMessageText(props: UserMessageTextProps) {
  const parts = createMemo(() => {
    const attached = new Set((props.attachments ?? []).map((attachment) => attachment.id));
    const result: TextPart[] = [];
    let cursor = 0;
    for (const reference of attachmentReferences(props.body)) {
      if (!attached.has(reference.attachmentId)) continue;
      if (reference.start > cursor) result.push({ text: props.body.slice(cursor, reference.start), marker: false });
      result.push({ text: reference.marker, marker: true });
      cursor = reference.end;
    }
    if (cursor < props.body.length) result.push({ text: props.body.slice(cursor), marker: false });
    return result;
  });

  return (
    <For each={parts()}>
      {(part) => (
        <Show when={part.marker} fallback={part.text}>
          <RichMessageText
            body={part.text}
            agents={props.agents}
            attachments={props.attachments}
            onSelectAgent={props.onSelectAgent}
            onOpenLink={props.onOpenLink}
            onOpenAttachment={props.onOpenAttachment}
          />
        </Show>
      )}
    </For>
  );
}
