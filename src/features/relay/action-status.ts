import { freezeArray } from "../../shared/freeze-array.ts";
import { scanMarkdown } from "./message-content";

export const ACTION_STATUS_MARKER = "buzz:action-status:v1";
export const MAX_ACTION_STATUS_ROWS = 8;
export const MAX_ACTION_STATUS_OWNER_NAME_LENGTH = 80;
export const MAX_ACTION_STATUS_REQUESTED_ACTION_LENGTH = 500;
export const MAX_ACTION_STATUS_BASE64_LENGTH = 32_768;
export const MAX_ACTION_STATUS_BYTES = 24_576;
export const MAX_ACTION_STATUS_FALLBACK_LENGTH = 16_384;

export type ActionStatusColor = "green" | "yellow" | "red";
export type ActionStatusOperation =
  | "assign"
  | "reassign"
  | "update"
  | "complete";

export type ActionStatusRow =
  | Readonly<{
      ownerPubkey: string;
      ownerName: string;
      color: "green";
      actionId?: undefined;
      revision?: undefined;
      operation?: undefined;
      requestedAction?: undefined;
    }>
  | Readonly<{
      ownerPubkey: string;
      ownerName: string;
      color: ActionStatusColor;
      actionId: string;
      revision: number;
      operation: ActionStatusOperation;
      requestedAction: string;
    }>;

export type ExtractedActionStatus = Readonly<{
  content: string;
  rows: readonly ActionStatusRow[];
}>;

const OPENING_MARKER_PREFIX = `<!-- ${ACTION_STATUS_MARKER} `;
const CLOSING_MARKER = `<!-- /${ACTION_STATUS_MARKER} -->`;
const ANY_ACTION_STATUS_MARKER = /<!-- \/?buzz:action-status:/;
const OPENING_PATTERN = /^<!-- buzz:action-status:v1 ([A-Za-z0-9_-]+) -->$/;
const HEX64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RESERVED_VIEWER_NAME = /^(?:@)?you$/i;
const DISALLOWED_LINE_CHARS = /[\p{Cc}\p{Cs}\u2028\u2029]/u;
const COLORS = new Set<ActionStatusColor>(["green", "yellow", "red"]);
const OPERATIONS = new Set<ActionStatusOperation>([
  "assign",
  "reassign",
  "update",
  "complete",
]);
const STATUS_DOT: Record<ActionStatusColor, string> = {
  green: "🟢",
  yellow: "🟡",
  red: "🔴",
};
const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function isSingleLineText(value: unknown, limit: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= limit &&
    value === value.trim() &&
    !DISALLOWED_LINE_CHARS.test(value)
  );
}

function encodeBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const remaining = bytes.length - i;
    out += BASE64URL_ALPHABET[b0 >> 2];
    out += BASE64URL_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    if (remaining > 1)
      out += BASE64URL_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)];
    if (remaining > 2) out += BASE64URL_ALPHABET[b2 & 0x3f];
  }
  return out;
}

function decodeBase64UrlUtf8(encoded: string): string | undefined {
  if (
    !encoded ||
    encoded.length > MAX_ACTION_STATUS_BASE64_LENGTH ||
    encoded.length % 4 === 1
  )
    return undefined;
  const standard =
    encoded.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (encoded.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(standard);
  } catch {
    return undefined;
  }
  if (binary.length === 0 || binary.length > MAX_ACTION_STATUS_BYTES)
    return undefined;
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  // Reject non-canonical trailing bits in unpadded base64url.
  if (encodeBase64Url(bytes) !== encoded) return undefined;
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    return undefined;
  }
}

function parseRow(raw: unknown): ActionStatusRow | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 3 && keys.length !== 7) return undefined;
  const {
    ownerPubkey,
    ownerName,
    color,
    actionId,
    revision,
    operation,
    requestedAction,
  } = record;
  if (
    typeof ownerPubkey !== "string" ||
    !HEX64.test(ownerPubkey) ||
    !isSingleLineText(ownerName, MAX_ACTION_STATUS_OWNER_NAME_LENGTH) ||
    RESERVED_VIEWER_NAME.test(ownerName) ||
    typeof color !== "string" ||
    !COLORS.has(color as ActionStatusColor)
  )
    return undefined;
  if (keys.length === 3) {
    if (color !== "green") return undefined;
    return Object.freeze({ ownerPubkey, ownerName, color: "green" as const });
  }
  if (
    typeof operation !== "string" ||
    !OPERATIONS.has(operation as ActionStatusOperation) ||
    (color === "green") !== (operation === "complete") ||
    typeof actionId !== "string" ||
    !UUID.test(actionId) ||
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !isSingleLineText(
      requestedAction,
      MAX_ACTION_STATUS_REQUESTED_ACTION_LENGTH,
    )
  )
    return undefined;
  return Object.freeze({
    ownerPubkey,
    ownerName,
    color: color as ActionStatusColor,
    actionId,
    revision,
    operation: operation as ActionStatusOperation,
    requestedAction,
  });
}

function parsePayload(encoded: string): readonly ActionStatusRow[] | undefined {
  const json = decodeBase64UrlUtf8(encoded);
  if (!json) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length < 1 ||
    parsed.length > MAX_ACTION_STATUS_ROWS
  )
    return undefined;
  const rows: ActionStatusRow[] = [];
  const actionIds = new Set<string>();
  for (const item of parsed) {
    const row = parseRow(item);
    if (!row) return undefined;
    if (row.actionId !== undefined) {
      if (actionIds.has(row.actionId)) return undefined;
      actionIds.add(row.actionId);
    }
    rows.push(row);
  }
  return freezeArray(rows);
}

/** Validate a complete top-level v1 action-status footer and strip only its
 * fallback section from the displayed body. Malformed, nested, trailing, or
 * unsupported markers return undefined so ordinary Markdown renders unchanged. */
export function extractActionStatus(
  content: string,
): ExtractedActionStatus | undefined {
  if (
    !content.includes(OPENING_MARKER_PREFIX) ||
    !content.includes(CLOSING_MARKER)
  )
    return undefined;
  const { tree, tooDeep } = scanMarkdown(content);
  if (tooDeep) return undefined;
  const children = tree.children ?? [];
  if (children.length < 2) return undefined;

  const closingIndex = children.length - 1;
  const closingNode = children[closingIndex];
  if (
    closingNode?.type !== "html" ||
    (closingNode.value ?? "").trim() !== CLOSING_MARKER
  )
    return undefined;
  const closingStart = closingNode.position?.start.offset;
  const closingEnd = closingNode.position?.end.offset;
  if (typeof closingStart !== "number" || typeof closingEnd !== "number")
    return undefined;
  if (content.slice(closingEnd).trim() !== "") return undefined;

  let openingIndex = -1;
  for (let i = 0; i < closingIndex; i++) {
    const node = children[i];
    if (
      node?.type === "html" &&
      ANY_ACTION_STATUS_MARKER.test(node.value ?? "")
    ) {
      if (openingIndex >= 0) return undefined;
      openingIndex = i;
    }
  }
  if (openingIndex < 0) return undefined;

  const openingNode = children[openingIndex];
  const openingStart = openingNode?.position?.start.offset;
  const openingEnd = openingNode?.position?.end.offset;
  if (typeof openingStart !== "number" || typeof openingEnd !== "number")
    return undefined;

  const match = OPENING_PATTERN.exec((openingNode?.value ?? "").trim());
  const encoded = match?.[1];
  if (!encoded) return undefined;

  const fallbackSlice = content.slice(openingEnd, closingStart);
  if (
    fallbackSlice.length > MAX_ACTION_STATUS_FALLBACK_LENGTH ||
    ANY_ACTION_STATUS_MARKER.test(fallbackSlice)
  )
    return undefined;

  const rows = parsePayload(encoded);
  if (!rows) return undefined;

  const middle = children.slice(openingIndex + 1, closingIndex);
  if (middle.length > 1) return undefined;
  if (middle.length === 1) {
    const list = middle[0] as
      | { type?: string; ordered?: boolean; children?: unknown[] }
      | undefined;
    if (
      list?.type !== "list" ||
      list.ordered === true ||
      (list.children?.length ?? 0) !== rows.length
    )
      return undefined;
  }

  return Object.freeze({
    content: content.slice(0, openingStart).trimEnd(),
    rows,
  });
}

/** Readable plain text for clipboard copy, using signed owner names without
 * viewer-local "You" labels or mention recipients. */
export function formatActionStatusPlainText(
  rows: readonly ActionStatusRow[],
): string {
  return rows
    .map((row) => {
      const prefix = `- ${STATUS_DOT[row.color]} ${row.ownerName}`;
      if (!row.requestedAction) return prefix;
      const status = row.operation === "complete" ? "Completed: " : "";
      return `${prefix} — ${status}${row.requestedAction}`;
    })
    .join("\n");
}
