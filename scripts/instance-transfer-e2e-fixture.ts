import { dirname, join } from "node:path";
import { GOOGLE_APPS_DEFAULT_LIMIT, NO_GOOGLE_APP_CALLS } from "@openbot/contracts/google-apps-usage";
import {
  type ContextCompactionSize,
  DEFAULT_AGENT_DEFAULTS,
  DEFAULT_MACHINE_ALERT_SETTINGS,
  DEFAULT_MEDIA_APPROVAL_CREDITS_SETTING,
  type HostTurnLimitsInput,
} from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { type InstanceTransferOptions, InstanceTransferService } from "../src/main/instance-transfer-service";
import { LocalSkillFailure } from "../src/main/local-skill-library";
import { SkillMarketplaceFailure } from "../src/main/skill-marketplace-service";

function unexpected(operation: string): Error {
  return new Error(`Unexpected boundary call: ${operation}`);
}

type TransferAgents = InstanceTransferOptions["agents"];
type TransferSettings = InstanceTransferOptions["settings"];
type TransferSkills = InstanceTransferOptions["skills"];
type AgentSummary = ReturnType<TransferAgents["listAgents"]>[number];
type Operation = keyof TransferAgents | keyof TransferSettings;

function forbidden(operation: Operation) {
  return (): never => {
    throw unexpected(operation);
  };
}

function failedOperation(operation: Operation) {
  return () => Effect.fail(unexpected(operation));
}

function offlineSkills(): TransferSkills {
  function libraryError(method: keyof ReturnType<TransferSkills["library"]>) {
    return () => {
      const cause = unexpected(`library.${method}`);
      return Effect.fail(new LocalSkillFailure({ cause }));
    };
  }
  const catalog = {
    create: libraryError("create"),
    revise: libraryError("revise"),
    withdraw: libraryError("withdraw"),
    list: libraryError("list"),
  };
  return {
    installLocal() {
      const cause = unexpected("installLocal");
      return Effect.fail(new SkillMarketplaceFailure({ cause }));
    },
    restoreCatalogSkill() {
      const cause = unexpected("restoreCatalogSkill");
      return Effect.fail(new SkillMarketplaceFailure({ cause }));
    },
    library: () => catalog,
  };
}

function transferSettings(overrides: Partial<TransferSettings>): TransferSettings {
  return {
    signedInProviders: () => [],
    providersOff: forbidden("providersOff"),
    customProviders: forbidden("customProviders"),
    saveCustomProvider: failedOperation("saveCustomProvider"),
    customAgents: failedOperation("customAgents"),
    mcpServers: forbidden("mcpServers"),
    saveMcpServer: failedOperation("saveMcpServer"),
    sidebar: forbidden("sidebar"),
    mutateSidebar: failedOperation("mutateSidebar"),
    routineFlowLinks: failedOperation("routineFlowLinks"),
    connectRoutineFlow: failedOperation("connectRoutineFlow"),
    ...overrides,
  };
}

export function emptyInstanceTransferService(
  uploadDirectory: string,
  exported: readonly AgentSummary[] = [],
  ownerMemberId?: () => string | null,
  settingsOverrides: Partial<TransferSettings> = {},
): InstanceTransferService {
  const forExported =
    <T>(operation: string, value: T) =>
    (agentId: string): T => {
      if (exported.some((agent) => agent.id === agentId)) return value;
      throw unexpected(operation);
    };
  const agents: TransferAgents = {
    listAgents: () => [...exported],
    agentLimit: () => 100,
    listRoutines: forExported("listRoutines", []),
    listRoutineModels: () => [],
    setRoutineModel: ({ model }) => model,
    listRoutineRuns: (_input) => [],
    importRoutineRuns: (_agentId, _routineId, _runs) => {
      throw unexpected("importRoutineRuns");
    },
    listChannelRoutineRuns: (_input) => [],
    importChannelRoutineRuns: (_channelId, _routineId, _runs) => {
      throw unexpected("importChannelRoutineRuns");
    },
    listMemories: forExported("listMemories", []),
    listArchivedMemories: forExported("listArchivedMemories", []),
    importArchivedMemories: () => {
      throw unexpected("importArchivedMemories");
    },
    getMemorySelection: forExported("getMemorySelection", { selections: [] }),
    restoreMemorySelection: (_agentId, _selections) => {
      throw unexpected("restoreMemorySelection");
    },
    resolveAvatar: forExported("resolveAvatar", null),
    listModels: forbidden("listModels"),
    setMarketplaceSource: forbidden("setMarketplaceSource"),
    createRoutine: forbidden("createRoutine"),
    createMemory: forbidden("createMemory"),
    memoryLimit: forbidden("memoryLimit"),
    initializeMemorySelection: forbidden("initializeMemorySelection"),
    createAgentProfile: failedOperation("createAgentProfile"),
    updateAgent: failedOperation("updateAgent"),
    setAvatar: failedOperation("setAvatar"),
    setAgentHidden: failedOperation("setAgentHidden"),
    deleteAgent: failedOperation("deleteAgent"),
    readTransferHistory: (_agentId) => {
      throw unexpected("readTransferHistory");
    },
    resolveTransferFile: (_attachmentId) => Effect.die(unexpected("resolveTransferFile")),
    importTransferHistory: (_input, _readerId) => Effect.die(unexpected("importTransferHistory")),
    channels: {
      store: {
        threadIds: () => [],
        listedIds: () => [],
        get: (_channelId) => {
          throw unexpected("channels.get");
        },
        messages: (_channelId) => {
          throw unexpected("channels.messages");
        },
        update: (_channel, _changes) => {
          throw unexpected("channels.update");
        },
        context: (_channelId, _agentId) => {
          throw unexpected("channels.context");
        },
      },
      mailbox: {
        stageGeneratedCopy: (_input) => Effect.die(unexpected("mailbox.stageGeneratedCopy")),
        persistGeneratedAttachmentsWith: (_ids, _eventType, _write) => {
          throw unexpected("mailbox.persistGeneratedAttachmentsWith");
        },
        discardStagedGeneratedAttachments: (_ids) =>
          Effect.die(unexpected("mailbox.discardStagedGeneratedAttachments")),
      },
      images: {
        resolve: (_channel) => {
          throw unexpected("channels.images.resolve");
        },
      },
      command: (_command, _actor) => Effect.fail(unexpected("channels.command")),
      setImage: (_channelId, _image) => Effect.fail(unexpected("channels.setImage")),
    },
    listChannelMemories: (_channelId) => {
      throw unexpected("listChannelMemories");
    },
    listChannelRoutines: (_channelId) => {
      throw unexpected("listChannelRoutines");
    },
    createChannelMemory: (_input) => {
      throw unexpected("createChannelMemory");
    },
    createChannelRoutine: (_input) => {
      throw unexpected("createChannelRoutine");
    },
    deleteChannel: (_channelId) => Effect.fail(unexpected("deleteChannel")),
  };
  const preference = <T>(name: string, value: T) => ({
    get: () => value,
    set: (_value: T) => Effect.fail(unexpected(`serverPreferences.${name}.set`)),
  });
  const serverPreferences: InstanceTransferOptions["serverPreferences"] = {
    timezone: preference<string | null>("timezone", "Europe/Warsaw"),
    personality: preference("personality", { responseStyle: "natural" as const }),
    sharedInstructions: preference("sharedInstructions", { enabled: false, aboutUser: "", rules: "" }),
    busyMessageMode: preference("busyMessageMode", { mode: "queue" as const }),
    agentDefaults: preference("agentDefaults", DEFAULT_AGENT_DEFAULTS),
    memoryLimit: preference("memoryLimit", { limit: 128 as const }),
    skillLimit: preference("skillLimit", { limit: 128 as const }),
    memoryReview: preference("memoryReview", { interval: 0 as const }),
    skillLearning: preference("skillLearning", { mode: "automatic" as const }),
    promptCacheTtl: preference("promptCacheTtl", "5m" as const),
    ownerNotificationLevel: preference<"all" | "needs-me" | "nothing" | null>("ownerNotificationLevel", "needs-me"),
    browsingMemory: preference("browsingMemory", { enabled: true }),
    claudeUserSetup: preference("claudeUserSetup", false),
    cacheExpiryCompaction: preference("cacheExpiryCompaction", true),
    backgroundCompaction: preference("backgroundCompaction", false),
    appStudio: preference("appStudio", true),
    promptSuggestions: preference("promptSuggestions", true),
    mediaApprovalCredits: preference("mediaApprovalCredits", DEFAULT_MEDIA_APPROVAL_CREDITS_SETTING),
    claudeCompactWindow: preference<number | null>("claudeCompactWindow", null),
    contextCompactionSizes: preference<ContextCompactionSize[]>("contextCompactionSizes", []),
    machineAlerts: preference("machineAlerts", DEFAULT_MACHINE_ALERT_SETTINGS),
    modelVisibility: preference<{ provider: string; hidden: string[] }[]>("modelVisibility", []),
    turnLimits: preference<HostTurnLimitsInput>("turnLimits", { turnLimit: null, agentTaskLimit: null }),
    googleAppsUsage: preference("googleAppsUsage", {
      month: "2026-12",
      calls: NO_GOOGLE_APP_CALLS,
      paidCredits: 0,
      limitCredits: GOOGLE_APPS_DEFAULT_LIMIT,
    }),
  };
  const options: InstanceTransferOptions = {
    uploadDirectory,
    ...(ownerMemberId ? { ownerMemberId } : {}),
    serverPreferences,
    channelActor: () => ({ id: "local", name: "You" }),
    sharedRoot: join(dirname(uploadDirectory), "shared"),
    userDataPath: dirname(uploadDirectory),
    appVersion: "e2e",
    agents,
    skills: offlineSkills(),
    settings: transferSettings(settingsOverrides),
    timezone: () => "UTC",
  };
  return new InstanceTransferService(options);
}
