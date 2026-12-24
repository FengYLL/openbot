import {
  type ReadSharedTableInput,
  SHARED_TABLE_READ_LIMITS,
  type SharedTable,
  type SharedTableCell,
  type SharedTablePage,
} from "@openbot/contracts/ipc";
import type { AppTranslate } from "@openbot/i18n";
import type { SheetState } from "../crm/crm-model";

export interface TablesCalls {
  listTables(): Promise<SharedTable[]>;
  readTable(input: ReadSharedTableInput): Promise<SharedTablePage>;
}

export interface TableRecord {
  id: string;
  cells: readonly SharedTableCell[];
}

export type ColumnKind = "number" | "date" | "link" | "long" | "text";

const LONG_TEXT = 48;
const UNLISTED_RECORD_ID = "";

export function tableOwnerLine(
  t: AppTranslate,
  table: SharedTable,
  agents: readonly { id: string; name: string }[],
): string {
  if (!table.ownerAgentId) return t("sharedTable.madeOutside");
  const owner = agents.find((agent) => agent.id === table.ownerAgentId);
  return owner ? t("sharedTable.keptBy", { name: owner.name }) : t("sharedTable.keptByDeleted");
}

export function columnLabel(column: string): string {
  const words = column.replaceAll("_", " ").trim();
  return words === "" ? column : words.charAt(0).toUpperCase() + words.slice(1);
}

export function columnKind(records: readonly TableRecord[], index: number): ColumnKind {
  const values = records.flatMap((record) => record.cells[index] ?? []);
  if (values.length === 0) return "text";
  if (values.every((value) => typeof value === "number")) return "number";
  const texts = values.map((value) => (typeof value === "object" ? "" : String(value)));
  if (texts.every((text) => /^\d{4}-\d{2}-\d{2}(?:$|[T ])/u.test(text))) return "date";
  if (texts.every((text) => /^https?:\/\/\S+$/u.test(text))) return "link";
  return texts.some((text) => text.length > LONG_TEXT) ? "long" : "text";
}

const COLUMN_ID_PREFIX = "column:";

export function columnId(column: string): string {
  return `${COLUMN_ID_PREFIX}${column}`;
}

function columnOfId(id: string): string {
  return id.slice(COLUMN_ID_PREFIX.length);
}

export type TableQuery = Omit<ReadSharedTableInput, "offset">;

function searchText(text: string | undefined): string {
  return (text ?? "").trim().slice(0, SHARED_TABLE_READ_LIMITS.search);
}

export function isFiltered(query: TableQuery): boolean {
  return query.search !== "" || query.filters.length > 0;
}

export function tableQuery(name: string, sheet: SheetState, search: string): TableQuery {
  const columns = new Set([...Object.keys(sheet.find), ...Object.keys(sheet.range)]);
  for (const hidden of sheet.hidden) columns.delete(hidden);
  return {
    name,
    search: searchText(search),
    sort: sheet.sort && { ...sheet.sort, column: columnOfId(sheet.sort.column) },
    filters: [...columns].map((id) => ({
      column: columnOfId(id),
      text: searchText(sheet.find[id]) || null,
      min: sheet.range[id]?.min ?? null,
      max: sheet.range[id]?.max ?? null,
    })),
  };
}

function sameCells(a: TableRecord | undefined, b: TableRecord): boolean {
  return a !== undefined && JSON.stringify(a.cells) === JSON.stringify(b.cells);
}

export function keepSameRecords(before: readonly TableRecord[], after: readonly TableRecord[]): readonly TableRecord[] {
  const next = after.map((record, index) => {
    const old = before[index];
    return old && sameCells(old, record) ? old : record;
  });
  return next.length === before.length && next.every((record, index) => record === before[index]) ? before : next;
}

function onlyRecordStartingWith(records: readonly TableRecord[], cell: SharedTableCell): TableRecord | undefined {
  const found = records.filter((record) => record.cells[0] === cell);
  return found.length === 1 ? found[0] : undefined;
}

export function followRecord(
  before: readonly TableRecord[],
  after: readonly TableRecord[],
  selected: TableRecord,
  sameQuery: boolean,
): TableRecord {
  const same = after.filter((record) => sameCells(selected, record));
  const unchanged = same.find((record) => record.id === selected.id) ?? same[0];
  if (unchanged) return unchanged;
  const key = selected.cells[0] ?? null;
  const wasOnlyMatch = sameQuery && key !== null && onlyRecordStartingWith(before, key)?.id === selected.id;
  const edited = wasOnlyMatch ? onlyRecordStartingWith(after, key) : undefined;
  return edited ?? { ...selected, id: UNLISTED_RECORD_ID };
}
