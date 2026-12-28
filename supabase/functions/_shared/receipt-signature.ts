// supabase/functions/_shared/receipt-signature.ts
//
// Shared canonical Ed25519 signature payload builders for Valuon receipts.
// v1: legacy format (used only to verify receipts with sig_version = 1).
// v2: hardened format including receipt_number, currency, pos_serial,
//     payment_method, item_kind, and discount_rate.
// v3: extends v2 with immutable receipt-time warranty_terms snapshot.
// v4: extends v3 with SHA-256 hash of canonically serialized seller_snapshot.

export const canonicalAmount = (value: unknown): string => {
  const num = typeof value === "number" ? value : parseFloat(String(value));
  return Number.isFinite(num) ? num.toFixed(2) : "0.00";
};

export const canonicalDate = (value: unknown): string => {
  if (!value) return "";
  const str = String(value).trim();
  // Pure calendar date (YYYY-MM-DD) stays as-is
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  // Full ISO timestamp (with timezone offset) must normalize to UTC date so signing matches Postgres timestamptz
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  const isoLike = str.match(/^\d{4}-\d{2}-\d{2}/);
  return isoLike ? isoLike[0] : str;
};

export const canonicalText = (value: unknown): string =>
  encodeURIComponent(String(value ?? "").trim()).replace(/~/g, "%7E");

export const canonicalQty = (value: unknown): string => {
  const num = typeof value === "number" ? value : parseFloat(String(value));
  if (!Number.isFinite(num)) return "0";
  return Number(num.toFixed(4)).toString();
};

export const canonicalInt = (value: unknown): string => {
  const num = Math.trunc(Number(value));
  return Number.isFinite(num) && num >= 0 ? String(num) : "0";
};

export const canonicalItemKind = (value: unknown): string =>
  value === "service" ? "service" : "product";

export const canonicalCurrency = (value: unknown): string =>
  String(value || "EUR").trim().toUpperCase();

export const canonicalPaymentMethod = (value: unknown): string =>
  canonicalText(String(value || "").trim().toLowerCase());

export const canonicalPosSerial = (value: unknown): string =>
  value ? canonicalText(String(value).trim()) : "";

export const normalizeWarrantyTerms = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return null;
  // Slice by Unicode code points (matches Postgres char_length/left and never splits UTF-16 surrogate pairs)
  const chars = Array.from(normalized);
  return chars.length > 350 ? chars.slice(0, 350).join("") : normalized;
};

export const canonicalWarrantyTerms = (value: unknown): string => {
  const normalized = normalizeWarrantyTerms(value);
  return normalized ? canonicalText(normalized) : "";
};

export interface CanonicalItemV1 {
  itemName: unknown;
  qty: unknown;
  unitPrice: unknown;
  vatRate: unknown;
  warrantyMonths: unknown;
  netTotal: unknown;
  vatAmount: unknown;
}

export interface CanonicalItemV2 extends CanonicalItemV1 {
  itemKind?: unknown;
  discountRate?: unknown;
  warrantyDays?: unknown;
  serialNumber?: unknown;
}

const canonicalItemLineV1 = (item: CanonicalItemV1): string =>
  [
    canonicalText(item.itemName),
    String(item.qty ?? ""),
    canonicalAmount(item.unitPrice),
    canonicalAmount(item.vatRate ?? 0),
    String(item.warrantyMonths ?? 0),
    canonicalAmount(item.netTotal),
    canonicalAmount(item.vatAmount),
  ].join("~");

export function buildSignaturePayloadV1(params: {
  taxId: unknown;
  purchaseDate: unknown;
  items: CanonicalItemV1[];
  netTotal: unknown;
  vatAmount: unknown;
  grossTotal: unknown;
}): string {
  const itemsPart = (params.items || []).map(canonicalItemLineV1).join(";");
  return [
    String(params.taxId ?? ""),
    itemsPart,
    canonicalAmount(params.netTotal),
    canonicalAmount(params.vatAmount),
    canonicalAmount(params.grossTotal),
    canonicalDate(params.purchaseDate),
  ].join("|");
}

const canonicalItemLineV2 = (item: CanonicalItemV2): string => {
  const wDays = Math.trunc(Number(item.warrantyDays ?? 0));
  const warrantyToken = Number.isFinite(wDays) && wDays > 0
    ? `${wDays}d`
    : canonicalInt(item.warrantyMonths ?? 0);
  const parts = [
    canonicalText(item.itemName),
    canonicalItemKind(item.itemKind),
    canonicalQty(item.qty),
    canonicalAmount(item.unitPrice),
    canonicalAmount(item.discountRate ?? 0),
    canonicalAmount(item.vatRate ?? 0),
    warrantyToken,
    canonicalAmount(item.netTotal),
    canonicalAmount(item.vatAmount),
  ];
  const sn = String(item.serialNumber ?? "").trim();
  if (sn) {
    parts.push(`sn:${canonicalText(sn)}`);
  }
  return parts.join("~");
};

export function buildSignaturePayloadV2(params: {
  taxId: unknown;
  receiptNumber: unknown;
  currency: unknown;
  posSerial: unknown;
  paymentMethod: unknown;
  purchaseDate: unknown;
  items: CanonicalItemV2[];
  netTotal: unknown;
  vatAmount: unknown;
  grossTotal: unknown;
}): string {
  const itemsPart = (params.items || []).map(canonicalItemLineV2).join(";");
  return [
    "v2",
    canonicalText(params.taxId),
    String(params.receiptNumber ?? ""),
    canonicalCurrency(params.currency),
    canonicalPosSerial(params.posSerial),
    canonicalPaymentMethod(params.paymentMethod),
    itemsPart,
    canonicalAmount(params.netTotal),
    canonicalAmount(params.vatAmount),
    canonicalAmount(params.grossTotal),
    canonicalDate(params.purchaseDate),
  ].join("|");
}

export function buildSignaturePayloadV3(params: {
  taxId: unknown;
  receiptNumber: unknown;
  currency: unknown;
  posSerial: unknown;
  paymentMethod: unknown;
  purchaseDate: unknown;
  items: CanonicalItemV2[];
  netTotal: unknown;
  vatAmount: unknown;
  grossTotal: unknown;
  warrantyTerms?: unknown;
}): string {
  const itemsPart = (params.items || []).map(canonicalItemLineV2).join(";");
  return [
    "v3",
    canonicalText(params.taxId),
    String(params.receiptNumber ?? ""),
    canonicalCurrency(params.currency),
    canonicalPosSerial(params.posSerial),
    canonicalPaymentMethod(params.paymentMethod),
    itemsPart,
    canonicalAmount(params.netTotal),
    canonicalAmount(params.vatAmount),
    canonicalAmount(params.grossTotal),
    canonicalDate(params.purchaseDate),
    canonicalWarrantyTerms(params.warrantyTerms),
  ].join("|");
}

/**
 * Deterministic canonical JSON serialization for cryptographic hashing (RFC-style key sort).
 * Produces identical output regardless of JS/Postgres JSONB key ordering.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => (item === undefined ? "null" : canonicalizeJson(item))).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalizeJson(obj[k])).join(",") + "}";
}

export async function hashSellerSnapshot(snapshot: unknown): Promise<string> {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new Error("INVALID_SELLER_SNAPSHOT");
  }
  const canonical = canonicalizeJson(snapshot);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function buildSignaturePayloadV4(params: {
  taxId: unknown;
  receiptNumber: unknown;
  currency: unknown;
  posSerial: unknown;
  paymentMethod: unknown;
  purchaseDate: unknown;
  items: CanonicalItemV2[];
  netTotal: unknown;
  vatAmount: unknown;
  grossTotal: unknown;
  warrantyTerms?: unknown;
  sellerSnapshotHash: string;
}): string {
  const itemsPart = (params.items || []).map(canonicalItemLineV2).join(";");
  return [
    "v4",
    canonicalText(params.taxId),
    String(params.receiptNumber ?? ""),
    canonicalCurrency(params.currency),
    canonicalPosSerial(params.posSerial),
    canonicalPaymentMethod(params.paymentMethod),
    itemsPart,
    canonicalAmount(params.netTotal),
    canonicalAmount(params.vatAmount),
    canonicalAmount(params.grossTotal),
    canonicalDate(params.purchaseDate),
    canonicalWarrantyTerms(params.warrantyTerms),
    String(params.sellerSnapshotHash || "").trim().toLowerCase(),
  ].join("|");
}
