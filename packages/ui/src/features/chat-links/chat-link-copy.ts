export type ChatLinkForm = "web" | "app";

export interface ChatLinkCopy {
  web: boolean;
  copy: (agentId: string, threadId: string | null, form: ChatLinkForm) => void;
}
