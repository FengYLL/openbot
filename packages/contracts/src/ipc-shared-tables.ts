import { INPUT_LIMITS } from "./input-limits";
import { isBoundedString, isFiniteNumber, isNullableBoundedString } from "./ipc-bounded-values";
import { isDynamicRecord } from "./runtime-values";

export interface SharedTable {
  name: string;
  ownerAgentId: string | null;
  rowCount: number | null;
}

export interface DeleteSharedTableInput {
  name: string;
}

export const SHARED_TABLE_READ_LIMITS = {
  rows: 200,
  columns: 2_000,
  columnName: 4_096,
  search: 200,
  filters: 50,
  cellText: 16_000,
  pageBytes: 512_000,
  wireText: 100_000,
} as const;

export type SharedTableCell = string | number | null | { bytes: number };

export interface SharedTableFilter {
  column: string;
  text: string | null;
  min: number | null;
  max: number | null;
}

export interface ReadSharedTableInput {
  name: string;
  offset: number;
  search: string;
  sort: { column: string; descending: boolean } | null;
  filters: SharedTableFilter[];
}

export interface SharedTablePage {
  columns: string[];
  rows: SharedTableCell[][];
  total: number;
  next: number | null;
}

export function isSharedTable(value: unknown): value is SharedTable {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.name, INPUT_LIMITS.sharedTableName) &&
    value.name.length > 0 &&
    isNullableBoundedString(value.ownerAgentId, INPUT_LIMITS.identifier) &&
    (value.rowCount === null || isFiniteNumber(value.rowCount))
  );
}

export function isDeleteSharedTableInput(value: unknown): value is DeleteSharedTableInput {
  return isDynamicRecord(value) && isBoundedString(value.name, INPUT_LIMITS.sharedTableName) && value.name.length > 0;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isColumnName(value: unknown): value is string {
  return isBoundedString(value, SHARED_TABLE_READ_LIMITS.columnName);
}

function isSharedTableFilter(value: unknown): value is SharedTableFilter {
  return (
    isDynamicRecord(value) &&
    isColumnName(value.column) &&
    (value.text === null || isBoundedString(value.text, SHARED_TABLE_READ_LIMITS.search)) &&
    (value.min === null || isFiniteNumber(value.min)) &&
    (value.max === null || isFiniteNumber(value.max))
  );
}

export function isReadSharedTableInput(value: unknown): value is ReadSharedTableInput {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.name, INPUT_LIMITS.sharedTableName) &&
    value.name.length > 0 &&
    isCount(value.offset) &&
    isBoundedString(value.search, SHARED_TABLE_READ_LIMITS.search) &&
    (value.sort === null ||
      (isDynamicRecord(value.sort) && isColumnName(value.sort.column) && typeof value.sort.descending === "boolean")) &&
    Array.isArray(value.filters) &&
    value.filters.length <= SHARED_TABLE_READ_LIMITS.filters &&
    value.filters.every(isSharedTableFilter)
  );
}

function isSharedTableCell(value: unknown): value is SharedTableCell {
  if (value === null || isFiniteNumber(value)) return true;
  return isBoundedString(value, SHARED_TABLE_READ_LIMITS.wireText) || (isDynamicRecord(value) && isCount(value.bytes));
}

export function isSharedTablePage(value: unknown): value is SharedTablePage {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.columns) &&
    value.columns.every(isColumnName) &&
    Array.isArray(value.rows) &&
    value.rows.every((row) => Array.isArray(row) && row.every(isSharedTableCell)) &&
    isCount(value.total) &&
    (value.next === null || isCount(value.next))
  );
}
