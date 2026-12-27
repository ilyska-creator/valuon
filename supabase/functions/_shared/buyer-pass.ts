import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const utf8 = new TextEncoder();
const hex = (buffer: ArrayBuffer) => Array.from(new Uint8Array(buffer), n => n.toString(16).padStart(2, "0")).join("");
export const digest = async (value: string) => hex(await crypto.subtle.digest("SHA-256", utf8.encode(value)));
export const uuid = (value: unknown) => typeof value === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);

async function codeMac(code: string) {
  const secret = Deno.env.get("BUYER_PASS_SECRET") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const key = await crypto.subtle.importKey("raw", utf8.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, utf8.encode("valuon:pass:v1:" + code)));
}

function shortCode() {
  let n: number;
  do {
    n = crypto.getRandomValues(new Uint32Array(1))[0];
  } while (n >= 4294000000);
  return String(n % 1000000).padStart(6, "0");
}

export async function passAction(client: SupabaseClient, actor: string, action: string,
  input: Record<string, unknown>, headers: HeadersInit) {
  const reply = (data: unknown, status = 200, extraHeaders?: Record<string, string>) => {
    const out = new Headers(headers);
    if (extraHeaders) for (const [k, v] of Object.entries(extraHeaders)) out.set(k, v);
    return Response.json(data, { status, headers: out });
  };
  const invalid = () => reply({ error: "pass_unavailable" }, 409);
  const rateLimited = () => reply({ error: "rate_limited", retry_after: 60 }, 429, { "Retry-After": "60" });
  const call = (p: Record<string, unknown>) => client.rpc("buyer_pass_action", {p_actor: actor, p_action: action, p});
  if (!["create","resolve","verify_owner","status","revoke","release"].includes(action)) return invalid();
  const manual = (action === "resolve" || action === "verify_owner") && !!input.code;
  if (action === "create" || action === "resolve" || action === "verify_owner") {
    if (Deno.env.get("BUYER_PASS_DISABLED") === "true") return reply({error:"pass_disabled"},403);
    if (manual) {
      const failChecks: Array<[string, number]> = [[actor, 5], ["shop:" + input.shop_id, 15]];
      for (const [subject, limit] of failChecks) {
        const { data: limited, error } = await client.rpc("is_rate_limited", {
          p_bucket: "buyer-pass-manual-fail", p_subject: subject, p_limit: limit, p_window: "1 minute"
        });
        if (error || limited) return rateLimited();
      }
      const totalChecks: Array<[string, number]> = [[actor, 30], ["shop:" + input.shop_id, 60]];
      for (const [subject, limit] of totalChecks) {
        const { data: ok, error } = await client.rpc("check_and_log_rate_limit", {
          p_bucket: "buyer-pass-manual", p_subject: subject, p_limit: limit, p_window: "1 minute"
        });
        if (error || !ok) return rateLimited();
      }
    } else {
      const { data: ok, error } = await client.rpc("check_and_log_rate_limit", {
        p_bucket: "buyer-pass-" + action, p_subject: actor,
        p_limit: action === "create" ? 10 : 60, p_window: "1 minute"
      });
      if (error || !ok) return rateLimited();
    }
  }
  if (action === "create") {
    for (let attempt = 0; attempt < 5; attempt++) {
      const token = hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
      const code = shortCode();
      const {data, error} = await call({token_hash:await digest(token),code_mac:await codeMac(code),replace:input.replace === true});
      if (error?.code === "23505") continue;
      if (error || !data) return invalid();
      return reply(data.existing ? data : {...data, token, code});
    }
    return reply({error:"pass_busy"},503);
  }
  let params: Record<string, unknown>;
  if (action === "resolve") {
    if (!uuid(input.draft) || Boolean(input.code) === Boolean(input.token)) return invalid();
    const {shop_id,draft,amount,currency,digest: hash} = input;
    params = {shop_id,draft,amount,currency,digest:hash};
    if (typeof input.code === "string" && /^\d{6}$/.test(input.code)) params.code_mac = await codeMac(input.code);
    else if (typeof input.token === "string" && /^[a-f0-9]{64}$/.test(input.token)) params.token_hash = await digest(input.token);
    else return invalid();
  } else if (action === "verify_owner") {
    if (!uuid(input.shop_id) || !uuid(input.receipt_id) || Boolean(input.code) === Boolean(input.token)) return invalid();
    params = {shop_id: input.shop_id, receipt_id: input.receipt_id};
    if (typeof input.code === "string" && /^\d{6}$/.test(input.code)) params.code_mac = await codeMac(input.code);
    else if (typeof input.token === "string" && /^[a-f0-9]{64}$/.test(input.token)) params.token_hash = await digest(input.token);
    else return invalid();
  } else if (action === "release") {
    if (![input.shop_id,input.draft,input.binding].every(uuid)) return invalid();
    params = {shop_id:input.shop_id,draft:input.draft,binding:input.binding};
  } else {
    if (!uuid(input.id)) return invalid();
    params = {id:input.id};
  }
  const {data,error} = await call(params);
  if (error) return reply({error:"pass_busy"},503);
  if (!data || data.error) {
    if (manual && (!data || data.error === "pass_owner_mismatch")) {
      const failChecks: Array<[string, number]> = [[actor, 5], ["shop:" + input.shop_id, 15]];
      for (const [subject, limit] of failChecks) {
        await client.rpc("check_and_log_rate_limit", {
          p_bucket: "buyer-pass-manual-fail", p_subject: subject, p_limit: limit, p_window: "1 minute"
        });
      }
    }
    if (data?.error === "pass_owner_mismatch") return reply({ error: "pass_owner_mismatch" }, 409);
    if (data?.error === "receipt_not_linked") return reply({ error: "receipt_not_linked" }, 409);
    return invalid();
  }
  if (data.name) data.name = data.name.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, "");
  return reply(data);
}
