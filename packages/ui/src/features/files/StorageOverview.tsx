import { agentProviderDescriptor, type ManagedProviderId } from "@openbot/contracts/agent-providers";
import { isStudioProject } from "@openbot/contracts/game-studio";
import { CLEARABLE_STORAGE_CATEGORIES, type ClearableStorageCategory } from "@openbot/contracts/ipc";
import { isOneOf } from "@openbot/contracts/runtime-values";
import type { AppFormat, AppTextKey, AppTranslate } from "@openbot/i18n";
import {
  Button,
  ChevronRight,
  ConfirmDialog,
  HardDrive,
  Progress,
  RefreshCw,
  Skeleton,
  TriangleAlert,
} from "@openbot/ui";
import { SettingsBackIcon } from "@openbot/ui/components/SettingsPanel";
import type { AgentProfile } from "@openbot/ui/data";
import { useText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import { AgentAvatar } from "../agents/AgentAvatar";
import { FileList } from "./FileList";
import {
  type AgentStorageRow,
  type ConversationStorageRow,
  chatCountLabel,
  fileCountLabel,
  STORAGE_CATEGORY_LABELS,
  type StorageBreakdown,
  type StoredFileAction,
  type StoredFileRow,
  sharePercent,
  sharePercentLabel,
  storageGroupTotals,
  storageTotal,
} from "./files-view";
import { StorageUsageBar } from "./StorageUsageBar";

export type StorageScanState = "scanning" | "ready" | "error";

export interface StorageOverviewProps {
  hostName: string;
  state: StorageScanState;
  scanProgress?: number;
  error?: string | null;
  scannedAt?: string | null;
  breakdown: readonly StorageBreakdown[];
  freeBytes?: number | null;
  hostedPlan?: boolean;
  agents: readonly AgentProfile[];
  agentUsage: readonly AgentStorageRow[];
  conversations: readonly ConversationStorageRow[];
  files: readonly StoredFileRow[];
  now?: Date;
  onRescan: () => void;
  opensApps: boolean;
  onOpenAgent: (agentId: string) => void;
  onOpenConversation: (conversationId: string) => void;
  canManage?: boolean;
  onClear: (category: ClearableStorageCategory) => void | Promise<void>;
  runtimeBytes?: number;
  runtimeProviders?: readonly ManagedProviderId[];
  onRemoveRuntimes?: () => void | Promise<void>;
  gameEngineBytes?: number;
  onRemoveGameEngine?: () => void | Promise<void>;
  onPreviewFile: (file: StoredFileRow) => void;
  onFileAction: (file: StoredFileRow, action: StoredFileAction) => void | Promise<void>;
  machine?: JSX.Element;
  retention?: JSX.Element;
}

const LARGEST_CHATS = 5;

export function StorageOverview(props: StorageOverviewProps) {
  const { t, format } = useText();
  const headingId = `storage-${createUniqueId()}`;
  const [showFiles, setShowFiles] = createSignal(false);
  const total = createMemo(() => storageTotal(props.breakdown));
  const groups = createMemo(() => storageGroupTotals(props.breakdown, t));
  const removable = createMemo((): CleanupEntry[] => [
    ...props.breakdown.flatMap((entry) =>
      entry.removable && entry.bytes > 0 && isOneOf(CLEARABLE_STORAGE_CATEGORIES, entry.category)
        ? [{ category: entry.category, bytes: entry.bytes }]
        : [],
    ),
    ...(props.onRemoveRuntimes && props.runtimeBytes
      ? [{ category: "runtimes" as const, bytes: props.runtimeBytes, providers: props.runtimeProviders ?? [] }]
      : []),
    ...(props.onRemoveGameEngine && props.gameEngineBytes
      ? [{ category: "gameEngine" as const, bytes: props.gameEngineBytes }]
      : []),
  ]);
  const removableBytes = () => removable().reduce((sum, entry) => sum + entry.bytes, 0);
  const agentRows = createMemo(() =>
    [...props.agentUsage]
      .sort((left, right) => right.bytes - left.bytes)
      .map((row): AgentRow => {
        const agent = props.agents.find((candidate) => candidate.id === row.agentId);
        return { ...row, agent, game: agent !== undefined && isStudioProject(agent) };
      }),
  );
  const clear = (category: CleanupCategory) => {
    if (category === "runtimes") return props.onRemoveRuntimes?.();
    if (category === "gameEngine") return props.onRemoveGameEngine?.();
    return props.onClear(category);
  };
  const largestChats = createMemo(() =>
    [...props.conversations].sort((left, right) => right.bytes - left.bytes).slice(0, LARGEST_CHATS),
  );
  const filesBytes = () => props.files.reduce((sum, file) => sum + file.size, 0);
  const agentName = (agentId: string) =>
    props.agents.find((agent) => agent.id === agentId)?.name ?? t("files.storage.removedAgent");
  const canOpen = (agentId: string) => {
    const agent = props.agents.find((candidate) => candidate.id === agentId);
    return props.opensApps || agent === undefined || !isStudioProject(agent);
  };

  return (
    <Show
      when={!showFiles()}
      fallback={
        <div class="storage-overview" data-view="files">
          <header class="storage-subview-header">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              class="storage-subview-back"
              aria-label={t("files.storage.back")}
              data-cuelume-tap="navigate"
              onClick={() => setShowFiles(false)}
            >
              <SettingsBackIcon />
            </Button>
            <h3>{t("files.storage.allFiles")}</h3>
          </header>
          <FileList
            label={t("files.storage.allFilesOn", { host: props.hostName })}
            files={props.files}
            agents={props.agents}
            showConversation
            groupByDay
            now={props.now}
            canDelete={props.canManage}
            onPreview={props.onPreviewFile}
            onAction={props.onFileAction}
          />
        </div>
      }
    >
      <div class="storage-overview" aria-busy={props.state === "scanning" ? "true" : undefined}>
        {props.machine}
        <section class="storage-summary" aria-labelledby={`${headingId}-summary`}>
          <div class="storage-summary-heading">
            <div>
              <h3 id={`${headingId}-summary`} class="storage-summary-label">
                {t("files.storage.openBotOn", { host: props.hostName })}
              </h3>
              <Show
                when={props.state !== "scanning" || total() > 0}
                fallback={<Skeleton class="storage-summary-total-skeleton" />}
              >
                <Show when={props.state !== "error" || total() > 0}>
                  <p class="storage-summary-total">{format.fileSize(total())}</p>
                </Show>
              </Show>
              <p class="storage-summary-caption">
                <StorageCaption
                  state={props.state}
                  scannedAt={props.scannedAt}
                  freeBytes={props.freeBytes}
                  hostedPlan={props.hostedPlan}
                  now={props.now}
                />
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={props.state === "scanning"}
              onClick={() => props.onRescan()}
            >
              <RefreshCw class="files-button-icon" aria-hidden="true" />
              {props.state === "scanning" ? t("files.storage.measuring") : t("files.storage.measureAgain")}
            </Button>
          </div>

          <Show when={props.state === "scanning"}>
            <Progress
              class="storage-scan-progress"
              value={props.scanProgress ?? 0}
              indeterminate={props.scanProgress === undefined}
              aria-label={t("files.storage.measuringStorage")}
            />
          </Show>

          <Show when={props.state === "error"}>
            <div class="storage-message" role="alert">
              <TriangleAlert class="storage-message-icon" aria-hidden="true" />
              <div>
                <p class="storage-message-title">{t("files.storage.measureFailedTitle")}</p>
                <p class="storage-message-description">{props.error}</p>
              </div>
            </div>
          </Show>

          <Show when={groups().length > 0}>
            <StorageUsageBar groups={groups()} label={t("files.storage.byType")} />
          </Show>
          <Show when={props.state === "ready" && total() === 0}>
            <div class="storage-message">
              <HardDrive class="storage-message-icon" aria-hidden="true" />
              <div>
                <p class="storage-message-title">{t("files.storage.emptyTitle")}</p>
                <p class="storage-message-description">{t("files.storage.emptyDescription")}</p>
              </div>
            </div>
          </Show>
        </section>

        {props.retention}

        <AgentRows
          title={t("files.storage.agents")}
          rows={agentRows().filter((row) => !row.game)}
          total={total()}
          onOpen={props.onOpenAgent}
        />
        <AgentRows
          title={t("files.games")}
          rows={agentRows().filter((row) => row.game)}
          total={total()}
          onOpen={props.opensApps ? props.onOpenAgent : undefined}
        />

        <Show when={largestChats().length > 0}>
          <section class="storage-section" aria-labelledby={`${headingId}-chats`}>
            <h3 id={`${headingId}-chats`} class="storage-section-heading">
              {t("files.storage.largestChats")}
            </h3>
            <ul class="storage-rows">
              <For each={largestChats()}>
                {(chat) => (
                  <li>
                    <StorageRow
                      label={t("files.storage.rowLabel", { name: chat.title, size: format.fileSize(chat.bytes) })}
                      onOpen={canOpen(chat.agentId) ? () => props.onOpenConversation(chat.id) : undefined}
                    >
                      <span class="storage-row-copy">
                        <span class="storage-row-title" title={chat.title}>
                          {chat.title}
                        </span>
                        <span class="storage-row-meta">
                          {agentName(chat.agentId)} · {fileCountLabel(chat.fileCount, t)} ·{" "}
                          {t("files.messageCount", { count: chat.messageCount })}
                        </span>
                      </span>
                      <span class="storage-row-size">{format.fileSize(chat.bytes)}</span>
                    </StorageRow>
                  </li>
                )}
              </For>
            </ul>
          </section>
        </Show>

        <Show when={props.files.length > 0}>
          <section class="storage-section" aria-labelledby={`${headingId}-files`}>
            <h3 id={`${headingId}-files`} class="storage-section-heading">
              {t("files.storage.files")}
            </h3>
            <ul class="storage-rows">
              <li>
                <Button
                  type="button"
                  variant="ghost"
                  class="storage-row"
                  data-cuelume-tap="navigate"
                  onClick={() => setShowFiles(true)}
                >
                  <span class="storage-row-copy">
                    <span class="storage-row-title">{t("files.storage.allFiles")}</span>
                    <span class="storage-row-meta">{t("files.storage.allFilesDescription")}</span>
                  </span>
                  <span class="storage-row-size">
                    {format.fileSize(filesBytes())}
                    <span class="storage-row-percent">{fileCountLabel(props.files.length, t)}</span>
                  </span>
                  <ChevronRight class="storage-row-chevron" aria-hidden="true" />
                </Button>
              </li>
            </ul>
          </section>
        </Show>

        <Show when={props.canManage && removable().length > 0}>
          <StorageCleanup
            entries={removable()}
            totalBytes={removableBytes()}
            disabled={props.state === "scanning"}
            onClear={clear}
          />
        </Show>
      </div>
    </Show>
  );
}

interface AgentRow extends AgentStorageRow {
  agent: AgentProfile | undefined;
  game: boolean;
}

function AgentRows(props: {
  title: string;
  rows: readonly AgentRow[];
  total: number;
  onOpen: ((agentId: string) => void) | undefined;
}) {
  const { t, format } = useText();
  const headingId = `storage-agents-${createUniqueId()}`;
  const largest = () => props.rows[0]?.bytes ?? 0;
  return (
    <Show when={props.rows.length > 0}>
      <section class="storage-section" aria-labelledby={headingId}>
        <h3 id={headingId} class="storage-section-heading">
          {props.title}
        </h3>
        <ul class="storage-rows">
          <For each={props.rows}>
            {(row) => (
              <li>
                <StorageRow
                  label={t("files.storage.rowLabel", {
                    name: row.agent?.name ?? t("files.storage.removedAgent"),
                    size: format.fileSize(row.bytes),
                  })}
                  onOpen={props.onOpen && (() => props.onOpen?.(row.agentId))}
                >
                  <AgentAvatar
                    agent={row.agent}
                    seed={row.agent ? undefined : row.agentId}
                    class="storage-row-avatar"
                  />
                  <span class="storage-row-copy">
                    <span class="storage-row-title">{row.agent?.name ?? t("files.storage.removedAgent")}</span>
                    <Show when={!row.game}>
                      <span class="storage-row-meta">
                        {fileCountLabel(row.fileCount, t)} · {chatCountLabel(row.conversationCount, t)}
                      </span>
                    </Show>
                  </span>
                  <span class="storage-row-share" aria-hidden="true">
                    <span
                      class="storage-row-share-fill"
                      style={{ width: `${largest() > 0 ? (row.bytes / largest()) * 100 : 0}%` }}
                    />
                  </span>
                  <span class="storage-row-size">
                    {format.fileSize(row.bytes)}
                    <span class="storage-row-percent">
                      {sharePercentLabel(sharePercent(row.bytes, props.total), format)}
                    </span>
                  </span>
                </StorageRow>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  );
}

function StorageRow(props: { label: string; onOpen: (() => void) | undefined; children: JSX.Element }) {
  return (
    <Show when={props.onOpen} fallback={<div class="storage-row">{props.children}</div>}>
      <Button
        type="button"
        variant="ghost"
        class="storage-row"
        aria-label={props.label}
        data-cuelume-tap="navigate"
        onClick={() => props.onOpen?.()}
      >
        {props.children}
      </Button>
    </Show>
  );
}

function StorageCaption(props: {
  state: StorageScanState;
  scannedAt?: string | null | undefined;
  freeBytes?: number | null | undefined;
  hostedPlan?: boolean | undefined;
  now?: Date | undefined;
}) {
  const { t, format } = useText();
  const parts = () => {
    const result: string[] = [];
    if (props.state === "scanning") result.push(t("files.storage.measuringFolder"));
    else if (props.scannedAt)
      result.push(
        t("files.storage.measured", { time: relativeTime(props.scannedAt, props.now ?? new Date(), t, format) }),
      );
    if (props.freeBytes != null) {
      const size = props.hostedPlan ? format.fileSize(props.freeBytes) : format.diskSize(props.freeBytes);
      result.push(t("files.storage.free", { size }));
    }
    return result.join(" · ");
  };
  return <>{parts()}</>;
}

function relativeTime(iso: string, now: Date, t: AppTranslate, format: AppFormat): string {
  const minutes = Math.round((now.getTime() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return t("files.storage.justNow");
  if (minutes < 60) return t("files.storage.minutesAgo", { minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t("files.storage.hoursAgo", { hours });
  return format.date(new Date(iso), { month: "short", day: "numeric" });
}

type CleanupCategory = ClearableStorageCategory | "runtimes" | "gameEngine";

interface CleanupEntry {
  category: CleanupCategory;
  bytes: number;
  providers?: readonly ManagedProviderId[];
}

const CLEANUP_LABELS = {
  caches: STORAGE_CATEGORY_LABELS.caches,
  logs: STORAGE_CATEGORY_LABELS.logs,
  runtimes: STORAGE_CATEGORY_LABELS.runtimes,
  gameEngine: "files.cleanup.gameEngine",
} as const satisfies Record<CleanupCategory, AppTextKey>;

const CLEANUP_DESCRIPTIONS = {
  caches: "files.cleanup.description.caches",
  logs: "files.cleanup.description.logs",
  runtimes: "files.cleanup.description.runtimes",
  gameEngine: "files.cleanup.description.gameEngine",
} as const satisfies Record<CleanupCategory, AppTextKey>;

const CLEANUP_CONFIRM_TITLES = {
  caches: "files.cleanup.confirm.caches",
  logs: "files.cleanup.confirm.logs",
  runtimes: "files.cleanup.confirm.runtimes",
  gameEngine: "files.cleanup.confirm.gameEngine",
} as const satisfies Record<CleanupCategory, AppTextKey>;

function cleanupDescription(entry: CleanupEntry, t: AppTranslate, format: AppFormat): string {
  const providers = entry.providers ?? [];
  if (providers.length === 0) return t(CLEANUP_DESCRIPTIONS[entry.category]);
  return t("files.cleanup.description.runtimeDownloads", {
    providers: format.list(providers.map((provider) => agentProviderDescriptor(provider).displayName)),
  });
}

function cleanupConfirmTitle(entry: CleanupEntry, t: AppTranslate): string {
  return (entry.providers ?? []).length > 0
    ? t("files.cleanup.confirm.runtimeDownloads")
    : t(CLEANUP_CONFIRM_TITLES[entry.category]);
}

function StorageCleanup(props: {
  entries: readonly CleanupEntry[];
  totalBytes: number;
  disabled: boolean;
  onClear: (category: CleanupCategory) => void | Promise<void>;
}) {
  const { t, format, errorMessage } = useText();
  const headingId = `storage-cleanup-${createUniqueId()}`;
  const [pending, setPending] = createSignal<CleanupEntry | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const pendingEntry = (): CleanupEntry => pending() ?? { category: "caches", bytes: 0 };
  const pendingTitle = () => cleanupConfirmTitle(pendingEntry(), t);
  const pendingDescription = () =>
    t("files.cleanup.confirmDescription", {
      size: format.fileSize(pendingEntry().bytes),
      description: cleanupDescription(pendingEntry(), t, format),
    });

  async function confirm(): Promise<void> {
    const entry = pending();
    if (!entry) return;
    setError(null);
    try {
      await props.onClear(entry.category);
      setPending(null);
    } catch (caught) {
      setError(errorMessage(caught, t("files.cleanup.failed")));
    }
  }

  return (
    <section class="storage-section" aria-labelledby={headingId}>
      <div class="storage-section-heading-row">
        <h3 id={headingId} class="storage-section-heading">
          {t("files.cleanup.title")}
        </h3>
        <span class="storage-section-aside">
          {t("files.cleanup.canBeCleared", { size: format.fileSize(props.totalBytes) })}
        </span>
      </div>
      <ul class="storage-rows storage-cleanup-rows">
        <For each={props.entries}>
          {(entry) => (
            <li class="storage-cleanup-row">
              <span class="storage-row-copy">
                <span class="storage-row-title">{t(CLEANUP_LABELS[entry.category])}</span>
                <span class="storage-row-meta">{cleanupDescription(entry, t, format)}</span>
              </span>
              <span class="storage-cleanup-actions">
                <span class="storage-row-size">{format.fileSize(entry.bytes)}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={props.disabled}
                  aria-label={t("files.cleanup.clearCategory", {
                    category: t(CLEANUP_LABELS[entry.category]),
                  })}
                  onClick={() => {
                    setError(null);
                    setPending(entry);
                  }}
                >
                  {t("files.cleanup.clear")}
                </Button>
              </span>
            </li>
          )}
        </For>
      </ul>
      <ConfirmDialog
        open={pending() !== null}
        onCancel={() => setPending(null)}
        onConfirm={confirm}
        title={pendingTitle()}
        description={pendingDescription()}
        confirmLabel={t("files.cleanup.clear")}
        pendingLabel={t("files.cleanup.clearing")}
        error={error() ?? undefined}
      />
    </section>
  );
}
