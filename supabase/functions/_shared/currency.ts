// supabase/functions/_shared/currency.ts
// Shared single-currency validation helpers for Edge Functions
// (issue-receipt, v1-receipts, ecom-webhook).
//
// Product invariant: ONE BUSINESS — ONE CURRENCY.
// Never silently convert or overwrite a mismatched currency.

const ISO_CURRENCY_REGEX = /^[A-Z]{3}$/;
const DISALLOWED_CURRENCIES = new Set(["XXX", "ZZZ", "AAA"]);

export type CurrencyParseResult =
  | { ok: true; value: string }
  | { ok: false; reason: "missing" | "invalid_type" | "invalid_format" };

export function parseCurrencyCode(raw: unknown): CurrencyParseResult {
  if (raw === undefined || raw === null) {
    return { ok: false, reason: "missing" };
  }
  if (typeof raw !== "string") {
    return { ok: false, reason: "invalid_type" };
  }
  const normalized = raw.trim().toUpperCase();
  if (!normalized) {
    return { ok: false, reason: "missing" };
  }
  if (!ISO_CURRENCY_REGEX.test(normalized) || DISALLOWED_CURRENCIES.has(normalized)) {
    return { ok: false, reason: "invalid_format" };
  }
  return { ok: true, value: normalized };
}

export function normalizeShopCurrency(raw: unknown): string {
  const parsed = parseCurrencyCode(raw);
  return parsed.ok ? parsed.value : "EUR";
}

export function isCurrencyMismatchRpcError(
  err: { code?: unknown; message?: unknown } | null | undefined,
): boolean {
  if (!err) return false;
  return String(err.message || "").includes("CURRENCY_MISMATCH");
}

// Re-read authoritative shops.currency after a DB-level CURRENCY_MISMATCH
// (e.g. concurrent profile change between initial SELECT and RPC) so error
// responses never report stale currency values.
// deno-lint-ignore no-explicit-any
export async function fetchFreshShopCurrency(
  adminClient: any,
  shopId: string,
  fallbackCurrency: string,
): Promise<string> {
  try {
    const { data, error } = await adminClient
      .from("shops")
      .select("currency")
      .eq("id", shopId)
      .maybeSingle();
    if (!error && data?.currency) {
      const parsed = parseCurrencyCode(data.currency);
      if (parsed.ok) return parsed.value;
    }
  } catch (_) {
    // Fall back to last known currency if re-read fails transiently
  }
  return fallbackCurrency;
}
