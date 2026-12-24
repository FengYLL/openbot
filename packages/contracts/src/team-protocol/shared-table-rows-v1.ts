import { SHARED_TABLE_READ_LIMITS } from "../ipc-shared-tables";
import {
  type AdminDecoder,
  adminRoute,
  boolean,
  count,
  fields,
  list,
  nullable,
  type OptionalRouteCodec,
  string,
} from "./admin-wire";

export const SHARED_TABLE_ROWS_CAPABILITY = "shared-table-rows-v1";

export const SHARED_TABLE_ROWS_ROUTE = "/v1/admin/shared-tables/rows";

const number: AdminDecoder = (value) => {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Invalid admin number.");
  return value;
};

const text = string(SHARED_TABLE_READ_LIMITS.wireText);
const blob = fields({ bytes: count });
const cell: AdminDecoder = (value) => {
  if (value === null) return null;
  if (typeof value === "string") return text(value);
  return typeof value === "number" ? number(value) : blob(value);
};
const column = string(SHARED_TABLE_READ_LIMITS.columnName);

const request = fields({
  name: string(256),
  offset: count,
  search: string(SHARED_TABLE_READ_LIMITS.search),
  sort: nullable(fields({ column, descending: boolean })),
  filters: list(
    fields({
      column,
      text: nullable(string(SHARED_TABLE_READ_LIMITS.search)),
      min: nullable(number),
      max: nullable(number),
    }),
    SHARED_TABLE_READ_LIMITS.filters,
  ),
});

const response = fields({
  columns: list(column, SHARED_TABLE_READ_LIMITS.columns),
  rows: list(list(cell, SHARED_TABLE_READ_LIMITS.columns), SHARED_TABLE_READ_LIMITS.rows),
  total: count,
  next: nullable(count),
});

export const SHARED_TABLE_ROWS_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [SHARED_TABLE_ROWS_ROUTE, adminRoute(request, response)],
]);
