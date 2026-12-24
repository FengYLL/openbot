import type {
  InstanceTransferPreview,
  InstanceTransferResult,
  InstanceTransferSummary,
  OpenBotDesktopApi,
} from "@openbot/contracts/ipc";
import { toast } from "@openbot/ui";
import type {
  InstanceExportOptions,
  InstanceExportPhase,
  InstanceImportPhase,
  InstanceTransferScreen,
  TransferUploadState,
} from "@openbot/ui/features/transfer/InstanceTransferView";
import { currentText } from "@openbot/ui/text";
import { createEffect, createStore, flush, onCleanup } from "solid-js";
import { desktopAnalytics } from "../../analytics";

export type ServerTransferCalls = Omit<
  OpenBotDesktopApi["instanceTransfer"],
  "showExport" | "copy" | "onUploadProgress" | "onDownloadProgress"
> &
  Partial<Pick<OpenBotDesktopApi["instanceTransfer"], "showExport" | "onUploadProgress" | "onDownloadProgress">>;

interface ServerTransferState {
  screen: InstanceTransferScreen;
  summary: InstanceTransferSummary | null;
  restoredExportOptions: InstanceExportOptions | null;
  exportPhase: InstanceExportPhase;
  exportFileName: string | null;
  exportWarnings: string[];
  exportError: string | null;
  exportProgress: TransferUploadState | null;
  importPhase: InstanceImportPhase;
  importProgress: TransferUploadState | null;
  preview: InstanceTransferPreview | null;
  result: InstanceTransferResult | null;
  importError: string | null;
}

const INITIAL: ServerTransferState = {
  screen: "home",
  summary: null,
  restoredExportOptions: null,
  exportPhase: "options",
  exportFileName: null,
  exportWarnings: [],
  exportError: null,
  exportProgress: null,
  importPhase: "idle",
  importProgress: null,
  preview: null,
  result: null,
  importError: null,
};

const SETTLED_KEPT_MS = 25 * 60_000;

interface RunningImport {
  pending: Promise<InstanceTransferPreview | null>;
  settledAt: number | null;
}

type ExportOutcome = Pick<
  ServerTransferState,
  "exportPhase" | "exportFileName" | "exportWarnings" | "exportProgress" | "exportError"
>;

interface RunningExport {
  options: InstanceExportOptions;
  summary: InstanceTransferSummary | null;
  progress: TransferUploadState | null;
  pending: Promise<ExportOutcome>;
  outcome: ExportOutcome | null;
  settledAt: number | null;
}

const runningImports = new Map<string, RunningImport>();
const runningExports = new Map<string, RunningExport>();

function current<T extends { settledAt: number | null }>(running: Map<string, T>, serverId: string): T | undefined {
  const entry = running.get(serverId);
  if (entry?.settledAt != null && Date.now() - entry.settledAt > SETTLED_KEPT_MS) running.delete(serverId);
  return running.get(serverId);
}

function restoredExport(running: RunningExport | undefined): Partial<ServerTransferState> {
  if (!running) return {};
  return {
    screen: "export",
    summary: running.summary,
    restoredExportOptions: running.options,
    ...(running.outcome ?? { exportPhase: "exporting", exportProgress: running.progress }),
  };
}

export function createServerTransferStore(serverId: string, calls: ServerTransferCalls) {
  const runningImport = current(runningImports, serverId);
  const runningExport = current(runningExports, serverId);
  if (runningExport?.outcome) runningExports.delete(serverId);
  const [state, setState] = createStore<ServerTransferState>({
    ...INITIAL,
    ...restoredExport(runningExport),
    ...(runningImport ? { screen: "import", importPhase: "reading" } : {}),
  });
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    const running = runningExports.get(serverId);
    if (running) running.progress = state.exportProgress;
  });

  const stopProgress = calls.onUploadProgress?.(({ serverId: target, sent, total, copy }) => {
    if (copy || target !== serverId || state.importPhase !== "reading") return;
    setState((draft) => {
      draft.importProgress = { sent, total };
    });
  });
  if (stopProgress) onCleanup(stopProgress);

  const stopDownloadProgress = calls.onDownloadProgress?.(({ serverId: target, sent, total }) => {
    if (target !== serverId || state.exportPhase !== "exporting") return;
    setState((draft) => {
      draft.exportProgress = { sent, total };
    });
  });
  if (stopDownloadProgress) onCleanup(stopDownloadProgress);

  function loadSummary(): void {
    void calls
      .summary(serverId)
      .then((summary) =>
        setState((draft) => {
          draft.summary = summary;
        }),
      )
      .catch((error: unknown) =>
        setState((draft) => {
          draft.exportError = message(error, "settings.transfer.export.failed");
        }),
      );
  }

  createEffect(
    () => state.screen === "export" && state.exportPhase === "options",
    (load) => {
      if (load) loadSummary();
    },
  );

  function reloadSummary(): void {
    setState((draft) => {
      draft.exportError = null;
    });
    loadSummary();
  }

  function setScreen(screen: InstanceTransferScreen): void {
    setState((draft) => {
      draft.screen = screen;
      draft.restoredExportOptions = null;
      draft.exportError = null;
      draft.importError = null;
    });
  }

  function followExport(running: RunningExport): void {
    void running.pending.then((outcome) => {
      running.outcome ??= outcome;
      running.settledAt ??= Date.now();
      if (disposed) return;
      if (runningExports.get(serverId) === running) runningExports.delete(serverId);
      setState((draft) => {
        Object.assign(draft, outcome);
      });
    });
  }

  if (runningExport && !runningExport.outcome) followExport(runningExport);

  function exportFile(options: InstanceExportOptions): void {
    if (runningExports.get(serverId)?.outcome === null) return;
    setState((draft) => {
      draft.exportPhase = "exporting";
      draft.exportError = null;
      draft.exportProgress = null;
    });
    flush();
    const pending = calls
      .export(options, serverId)
      .then((result): ExportOutcome => {
        desktopAnalytics.track("server_transfer_action", {
          action: "export",
          result: result.saved ? "succeeded" : "cancelled",
        });
        return {
          exportPhase: result.saved ? "saved" : "options",
          exportFileName: result.fileName,
          exportWarnings: result.warnings,
          exportProgress: null,
          exportError: null,
        };
      })
      .catch((error: unknown): ExportOutcome => {
        desktopAnalytics.track("server_transfer_action", {
          action: "export",
          result: "failed",
          failure_code: "export_failed",
        });
        return {
          exportPhase: "options",
          exportFileName: null,
          exportWarnings: [],
          exportProgress: null,
          exportError: message(error, "settings.transfer.export.failed"),
        };
      });
    const running: RunningExport = {
      options,
      summary: state.summary,
      progress: null,
      pending,
      outcome: null,
      settledAt: null,
    };
    runningExports.set(serverId, running);
    followExport(running);
  }

  const show = calls.showExport;
  const showExport = show
    ? (): void => {
        void show().catch(report);
      }
    : undefined;

  function exportAgain(): void {
    setState((draft) => {
      draft.exportPhase = "options";
      draft.exportFileName = null;
      draft.exportWarnings = [];
    });
  }

  function followImport(running: RunningImport): void {
    const settle = (change: (draft: ServerTransferState) => void) => {
      running.settledAt ??= Date.now();
      if (disposed) return;
      if (runningImports.get(serverId) === running) runningImports.delete(serverId);
      setState(change);
    };
    void running.pending.then(
      (preview) =>
        settle((draft) => {
          if (preview) draft.preview = preview;
          draft.importPhase = draft.preview ? "review" : "idle";
          draft.importProgress = null;
        }),
      (error: unknown) =>
        settle((draft) => {
          draft.importPhase = draft.preview ? "review" : "idle";
          draft.importProgress = null;
          draft.importError = message(error, "settings.transfer.import.openFailed");
        }),
    );
  }

  if (runningImport) followImport(runningImport);

  function choose(): void {
    setState((draft) => {
      draft.importPhase = "reading";
      draft.importProgress = null;
      draft.importError = null;
    });
    const running: RunningImport = { pending: calls.choose(serverId), settledAt: null };
    runningImports.set(serverId, running);
    followImport(running);
  }

  function importFile(keys: string[], includeSettings: boolean, includeServerPreferences = false): void {
    const token = state.preview?.token;
    if (!token) return;
    setState((draft) => {
      draft.importPhase = "importing";
      draft.importError = null;
    });
    void calls
      .apply(
        { token, keys, includeSettings, ...(includeServerPreferences ? { includeServerPreferences } : {}) },
        serverId,
      )
      .then((result) => {
        desktopAnalytics.track("server_transfer_action", { action: "import", result: "succeeded" });
        setState((draft) => {
          draft.importPhase = "done";
          draft.preview = null;
          draft.result = result;
        });
      })
      .catch((error: unknown) => {
        desktopAnalytics.track("server_transfer_action", {
          action: "import",
          result: "failed",
          failure_code: "import_failed",
        });
        setState((draft) => {
          draft.importPhase = "idle";
          draft.preview = null;
          draft.importError = message(error, "settings.transfer.import.failed");
        });
      });
  }

  function cancelImport(): void {
    const token = state.preview?.token;
    if (token) void calls.discard(token, serverId).catch(report);
    setState((draft) => {
      draft.importPhase = "idle";
      draft.preview = null;
      draft.importError = null;
    });
  }

  function importDone(): void {
    setState((draft) => {
      draft.importPhase = "idle";
      draft.result = null;
      draft.screen = "home";
    });
  }

  return {
    state,
    setScreen,
    reloadSummary,
    exportFile,
    showExport,
    exportAgain,
    choose,
    importFile,
    cancelImport,
    importDone,
  };
}

function message(
  error: unknown,
  fallback:
    | "settings.transfer.export.failed"
    | "settings.transfer.import.openFailed"
    | "settings.transfer.import.failed",
): string {
  const { t, errorMessage } = currentText();
  return errorMessage(error, t(fallback));
}

function report(error: unknown): void {
  const { t, errorMessage } = currentText();
  toast.error(errorMessage(error, t("settings.transfer.import.failed")), {
    report: { operation: "settings", source: "system", cause_code: "unknown" },
  });
}
