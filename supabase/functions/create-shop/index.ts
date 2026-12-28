// supabase/functions/create-shop/index.ts
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { buildCorsHeaders } from "../_shared/cors.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const CURRENT_DPA_VERSION = "2026-12";
const ALLOWED_BUSINESS_TYPES = new Set([
  "sole_trader",
  "limited_company",
  "partnership",
  "llp",
  "corporation",
  "other",
]);

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

// Strict optional string parser: returns { ok: false } instead of silently dropping overlong/non-string inputs
function parseOptStr(val: unknown, maxLen: number): { ok: true; value: string | null } | { ok: false } {
  if (val === undefined || val === null) return { ok: true, value: null };
  if (typeof val !== "string") return { ok: false };
  const trimmed = val.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > maxLen) return { ok: false };
  return { ok: true, value: trimmed };
}

function isValidIanaTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function json(body: unknown, status: number, corsHeaders: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, corsHeaders);

  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.startsWith("Bearer ")) return json({ error: "unauthorized" }, 401, corsHeaders);

  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: authHeader } },
  });

  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData?.user) return json({ error: "unauthorized" }, 401, corsHeaders);

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return json({ error: "bad_request" }, 400, corsHeaders);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "bad_request" }, 400, corsHeaders);
  }

  const shopName = typeof body.shop_name === "string" ? body.shop_name.trim() : "";
  const taxIdP = parseOptStr(body.tax_id, 64);
  const address = typeof body.address === "string" ? body.address.trim() : "";
  const country = typeof body.country === "string" && body.country.trim()
    ? body.country.trim().toUpperCase()
    : null;
  const rawCurrency = typeof body.currency === "string" && body.currency.trim()
    ? body.currency.trim().toUpperCase()
    : "EUR";
  const rawDefaultVat = body.default_vat_rate !== undefined && body.default_vat_rate !== null && body.default_vat_rate !== ""
    ? Number(body.default_vat_rate)
    : 0;
  const defaultVatRate = Number.isFinite(rawDefaultVat)
    ? Math.round(rawDefaultVat * 100) / 100
    : NaN;
  const dpaAccepted = body.dpa_accepted === true;
  const rawDpaVersion = typeof body.dpa_version === "string" ? body.dpa_version.trim() : "";
  const dpaVersion = /^[0-9]{4}-[0-9]{2}(?:\.[0-9]+)?$/.test(rawDpaVersion)
    ? rawDpaVersion
    : CURRENT_DPA_VERSION;

  const phoneP = parseOptStr(body.contact_phone, 60);
  const emailP = parseOptStr(body.contact_email, 255);
  const websiteP = parseOptStr(body.website, 255);
  const tzP = parseOptStr(body.timezone, 80);

  if (!taxIdP.ok || !phoneP.ok || !emailP.ok || !websiteP.ok || !tzP.ok) {
    return json({ error: "validation_failed" }, 400, corsHeaders);
  }

  const taxId = taxIdP.value;
  const contactPhone = phoneP.value;
  const contactEmail = emailP.value ? emailP.value.toLowerCase() : null;
  const website = websiteP.value;
  const timezone = tzP.value;

  if (
    !shopName || shopName.length > 120 ||
    !address || address.length > 300 ||
    !country || !/^[A-Z]{2}$/.test(country) ||
    !/^[A-Z]{3}$/.test(rawCurrency) ||
    !Number.isFinite(defaultVatRate) || defaultVatRate < 0 || defaultVatRate > 100 ||
    (contactEmail !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) ||
    (website !== null && !/^https?:\/\/[^\s/$.?#][^\s]*$/i.test(website)) ||
    (timezone !== null && !isValidIanaTimezone(timezone))
  ) {
    return json({ error: "validation_failed" }, 400, corsHeaders);
  }

  if (!dpaAccepted) {
    return json({ error: "dpa_not_accepted" }, 400, corsHeaders);
  }

  // Optional legal profile fields (strict length/type checks; never mixed into shops.tax_id)
  if (body.legal !== undefined && body.legal !== null && (typeof body.legal !== "object" || Array.isArray(body.legal))) {
    return json({ error: "validation_failed" }, 400, corsHeaders);
  }
  const legalObj = (body.legal && typeof body.legal === "object")
    ? (body.legal as Record<string, unknown>)
    : {};

  const bTypeP = parseOptStr(legalObj.business_type ?? body.business_type, 40);
  const legalNameP = parseOptStr(legalObj.legal_name, 200);
  const regNoP = parseOptStr(legalObj.registration_number, 80);
  const vatNoP = parseOptStr(legalObj.vat_number, 80);
  const legalTaxIdP = parseOptStr(legalObj.tax_id, 80);
  const regCountryP = parseOptStr(legalObj.registration_country, 10);
  const regAddrP = parseOptStr(legalObj.registered_address, 400);

  if (!bTypeP.ok || !legalNameP.ok || !regNoP.ok || !vatNoP.ok || !legalTaxIdP.ok || !regCountryP.ok || !regAddrP.ok) {
    return json({ error: "validation_failed" }, 400, corsHeaders);
  }

  const rawBusinessType = bTypeP.value ? bTypeP.value.toLowerCase() : null;
  if (rawBusinessType !== null && !ALLOWED_BUSINESS_TYPES.has(rawBusinessType)) {
    return json({ error: "validation_failed" }, 400, corsHeaders);
  }
  const regCountry = regCountryP.value ? regCountryP.value.toUpperCase() : null;
  if (regCountry !== null && !/^[A-Z]{2}$/.test(regCountry)) {
    return json({ error: "validation_failed" }, 400, corsHeaders);
  }

  const legalName = legalNameP.value;
  const registrationNumber = regNoP.value;
  const vatNumber = vatNoP.value;
  const legalTaxId = legalTaxIdP.value;
  const registeredAddress = regAddrP.value;
  const hasLegalUpdates = Boolean(
    rawBusinessType || legalName || registrationNumber || vatNumber || legalTaxId || registeredAddress || regCountry,
  );

  const serviceClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const MAX_SHOPS_PER_USER = 10;
  const { count: existingShopCount, error: countErr } = await serviceClient
    .from("shops")
    .select("id", { count: "exact", head: true })
    .eq("owner_id", userData.user.id);

  if (countErr) {
    console.error("[create-shop] count check failed:", countErr);
    return json({ error: "db_error" }, 500, corsHeaders);
  }
  if ((existingShopCount ?? 0) >= MAX_SHOPS_PER_USER) {
    return json({ error: "shop_limit_reached", max_shops: MAX_SHOPS_PER_USER }, 429, corsHeaders);
  }

  let publicKeyBase64: string;
  let privateKeyBase64: string;
  try {
    const keyPair = await crypto.subtle.generateKey(
      { name: "Ed25519", namedCurve: "Ed25519" },
      true,
      ["sign", "verify"],
    );
    const [spki, pkcs8] = await Promise.all([
      crypto.subtle.exportKey("spki", keyPair.publicKey),
      crypto.subtle.exportKey("pkcs8", keyPair.privateKey),
    ]);
    publicKeyBase64 = arrayBufferToBase64(spki);
    privateKeyBase64 = arrayBufferToBase64(pkcs8);
  } catch (err) {
    console.error("[create-shop] keygen failed:", err);
    return json({ error: "keygen_failed" }, 500, corsHeaders);
  }

  const dpaAcceptedAt = new Date().toISOString();

  const { data: created, error: createErr } = await serviceClient.rpc("create_shop_atomic", {
    p_owner_id: userData.user.id,
    p_shop: {
      shop_name: shopName,
      tax_id: taxId,
      address,
      country,
      currency: rawCurrency,
      contact_phone: contactPhone,
      contact_email: contactEmail,
      website,
      timezone,
      default_vat_rate: defaultVatRate,
      dpa_accepted_at: dpaAcceptedAt,
      dpa_version: dpaVersion,
      public_key: publicKeyBase64,
      private_key: privateKeyBase64,
    },
    p_legal: hasLegalUpdates
      ? {
          business_type: rawBusinessType,
          legal_name: legalName,
          registration_number: registrationNumber,
          vat_number: vatNumber,
          tax_id: legalTaxId,
          registration_country: regCountry ?? country,
          registered_address: registeredAddress,
        }
      : null,
  });

  if (createErr || !created?.shop || !created?.default_location) {
    const msg = String(createErr?.message || "");
    if (msg.includes("SHOP_LIMIT_REACHED")) {
      return json({ error: "shop_limit_reached", max_shops: MAX_SHOPS_PER_USER }, 429, corsHeaders);
    }
    if (msg.includes("INVALID_COUNTRY") || msg.includes("INVALID_CURRENCY") || msg.includes("INVALID_REGISTRATION_COUNTRY")) {
      return json({ error: "validation_failed" }, 400, corsHeaders);
    }
    if (msg.includes("DEFAULT_LOCATION_MISSING")) {
      console.error("[create-shop] default location missing in atomic RPC:", createErr);
      return json({ error: "default_location_missing" }, 500, corsHeaders);
    }
    console.error("[create-shop] create_shop_atomic failed:", createErr);
    return json({ error: "insert_failed", code: createErr?.code || null }, 500, corsHeaders);
  }

  return json({ shop: created.shop, default_location: created.default_location }, 200, corsHeaders);
});
