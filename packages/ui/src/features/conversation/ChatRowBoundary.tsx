import type { JSX } from "@solidjs/web";
import { Errored } from "solid-js";
import type { ComposerAgent } from "../../data";
import { useText } from "../../text";
import { CardAgent } from "./CardAgent";

export function ChatRowBoundary(props: { agent?: ComposerAgent | undefined; children: JSX.Element }) {
  const { t } = useText();
  return (
    <Errored fallback={<p class="chat-row-unavailable">{t("chat.row.unavailable")}</p>}>
      <CardAgent agent={props.agent}>{props.children}</CardAgent>
    </Errored>
  );
}
