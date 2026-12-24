import type {
  ReadSharedTableInput,
  SharedTable,
  SharedTableCell,
  SharedTableFilter,
  SharedTablePage,
} from "@openbot/contracts/ipc";

interface MockTable {
  name: string;
  ownerAgentId: string | null;
  columns: readonly string[];
  rows: readonly (readonly SharedTableCell[])[];
}

const PAGE_ROWS = 100;
const UNCOUNTED_TABLE = "handled_mail";

const DAY = 86_400_000;
const START = Date.UTC(2026, 6, 6);
const day = (offset: number) => new Date(START + offset * DAY).toISOString().slice(0, 10);
const pick = <T>(items: readonly [T, ...T[]], index: number): T => items[index % items.length] ?? items[0];

const PROJECT_BOARD: readonly (readonly SharedTableCell[])[] = [
  [
    "Confirm launch date with legal",
    "Waiting on you",
    "Chief",
    day(45),
    "Legal can sign off on 24 or 26 August. The 24th leaves one working day for the store review, so I suggest the 26th.",
    day(43),
  ],
  [
    "Pick the annual plan price",
    "Waiting on you",
    "Sales Outbound",
    day(46),
    "Three options are ready: 96, 108 and 120 a year. The middle one keeps the discount at 25%.",
    day(43),
  ],
  ["Rewrite the onboarding emails", "In progress", "Chief", day(47), "Two of five are done.", day(44)],
  [
    "Check the four source links",
    "In progress",
    "Research",
    day(44),
    "The pricing link moved. I am checking the other three.",
    day(44),
  ],
  ["Collect quotes for the case study", "In progress", "Sales Outbound", day(52), null, day(42)],
  ["Prepare the press list", "In progress", "Research", day(50), "38 contacts, 11 without an email address.", day(41)],
  ["Update the comparison page", "Open", "Research", day(54), null, day(40)],
  ["Book the photographer", "Open", "Chief", day(56), "Budget is up to 900. Two people replied.", day(40)],
  ["Translate the store listing", "Open", "Chief", day(58), "German, Polish and Japanese first.", day(39)],
  ["Draft the investor update", "Open", "Chief", day(60), null, day(38)],
  ["Send the beta invitations", "Done", "Sales Outbound", day(38), "214 sent, 161 opened.", day(38)],
  ["Set up the status page", "Done", "Chief", day(35), null, day(35)],
  [
    "Compare three survey tools",
    "Done",
    "Research",
    day(33),
    "Recommendation: the second one. It is the only one with a Polish form.",
    day(33),
  ],
  [
    "Archive the old help articles",
    "Done",
    "Research",
    day(30),
    "46 archived, 9 kept because other sites link to them.",
    day(30),
  ],
  ["Renew the domain", "Done", "Chief", day(24), "Paid until August 2028.", day(24)],
];

const COMPANIES = [
  "Northwind Studio",
  "Halden Logistics",
  "Miro Kaczmarek Design",
  "Blue Fern Clinics",
  "Atelier Fontaine",
  "Osaka Craft Supply",
  "Redwood Tutoring",
  "Copper & Pine",
  "Lumen Dental Group",
  "Sagebrush Outdoor",
  "Kestrel Analytics",
] as const;
const PLACES = ["Berlin", "Lyon", "Warsaw", "Austin", "Osaka", "Porto", "Leeds"] as const;
const CONTACTS = [
  "Ana Ribeiro",
  "Tomasz Wilk",
  "Priya Nair",
  "Jonas Keller",
  "Mei Tanaka",
  "Claire Dubois",
  "Sam Okafor",
  "Lena Fischer",
] as const;
const STAGES = ["New", "Contacted", "Meeting booked", "Proposal sent", "Won", "Lost"] as const;
const NOTES = [
  null,
  "Asked for a shorter contract.",
  "Uses two tools today and wants to drop one. The team has 14 people, and the decision is with the office manager.",
  "Come back in September.",
  null,
  "Met at the June fair.",
] as const;

const LEADS = Array.from({ length: 214 }, (_, index): SharedTableCell[] => {
  const company = `${pick(COMPANIES, index)} ${pick(PLACES, index * 3 + Math.floor(index / 11))}`;
  const slug = pick(COMPANIES, index)
    .toLowerCase()
    .replaceAll(/[^a-z]+/gu, "-");
  return [
    company,
    pick(CONTACTS, index * 5 + 1),
    ((index * 7) % 10) + 1,
    pick(STAGES, index * 5 + Math.floor(index / 4)),
    index % 9 === 4 ? null : ((index * 37) % 90) * 100 + 1200,
    `https://${slug}.example.com`,
    day((index * 11) % 44),
    pick(NOTES, index),
  ];
});

const SUPPLIERS = [
  "Paper & Co",
  "Metro Cleaning",
  "Volt Energy",
  "Harbour Coffee",
  "Printworks Leeds",
  "Nordic Cloud Hosting",
] as const;

const INVOICES = Array.from({ length: 48 }, (_, index): SharedTableCell[] => [
  `INV-2026-${String(index + 101).padStart(4, "0")}`,
  pick(SUPPLIERS, index * 5),
  Number((((index * 7919) % 90000) / 100 + 40).toFixed(2)),
  day(index),
  index > 40 ? null : day(index + 14),
  index > 40 ? "Not paid" : "Paid",
]);

const MAIL = Array.from({ length: 46 }, (_, index): SharedTableCell[] => [
  pick(["Invoice question", "Meeting on Thursday", "Refund request", "Partnership idea", "Password help"], index),
  pick(CONTACTS, index * 3),
  pick(["Answered", "Forwarded", "Archived"], index),
  day(index % 44),
]);

const QUOTES = Array.from({ length: 12 }, (_, index): SharedTableCell[] => [
  pick(COMPANIES, index),
  pick(PLACES, index),
  day(index * 3),
  ((index * 53) % 40) * 50 + 300,
  pick(["Sent", "Accepted", "Expired"], index),
]);

const TABLES: readonly MockTable[] = [
  { name: "content_plan", ownerAgentId: "research", columns: ["title", "channel", "publish_on", "status"], rows: [] },
  { name: "handled_mail", ownerAgentId: null, columns: ["subject", "sender", "result", "handled_on"], rows: MAIL },
  {
    name: "leads",
    ownerAgentId: "sales",
    columns: ["company", "contact", "score", "stage", "yearly_value", "website", "last_contact", "notes"],
    rows: LEADS,
  },
  {
    name: "project_board",
    ownerAgentId: "chief",
    columns: ["task", "status", "owner", "due", "next_step", "updated"],
    rows: PROJECT_BOARD,
  },
  {
    name: "supplier_invoices",
    ownerAgentId: "chief",
    columns: ["number", "supplier", "amount", "issued", "paid_on", "status"],
    rows: INVOICES,
  },
  {
    name: "weekly_quote_tracking_by_customer_and_region",
    ownerAgentId: "removed-agent",
    columns: ["customer", "region", "week_of", "quote", "status"],
    rows: QUOTES,
  },
];

export const STORY_SHARED_TABLES: SharedTable[] = TABLES.map(({ name, ownerAgentId, rows }) => ({
  name,
  ownerAgentId,
  rowCount: name === UNCOUNTED_TABLE ? null : rows.length,
}));

function includes(cell: SharedTableCell | undefined, text: string): boolean {
  return (
    cell !== null &&
    cell !== undefined &&
    typeof cell !== "object" &&
    String(cell).toLowerCase().includes(text.trim().toLowerCase())
  );
}

function passes(cell: SharedTableCell | undefined, filter: SharedTableFilter): boolean {
  if (filter.text !== null && !includes(cell, filter.text)) return false;
  if (filter.min === null && filter.max === null) return true;
  return typeof cell === "number" && cell >= (filter.min ?? cell) && cell <= (filter.max ?? cell);
}

function compare(a: SharedTableCell | undefined, b: SharedTableCell | undefined, sign: number): number {
  const blank = (cell: SharedTableCell | undefined) => cell === null || cell === undefined;
  if (blank(a) || blank(b)) return Number(blank(a)) - Number(blank(b));
  if (typeof a === "number" && typeof b === "number") return sign * (a - b);
  return sign * String(a).localeCompare(String(b));
}

export function readMockTable(input: ReadSharedTableInput): SharedTablePage {
  const table = TABLES.find((item) => item.name === input.name);
  if (!table) return { columns: [], rows: [], total: 0, next: null };
  const at = (column: string) => table.columns.indexOf(column);
  const found = table.rows.filter(
    (row) =>
      (input.search.trim() === "" || row.some((cell) => includes(cell, input.search))) &&
      input.filters.every((filter) => passes(row[at(filter.column)], filter)),
  );
  const sort = input.sort;
  if (sort) found.sort((a, b) => compare(a[at(sort.column)], b[at(sort.column)], sort.descending ? -1 : 1));
  const end = input.offset + PAGE_ROWS;
  return {
    columns: [...table.columns],
    rows: found.slice(input.offset, end).map((row) => [...row]),
    total: found.length,
    next: end < found.length ? end : null,
  };
}
