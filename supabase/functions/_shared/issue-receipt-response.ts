// Authoritative receipt item normalization and response builders for issue-receipt.
// Pure helpers with no Deno-only globals so Node regression tests can execute them directly.

export interface AuthoritativeReceiptItem {
  item_name: string;
  item_kind: "product" | "service";
  sku: string | null;
  serial_number: string | null;
  qty: number;
  unit_price: number;
  vat_rate: number;
  discount_rate: number;
  net_total: number;
  vat_amount: number;
  gross_total: number;
  warranty_months: number;
  warranty_days: number;
  category: string | null;
  sort_order: number;
}

export const AUTHORITATIVE_RECEIPT_ITEM_SELECT =
  "item_name, item_kind, sku, serial_number, qty, unit_price, vat_rate, discount_rate, net_total, vat_amount, gross_total, warranty_months, warranty_days, category, sort_order";

export const EXISTING_RECEIPT_SELECT =
  `id, delivery_channel, receipt_number, purchase_date, payment_method, currency, shop_name, address, location_id, location_name, location_phone, location_email, location_receipt_code, issued_by_name, issued_by_role, sig_version, seller_snapshot, warranty_terms, status, customer_email, customer_phone, customer_user_id, fiscal_hash, net_total, vat_amount, gross_total, pos_serial, short_code, claim_token, claim_expires_at, receipt_items(${AUTHORITATIVE_RECEIPT_ITEM_SELECT})`;

function toFiniteNumber(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function toNonNegativeInt(value: unknown, fallback = 0): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.trunc(num);
}

export function normalizeAuthoritativeReceiptItem(
  raw: Record<string, unknown>,
  fallbackSortOrder = 0,
): AuthoritativeReceiptItem {
  const skuRaw = typeof raw?.sku === "string"
    ? raw.sku.trim().slice(0, 80)
    : "";
  const serialRaw = typeof raw?.serial_number === "string"
    ? raw.serial_number.trim().slice(0, 80)
    : "";
  const categoryRaw = typeof raw?.category === "string"
    ? raw.category.trim()
    : "";
  const warrantyDays = toNonNegativeInt(raw?.warranty_days, 0);
  const warrantyMonths = warrantyDays > 0 ? 0 : toNonNegativeInt(raw?.warranty_months, 0);
  const sortOrder = raw?.sort_order !== undefined && raw?.sort_order !== null && Number.isFinite(Number(raw.sort_order))
    ? Math.trunc(Number(raw.sort_order))
    : fallbackSortOrder;

  return {
    item_name: String(raw?.item_name ?? "").trim(),
    item_kind: raw?.item_kind === "service" ? "service" : "product",
    sku: skuRaw || null,
    serial_number: serialRaw || null,
    qty: toFiniteNumber(raw?.qty, 0),
    unit_price: toFiniteNumber(raw?.unit_price, 0),
    vat_rate: toFiniteNumber(raw?.vat_rate, 0),
    discount_rate: toFiniteNumber(raw?.discount_rate ?? raw?.discount, 0),
    net_total: toFiniteNumber(raw?.net_total, 0),
    vat_amount: toFiniteNumber(raw?.vat_amount, 0),
    gross_total: toFiniteNumber(raw?.gross_total, 0),
    warranty_months: warrantyMonths,
    warranty_days: warrantyDays,
    category: categoryRaw || null,
    sort_order: sortOrder,
  };
}

export function normalizeAuthoritativeReceiptItems(
  rawItems: unknown,
): AuthoritativeReceiptItem[] {
  if (!Array.isArray(rawItems)) return [];
  return rawItems
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item, idx) => normalizeAuthoritativeReceiptItem(item, idx))
    .sort((a, b) => a.sort_order - b.sort_order);
}

export function buildReplayIssueResponse(
  existing: Record<string, unknown>,
  explicitItems?: unknown,
): Record<string, unknown> {
  const isBuyerPass = existing.delivery_channel === "buyer_pass";
  const rawItems = explicitItems !== undefined
    ? explicitItems
    : (existing.receipt_items ?? existing.items);

  return {
    id: existing.id,
    receipt_number: existing.receipt_number,
    purchase_date: existing.purchase_date ?? null,
    payment_method: existing.payment_method ?? null,
    currency: existing.currency ?? null,
    shop_name: existing.shop_name ?? null,
    address: existing.address ?? null,
    location_id: existing.location_id ?? null,
    location_name: existing.location_name ?? null,
    location_phone: existing.location_phone ?? null,
    location_email: existing.location_email ?? null,
    location_receipt_code: existing.location_receipt_code ?? null,
    issued_by_name: existing.issued_by_name ?? null,
    issued_by_role: existing.issued_by_role ?? null,
    sig_version: Number(existing.sig_version ?? 2),
    seller_snapshot: existing.seller_snapshot ?? null,
    warranty_terms: existing.warranty_terms ?? null,
    status: existing.status,
    customer_email: isBuyerPass ? null : (existing.customer_email ?? null),
    customer_phone: isBuyerPass ? null : (existing.customer_phone ?? null),
    customer_user_id: isBuyerPass ? null : (existing.customer_user_id ?? null),
    delivery_channel: existing.delivery_channel ?? null,
    fiscal_hash: existing.fiscal_hash,
    net_total: Number(existing.net_total),
    vat_amount: Number(existing.vat_amount),
    gross_total: Number(existing.gross_total),
    pos_serial: existing.pos_serial ?? null,
    short_code: existing.short_code ?? null,
    claim_token: existing.claim_token ?? null,
    claim_expires_at: existing.claim_expires_at ?? null,
    items: normalizeAuthoritativeReceiptItems(rawItems),
    idempotent_replay: true,
  };
}

export function buildFreshIssueResponse(params: {
  result: Record<string, unknown>;
  purchaseDate: string;
  paymentMethod: string;
  currency: string;
  shopName: string;
  address: string | null;
  targetLocationId: string;
  targetLocationName: string;
  resolvedLocationPhone: string | null;
  resolvedLocationEmail: string | null;
  actorName: string;
  actorRole: string;
  targetSigVersion: number;
  sellerSnapshot: Record<string, unknown> | null;
  warrantyTerms: string | null;
  status: string;
  customerEmail: string | null;
  customerPhone: string | null;
  customerUserId: string | null;
  fiscalHash: string;
  netTotal: number;
  vatAmount: number;
  grossTotal: number;
  posSerial: string | null;
  shortCode: string | null;
  claimToken: string | null;
  claimExpiresAt: string | null;
  items: unknown;
  emailResult: {
    sent: boolean;
    provider: string | null;
    reason?: string | null;
    quota?: unknown;
  };
}): Record<string, unknown> {
  const { result } = params;
  const locationPhone = "location_phone" in result
    ? (result.location_phone ?? null)
    : params.resolvedLocationPhone;
  const locationEmail = "location_email" in result
    ? (result.location_email ?? null)
    : params.resolvedLocationEmail;

  return {
    id: result.id,
    receipt_number: result.receipt_number,
    purchase_date: result.purchase_date ?? params.purchaseDate,
    payment_method: params.paymentMethod,
    currency: params.currency,
    shop_name: params.shopName,
    address: params.address,
    location_id: result.location_id ?? params.targetLocationId,
    location_name: result.location_name ?? params.targetLocationName,
    location_phone: locationPhone,
    location_email: locationEmail,
    location_receipt_code: result.location_receipt_code ?? null,
    issued_by_name: result.issued_by_name ?? params.actorName,
    issued_by_role: result.issued_by_role ?? params.actorRole,
    sig_version: Number(result.sig_version ?? params.targetSigVersion),
    seller_snapshot: result.seller_snapshot ?? (params.targetSigVersion === 4 ? params.sellerSnapshot : null),
    warranty_terms: result.warranty_terms ?? params.warrantyTerms,
    status: params.status,
    customer_email: params.customerEmail,
    customer_phone: params.customerPhone,
    customer_user_id: params.customerUserId,
    fiscal_hash: params.fiscalHash,
    net_total: params.netTotal,
    vat_amount: params.vatAmount,
    gross_total: params.grossTotal,
    pos_serial: params.posSerial,
    short_code: params.shortCode,
    claim_token: params.claimToken,
    claim_expires_at: params.claimExpiresAt,
    items: normalizeAuthoritativeReceiptItems(params.items),
    email_sent: params.emailResult.sent,
    email_provider: params.emailResult.provider,
    email_reason: params.emailResult.reason ?? null,
    email_quota: params.emailResult.quota ?? null,
  };
}

export function buildBuyerPassIssueResponse(
  rpcData: Record<string, unknown>,
  extras: {
    purchaseDate?: unknown;
    paymentMethod?: unknown;
    shopName?: unknown;
    address?: unknown;
    items: unknown;
  },
): Record<string, unknown> {
  return {
    ...rpcData,
    purchase_date: rpcData.purchase_date ?? extras.purchaseDate ?? null,
    payment_method: rpcData.payment_method ?? extras.paymentMethod ?? null,
    shop_name: rpcData.shop_name ?? extras.shopName ?? null,
    address: rpcData.address ?? extras.address ?? null,
    net_total: Number(rpcData.net_total),
    vat_amount: Number(rpcData.vat_amount),
    gross_total: Number(rpcData.gross_total),
    items: normalizeAuthoritativeReceiptItems(extras.items),
  };
}
