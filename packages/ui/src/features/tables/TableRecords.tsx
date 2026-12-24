import type { SharedTable, SharedTableCell, SharedTablePage } from "@openbot/contracts/ipc";
import {
  ArrowDown,
  ArrowUp,
  Button,
  CalendarClock,
  Download,
  FileText,
  Hash,
  IconButton,
  Link,
  toast,
  X,
} from "@openbot/ui";
import { FileSearch } from "@openbot/ui/features/files/FileList";
import { useText } from "@openbot/ui/text";
import {
  createEffect,
  createMemo,
  createSignal,
  createStore,
  For,
  onCleanup,
  onSettled,
  Show,
  untrack,
} from "solid-js";
import { SideBody } from "../crm/CrmParts";
import {
  ColumnsMenu,
  moveColumn,
  orderColumns,
  placeColumn,
  Sheet,
  type SheetColumn,
  useCsvExport,
  visibleColumns,
} from "../crm/CrmSheet";
import type { SheetState } from "../crm/crm-model";
import {
  type ColumnKind,
  columnId,
  columnKind,
  columnLabel,
  followRecord,
  isFiltered,
  keepSameRecords,
  type TableRecord,
  type TablesCalls,
  tableOwnerLine,
  tableQuery,
} from "./table-records";

const SEARCH_DELAY_MS = 200;
const LOAD_AHEAD_PX = 600;
const COLUMN_WIDTH: Record<ColumnKind, number> = { number: 120, date: 150, link: 220, long: 280, text: 190 };
const COLUMN_ICON = { number: Hash, date: CalendarClock, link: Link, long: FileText, text: FileText };

function isKind(value: string | undefined): value is ColumnKind {
  return value !== undefined && value in COLUMN_WIDTH;
}

function CellValue(props: { cell: SharedTableCell | undefined; onOpenUrl?: ((url: string) => void) | undefined }) {
  const { t, format } = useText();
  const url = () => {
    const cell = props.cell;
    return props.onOpenUrl && typeof cell === "string" && /^https?:\/\/\S+$/u.test(cell) ? cell : undefined;
  };
  const text = () => {
    const cell = props.cell;
    if (typeof cell === "number")
      return format.number(cell, Number.isInteger(cell) ? {} : { maximumSignificantDigits: 15 });
    return cell !== null && typeof cell === "object" ? format.fileSize(cell.bytes) : String(cell);
  };
  return (
    <Show
      when={props.cell !== null && props.cell !== undefined && props.cell !== ""}
      fallback={
        <span class="crm-muted">
          <span aria-hidden="true">—</span>
          <span class="sr-only">{t("sharedTable.emptyValue")}</span>
        </span>
      }
    >
      <Show when={url()} fallback={text()}>
        {(link) => (
          <Button variant="link" class="tables-link" onClick={() => props.onOpenUrl?.(link())}>
            {link()}
          </Button>
        )}
      </Show>
    </Show>
  );
}

export function TableRecords(props: {
  table: SharedTable;
  calls: TablesCalls;
  agents: readonly { id: string; name: string }[];
  refresh: number;
  onOpenUrl: (url: string) => void;
}) {
  const { t, errorMessage } = useText();
  const exportCsv = useCsvExport();
  const name = untrack(() => props.table.name);
  const [sheet, setSheet] = createStore<SheetState & { search: string }>({
    sort: null,
    hidden: [],
    order: [],
    widths: {},
    find: {},
    range: {},
    search: "",
  });
  const [records, setRecords] = createSignal<readonly TableRecord[]>([]);
  const [selected, setSelected] = createSignal<TableRecord | null>(null);
  const [data, setData] = createStore<{
    columns: readonly string[];
    kinds: string;
    filtered: boolean;
    total: number;
    more: boolean;
    loaded: boolean;
    error: string | null;
    exporting: boolean;
  }>({
    columns: [],
    kinds: "",
    filtered: false,
    total: 0,
    more: false,
    loaded: false,
    error: null,
    exporting: false,
  });
  const query = createMemo(() => JSON.stringify(tableQuery(name, sheet, sheet.search)));
  const currentQuery = () => untrack(() => tableQuery(name, sheet, sheet.search));
  let loadedQuery = currentQuery();
  let frame: HTMLDivElement | undefined;
  let run = 0;
  let busy = false;
  let failed: "replace" | "more" = "replace";
  let aheadFrame = 0;
  onCleanup(() => {
    run += 1;
    cancelAnimationFrame(aheadFrame);
  });

  const scroller = () => frame?.querySelector(".crm-sheet-scroll");
  const loadAhead = () => {
    const box = scroller();
    if (!box || !untrack(() => data.more && data.error === null)) return;
    if (box.scrollHeight - box.scrollTop - box.clientHeight < LOAD_AHEAD_PX) void load("more");
  };

  async function load(mode: "replace" | "more" | "refresh"): Promise<void> {
    if (mode !== "replace" && busy) return;
    const token = ++run;
    const before = untrack(records);
    const wanted = mode === "refresh" ? before.length : 0;
    const tableRead = mode === "replace" ? currentQuery() : loadedQuery;
    let read: readonly TableRecord[] = mode === "more" ? before : [];
    busy = true;
    try {
      let page = await props.calls.readTable({ ...tableRead, offset: read.length });
      for (;;) {
        if (token !== run) return;
        const start = read.length;
        read = [...read, ...page.rows.map((cells, index) => ({ id: String(start + index), cells }))];
        if (page.next === null || read.length >= wanted) break;
        page = await props.calls.readTable({ ...tableRead, offset: read.length });
      }
      const { columns, total, next } = page;
      const filtered = isFiltered(tableRead);
      loadedQuery = tableRead;
      setData((draft) => {
        const columnsChanged = JSON.stringify(draft.columns) !== JSON.stringify(columns);
        if (columnsChanged) draft.columns = columns;
        if (columnsChanged || (!filtered && (mode === "replace" || before.length === 0)))
          draft.kinds = columns.map((_, index) => columnKind(read, index)).join();
        draft.filtered = filtered;
        draft.total = total;
        draft.more = next !== null;
        draft.loaded = true;
        draft.error = null;
      });
      setRecords(keepSameRecords(before, read));
      const current = untrack(selected);
      if (current) setSelected(followRecord(before, read, current, mode !== "replace"));
      if (mode === "replace") scroller()?.scrollTo({ top: 0 });
    } catch (caught) {
      if (token !== run || mode === "refresh") return;
      failed = mode;
      setData((draft) => {
        draft.error = errorMessage(caught, t("sharedTable.readFailed"));
      });
    } finally {
      if (token === run) {
        busy = false;
        cancelAnimationFrame(aheadFrame);
        aheadFrame = requestAnimationFrame(loadAhead);
      }
    }
  }

  createEffect(query, (_next, previous) => {
    if (previous === undefined) {
      void load("replace");
      return;
    }
    const timer = setTimeout(() => void load("replace"), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  });
  createEffect(
    () => props.refresh,
    () => {
      void load(untrack(() => data.error) === null ? "refresh" : failed);
    },
    { defer: true },
  );
  onSettled(() => {
    frame?.addEventListener("scroll", loadAhead, { capture: true, passive: true });
  });

  const columns = createMemo((): SheetColumn<TableRecord>[] => {
    const kindOf = data.kinds.split(",");
    return data.columns.map((column, index) => {
      const found = kindOf[index];
      const kind = isKind(found) ? found : "text";
      const numberIn = (record: TableRecord) => {
        const cell = record.cells[index];
        return typeof cell === "number" ? cell : null;
      };
      const textIn = (record: TableRecord) => {
        const cell = record.cells[index];
        return cell === null || cell === undefined || typeof cell === "object" ? "" : String(cell);
      };
      return {
        id: columnId(column),
        label: columnLabel(column),
        icon: COLUMN_ICON[kind],
        width: index === 0 && kind === "text" ? COLUMN_WIDTH.long : COLUMN_WIDTH[kind],
        numeric: kind === "number",
        sort: { kind: kind === "number" || kind === "date" ? kind : "text", value: textIn },
        cell: (record) =>
          index === 0 ? (
            <Button variant="ghost" class="crm-sheet-open" onClick={() => select(record)}>
              <CellValue cell={record.cells[index]} />
            </Button>
          ) : (
            <CellValue cell={record.cells[index]} />
          ),
        text: textIn,
        ...(kind === "number" ? { filter: { range: numberIn } } : {}),
      };
    });
  });
  const ordered = createMemo(() => orderColumns(columns(), sheet.order));
  const shown = createMemo(() => visibleColumns(ordered(), sheet.hidden));
  const ids = (list: readonly SheetColumn<TableRecord>[]) => list.map((column) => column.id);
  const change = (update: (draft: SheetState & { search: string }) => void) => setSheet(update);
  const select = (record: TableRecord | null) => {
    setSelected(record);
  };
  const position = () => records().findIndex((record) => record.id === selected()?.id);
  const step = (by: number) => {
    const next = records()[position() + by];
    if (next) select(next);
  };
  const drawerRecord = createMemo<TableRecord | null>((previous) => selected() ?? previous ?? null);
  const emptyText = () => t(data.filtered ? "sharedTable.noMatch" : "sharedTable.noRecords");
  const empty = () => (
    <div class="crm-empty">
      <h2>{emptyText()}</h2>
    </div>
  );

  async function exportAll(): Promise<void> {
    const tableRead = currentQuery();
    const exported = untrack(shown);
    setData((draft) => {
      draft.exporting = true;
    });
    try {
      const all: TableRecord[] = [];
      let next: number | null = 0;
      while (next !== null) {
        const offset: number = next;
        const page: SharedTablePage = await props.calls.readTable({ ...tableRead, offset });
        all.push(...page.rows.map((cells, index) => ({ id: String(offset + index), cells })));
        next = page.next;
      }
      exportCsv(`${name}.csv`, exported, all);
    } catch (caught) {
      toast.error(errorMessage(caught, t("sharedTable.readFailed")));
    } finally {
      setData((draft) => {
        draft.exporting = false;
      });
    }
  }

  return (
    <div class="crm-body">
      <div
        class="crm-sheet-view"
        ref={(element) => {
          frame = element;
        }}
      >
        <div class="crm-bar crm-sheet-view-bar tables-bar">
          <div class="crm-filters">
            <span class="crm-filter-total" aria-live="polite">
              <Show when={data.loaded}>{t("sharedTable.records", { count: data.total })} · </Show>
              {tableOwnerLine(t, props.table, props.agents)}
            </span>
          </div>
          <div class="crm-sheet-view-tools">
            <FileSearch
              class="tables-search"
              label={t("sharedTable.search")}
              value={sheet.search}
              onChange={(search) =>
                change((draft) => {
                  draft.search = search;
                })
              }
            />
            <ColumnsMenu
              columns={ordered()}
              hidden={sheet.hidden}
              moved={sheet.order.length > 0}
              onChange={(hidden) =>
                change((draft) => {
                  draft.hidden = hidden;
                })
              }
              onReset={() =>
                change((draft) => {
                  draft.order = [];
                })
              }
            />
            <Button
              variant="ghost"
              size="sm"
              disabled={data.total === 0 || data.exporting}
              onClick={() => void exportAll()}
            >
              <Download aria-hidden="true" />
              {t("crm.export.button")}
            </Button>
          </div>
        </div>
        <Show when={data.error}>
          {(message) => (
            <div class="tables-error" role="alert">
              <span>{message()}</span>
              <Button variant="secondary" size="sm" onClick={() => void load(failed)}>
                {t("common.retry")}
              </Button>
            </div>
          )}
        </Show>
        <Show
          when={data.loaded}
          fallback={
            <Show when={!data.error}>
              <p class="agent-memory-state">{t("sharedTable.loadingRecords")}</p>
            </Show>
          }
        >
          <Show when={records().length > 0 || data.filtered} fallback={empty()}>
            <Sheet
              label={name}
              columns={shown()}
              rows={records()}
              rowId={(record) => record.id}
              sort={sheet.sort}
              widths={sheet.widths}
              onSort={(sort) =>
                change((draft) => {
                  draft.sort = sort;
                })
              }
              onHide={(id) =>
                change((draft) => {
                  draft.hidden = [...draft.hidden, id];
                })
              }
              onMove={(id, by) =>
                change((draft) => {
                  draft.order = moveColumn(ids(untrack(ordered)), ids(untrack(shown)), id, by);
                })
              }
              onPlace={(id, target, after) =>
                change((draft) => {
                  draft.order = placeColumn(ids(untrack(ordered)), id, target, after);
                })
              }
              onWidth={(id, width) =>
                change((draft) => {
                  if (width === null) delete draft.widths[id];
                  else draft.widths[id] = width;
                })
              }
              find={sheet.find}
              range={sheet.range}
              onFind={(id, text) =>
                change((draft) => {
                  if (text === "") delete draft.find[id];
                  else draft.find[id] = text;
                })
              }
              onRange={(id, range) =>
                change((draft) => {
                  if (range === null) delete draft.range[id];
                  else draft.range[id] = range;
                })
              }
              onClearFilters={() =>
                change((draft) => {
                  draft.find = {};
                  draft.range = {};
                })
              }
              onOpen={(id) => select(records().find((record) => record.id === id) ?? null)}
              current={(record) => record.id === selected()?.id}
              isPrivate={() => false}
              onPrivate={() => undefined}
              empty={empty()}
            />
          </Show>
        </Show>
      </div>
      <div class="crm-drawer" data-open={selected() ? "" : undefined} inert={selected() ? undefined : true}>
        <Show when={drawerRecord()}>
          {(record) => (
            <aside class="crm-side" aria-label={t("sharedTable.record")}>
              <header class="crm-side-head">
                <span class="crm-muted">{t("sharedTable.record")}</span>
                <span class="crm-row-actions">
                  <IconButton
                    variant="ghost"
                    size="icon-sm"
                    label={t("sharedTable.previousRecord")}
                    disabled={position() < 1}
                    onClick={() => step(-1)}
                  >
                    <ArrowUp aria-hidden="true" />
                  </IconButton>
                  <IconButton
                    variant="ghost"
                    size="icon-sm"
                    label={t("sharedTable.nextRecord")}
                    disabled={position() === -1 || position() === records().length - 1}
                    onClick={() => step(1)}
                  >
                    <ArrowDown aria-hidden="true" />
                  </IconButton>
                  <IconButton
                    variant="ghost"
                    size="icon-sm"
                    label={t("sharedTable.closeRecord")}
                    onClick={() => select(null)}
                  >
                    <X aria-hidden="true" />
                  </IconButton>
                </span>
              </header>
              <SideBody>
                <dl class="tables-fields">
                  <For each={data.columns}>
                    {(column, index) => (
                      <div>
                        <dt>{columnLabel(column)}</dt>
                        <dd dir="auto">
                          <CellValue cell={record().cells[index()]} onOpenUrl={props.onOpenUrl} />
                        </dd>
                      </div>
                    )}
                  </For>
                </dl>
              </SideBody>
            </aside>
          )}
        </Show>
      </div>
    </div>
  );
}
