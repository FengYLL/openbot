import type {
  GameEngineStatus,
  SaveGameAppResult,
  StudioHistoryInput,
  StudioHistoryResult,
  StudioShareInput,
  StudioShareResult,
} from "@openbot/contracts/game-studio";
import type {
  AgentApproval,
  AgentEvent,
  AgentFastModeSettings,
  ConversationPage,
  TeamRealtimeEvent,
  UpdateAgentInput,
} from "@openbot/contracts/ipc";
import type { AgentProfile } from "@openbot/ui/data";
import type { UsageLimitAskCardProps } from "@openbot/ui/features/conversation/BackupModels";
import type { MediaApprovalControls } from "@openbot/ui/features/conversation/MediaApprovalCard";
import type { PromptSuggestion } from "../conversation/prompt-suggestions";

export type StudioProject = Pick<AgentProfile, "id" | "name" | "provider" | "model" | "reasoningEffort" | "updatedAt">;
export type StudioModelChoice = Required<Pick<UpdateAgentInput, "provider" | "model">> &
  Pick<UpdateAgentInput, "reasoningEffort">;
type StudioPrompt = Extract<AgentEvent, { type: "prompt" }>;

export interface StudioEnginePort {
  read(): Promise<GameEngineStatus>;
  subscribe(listener: (status: GameEngineStatus) => void): () => void;
}

export interface StudioLimit {
  resetsAt: number | null;
  ask?: UsageLimitAskCardProps | undefined;
}

export function studioLimit(
  limits: Record<string, number | null>,
  id: string,
  ask: () => UsageLimitAskCardProps | undefined,
): StudioLimit | undefined {
  return id in limits ? { resetsAt: limits[id] ?? null, ask: ask() } : undefined;
}

export interface GameWindowPort {
  isOpen(id: string): boolean;
  open(id: string): Promise<void>;
  close(id: string): Promise<void>;
  reload(id: string): void;
  playing(id: string): string | undefined;
}

export interface StudioSpeedPort {
  read(id: string): Promise<AgentFastModeSettings>;
  change(id: string, fastMode: boolean, ultrafast: boolean): Promise<AgentFastModeSettings>;
}

export interface StudioProjectPort {
  gameWindow?: GameWindowPort;
  engine?: StudioEnginePort | undefined;
  saveApp?: ((id: string) => Promise<SaveGameAppResult>) | undefined;
  build?: ((id: string) => Promise<void>) | undefined;
  limit(id: string): StudioLimit | undefined;
  share(input: StudioShareInput): Promise<StudioShareResult>;
  history(input: StudioHistoryInput): Promise<StudioHistoryResult>;
  read(id: string, before?: string): Promise<ConversationPage>;
  markRead(id: string, through: string): Promise<void>;
  send(id: string, text: string, fileIds: string[], operation: string): Promise<unknown>;
  stop(id: string, turnId: string): Promise<void>;
  changeModel(id: string, choice: StudioModelChoice): Promise<void>;
  speed?: StudioSpeedPort | undefined;
  rename(id: string, name: string): Promise<void>;
  remove(id: string): Promise<void>;
  subscribe(listener: (event: AgentEvent | TeamRealtimeEvent) => void, refresh: () => void): () => void;
  approval(id: string, threadId: string | null): AgentApproval | undefined;
  prompt(id: string, threadId: string | null): StudioPrompt | undefined;
  approve(request: AgentApproval, decision: "accept" | "decline"): Promise<boolean>;
  answer(prompt: StudioPrompt, answers: Record<string, string[]>): Promise<boolean>;
  suggestion(id: string): PromptSuggestion | undefined;
  media?: MediaApprovalControls | undefined;
}
