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
  const reply = (data: unknown, status = 200) => Response.json(data, { status, headers });
  const invalid = () => reply({ error: "pass_unavailable" }, 409);
  const call = (p: Record<string, unknown>) => client.rpc("buyer_pass_action", {p_actor: actor, p_action: action, p});
  if (!["create","resolve","status","revoke","release"].includes(action)) return invalid();
  if (action === "create" || action === "resolve") {
    if (Deno.env.get("BUYER_PASS_DISABLED") === "true") return reply({error:"pass_disabled"},403);
    const manual = action === "resolve" && !!input.code;
    const subjects = [actor];
    if (manual) subjects.push("shop:" + input.shop_id);
    for (const subject of subjects) {
      const {data, error} = await client.rpc("check_and_log_rate_limit", {
        p_bucket: "buyer-pass-" + (manual ? "manual" : action), p_subject: subject,
        p_limit: manual ? 5 : action === "create" ? 10 : 60, p_window: "1 minute"
      });
      if (error || !data) return reply({error:"rate_limited"},429);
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
  } else if (action === "release") {
    if (![input.shop_id,input.draft,input.binding].every(uuid)) return invalid();
    params = {shop_id:input.shop_id,draft:input.draft,binding:input.binding};
  } else {
    if (!uuid(input.id)) return invalid();
    params = {id:input.id};
  }
  const {data,error} = await call(params);
  if (error) return reply({error:"pass_busy"},503);
  if (!data) return invalid();
  if (data.name) data.name = data.name.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, "");
  return reply(data);
}
