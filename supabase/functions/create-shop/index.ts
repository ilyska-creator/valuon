// supabase/functions/create-shop/index.ts
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const CURRENT_DPA_VERSION = "2026-12";

const DEFAULT_ALLOWED_ORIGINS = [
  "https://valuon.online",
  "https://www.valuon.online",
  "https://valuon.vercel.app",
  "https://valuon.app",
  "https://www.valuon.app",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
];

function buildCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") || "";
  const isVercelPreview = /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin);
  const isLocalDev = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  const allowOrigin = (origin && (DEFAULT_ALLOWED_ORIGINS.includes(origin) || isVercelPreview || isLocalDev))
    ? origin
    : DEFAULT_ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function json(body: unknown, status: number, corsHeaders: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, corsHeaders);

  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.startsWith("Bearer ")) return json({ error: "unauthorized" }, 401, corsHeaders);

  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
  });

  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData?.user) return json({ error: "unauthorized" }, 401, corsHeaders);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "bad_request" }, 400, corsHeaders);
  }

  const shopName = String(body.shop_name || "").trim();
  const taxId = String(body.tax_id || "").trim();
  const address = String(body.address || "").trim();
  const country = body.country ? String(body.country).trim() : null;
  const currency = body.currency ? String(body.currency).trim() : "EUR";
  const dpaAccepted = body.dpa_accepted === true;
  const rawDpaVersion = typeof body.dpa_version === "string" ? body.dpa_version.trim() : "";
  const dpaVersion = /^[0-9]{4}-[0-9]{2}(?:\.[0-9]+)?$/.test(rawDpaVersion)
    ? rawDpaVersion
    : CURRENT_DPA_VERSION;

  if (!shopName || !taxId || !address) {
    return json({ error: "validation_failed" }, 400, corsHeaders);
  }

  if (!dpaAccepted) {
    return json({ error: "dpa_not_accepted" }, 400, corsHeaders);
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

  const { data: shop, error: insertError } = await userClient
    .from("shops")
    .insert([{
      owner_id: userData.user.id,
      shop_name: shopName,
      tax_id: taxId,
      address,
      country,
      currency,
      dpa_accepted_at: dpaAcceptedAt,
      dpa_version: dpaVersion,
    }])
    .select("id, owner_id, shop_name, tax_id, address, country, currency, logo_path, dpa_accepted_at, dpa_version, created_at")
    .single();

  if (insertError || !shop) {
    console.error("[create-shop] insert failed:", insertError);
    return json({ error: "insert_failed", code: insertError?.code || null }, 500, corsHeaders);
  }

  const serviceClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
  const { error: keyUpdateError } = await serviceClient
    .from("shops")
    .update({ public_key: publicKeyBase64, private_key: privateKeyBase64 })
    .eq("id", shop.id);

  if (keyUpdateError) {
    console.error("[create-shop] key write failed:", keyUpdateError);
    return json({ error: "keygen_failed" }, 500, corsHeaders);
  }

  return json({ shop: { ...shop, public_key: publicKeyBase64 } }, 200, corsHeaders);
});
