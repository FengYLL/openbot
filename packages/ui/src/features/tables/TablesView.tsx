import type { SharedTable } from "@openbot/contracts/ipc";
import { Button } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createStore, For, onSettled, Show, untrack } from "solid-js";
import { TableRecords } from "./TableRecords";
import type { TablesCalls } from "./table-records";

const REFRESH_INTERVAL_MS = 15_000;

export function TablesView(props: {
  calls: TablesCalls;
  agents: readonly { id: string; name: string }[];
  initialTable?: string | undefined;
  onOpenUrl: (url: string) => void;
}) {
  const { t, format, errorMessage } = useText();
  const [state, setState] = createStore<{
    tables: readonly SharedTable[];
    loaded: boolean;
    error: string | null;
    selected: string | undefined;
    refresh: number;
  }>({ tables: [], loaded: false, error: null, selected: untrack(() => props.initialTable), refresh: 0 });
  const selectedName = createMemo(
    () => state.tables.find((table) => table.name === state.selected)?.name ?? state.tables[0]?.name,
  );
  const table = (name: string) => state.tables.find((item) => item.name === name);

  let nav: HTMLElement | undefined;
  createEffect(selectedName, () => {
    const request = requestAnimationFrame(() =>
      nav?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
    return () => cancelAnimationFrame(request);
  });

  async function loadTables(): Promise<void> {
    try {
      const tables = await props.calls.listTables();
      setState((draft) => {
        if (JSON.stringify(draft.tables) !== JSON.stringify(tables)) draft.tables = tables;
        draft.loaded = true;
        draft.error = null;
      });
    } catch (caught) {
      setState((draft) => {
        if (!draft.loaded) draft.error = errorMessage(caught, t("sharedTable.loadFailed"));
      });
    }
  }

  onSettled(() => {
    void loadTables();
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      void loadTables();
      setState((draft) => {
        draft.refresh += 1;
      });
    };
    const timer = setInterval(refresh, REFRESH_INTERVAL_MS);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  });

  const status = () => {
    if (!state.loaded) return t("sharedTable.loading");
    return state.tables.length === 0 ? t("sharedTable.empty") : null;
  };
  return (
    <div class="tables-page">
      <Show
        when={!state.error}
        fallback={
          <div class="tables-error" role="alert">
            <span>{state.error}</span>
            <Button variant="secondary" size="sm" onClick={() => void loadTables()}>
              {t("common.retry")}
            </Button>
          </div>
        }
      >
        <Show
          when={status() === null}
          fallback={
            <div class="crm-empty">
              <h1 class="sr-only">{t("sharedTable.title")}</h1>
              <p>{status()}</p>
            </div>
          }
        >
          <nav
            class="tables-nav"
            aria-label={t("sharedTable.title")}
            ref={(element) => {
              nav = element;
            }}
          >
            <h1>{t("sharedTable.title")}</h1>
            <For each={state.tables} keyed={(item) => item.name}>
              {(item) => (
                <Button
                  variant="ghost"
                  class="tables-nav-item"
                  aria-current={selectedName() === item().name ? "true" : undefined}
                  title={item().name}
                  onClick={() =>
                    setState((draft) => {
                      draft.selected = item().name;
                    })
                  }
                >
                  <span>{item().name}</span>
                  <Show when={item().rowCount !== null}>
                    <span class="crm-count">{format.number(item().rowCount ?? 0)}</span>
                  </Show>
                </Button>
              )}
            </For>
          </nav>
          <Show when={selectedName()} keyed>
            {(name) => (
              <Show when={table(name)}>
                {(item) => (
                  <TableRecords
                    table={item()}
                    calls={props.calls}
                    agents={props.agents}
                    refresh={state.refresh}
                    onOpenUrl={props.onOpenUrl}
                  />
                )}
              </Show>
            )}
          </Show>
        </Show>
      </Show>
    </div>
  );
}
