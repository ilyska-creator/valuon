import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { buildCorsHeaders } from "../_shared/cors.ts";
import { extractClientIp } from "../_shared/ip.ts";

function jsonResp(
    req: Request,
    status: number,
    body: Record<string, unknown>,
) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            ...buildCorsHeaders(req),
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
        },
    });
}

function escapeHtml(s: string): string {
    return String(s || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

async function sha256Hex(input: string): Promise<string> {
    const data = new TextEncoder().encode(input);
    const hashBuf = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(hashBuf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
}

const ALLOWED_EXT = new Set(["jpg", "jpeg", "png", "webp", "pdf", "csv", "xls", "xlsx"]);
const EXT_TO_MIME: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    pdf: "application/pdf",
    csv: "text/csv",
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

function verifyMagicBytes(ext: string, bytes: Uint8Array): boolean {
    if (bytes.length < 4) return ext === "csv" && bytes.length > 0;
    if (ext === "jpg" || ext === "jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if (ext === "png") return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    if (ext === "webp") {
        return bytes.length >= 12 &&
            bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
            bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
    }
    if (ext === "pdf") return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
    if (ext === "xlsx") return bytes[0] === 0x50 && bytes[1] === 0x4b; // ZIP header
    if (ext === "xls") return bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
    if (ext === "csv") {
        // Reject NUL bytes (binary masquerading as CSV)
        const sample = bytes.subarray(0, Math.min(bytes.length, 512));
        for (let i = 0; i < sample.length; i++) {
            if (sample[i] === 0x00) return false;
        }
        return true;
    }
    return false;
}

async function notifySupportTelegram(params: {
    leadId: string;
    shopName: string;
    email: string;
    notes: string;
    lang: string;
    source: string;
    pricelistName: string | null;
    signedUrl: string | null;
}): Promise<boolean> {
    const botToken = (Deno.env.get("TELEGRAM_BOT_TOKEN") || "").trim();
    const chatId = (Deno.env.get("LEAD_NOTIFY_TELEGRAM_CHAT_ID") || "").trim();

    if (!botToken || !chatId) {
        console.error("[submit-shop-lead] TELEGRAM_BOT_TOKEN or LEAD_NOTIFY_TELEGRAM_CHAT_ID not configured");
        return false;
    }

    const lines = [
        `🛠️ <b>Новая заявка от мастерской</b>`,
        ``,
        `<b>Мастерская:</b> ${escapeHtml(params.shopName)}`,
        `<b>Email:</b> ${escapeHtml(params.email)}`,
        `<b>Язык:</b> ${escapeHtml(params.lang)} · <b>Источник:</b> ${escapeHtml(params.source)}`,
    ];

    if (params.notes) {
        lines.push(`<b>Комментарий:</b>\n${escapeHtml(params.notes)}`);
    }

    if (params.signedUrl) {
        lines.push(
            `<b>Прайс-лист:</b> <a href="${escapeHtml(params.signedUrl)}">${escapeHtml(params.pricelistName || "Скачать файл")}</a> (ссылка 7 дней)`,
        );
    } else {
        lines.push(`<b>Прайс-лист:</b> не прикреплён`);
    }

    lines.push(``, `<code>ID: ${escapeHtml(params.leadId)}</code>`);

    try {
        const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: AbortSignal.timeout(10_000),
            body: JSON.stringify({
                chat_id: chatId,
                text: lines.join("\n"),
                parse_mode: "HTML",
                disable_web_page_preview: true,
            }),
        });
        if (res.ok) {
            return true;
        }
        const errBody = await res.text().catch(() => "");
        console.warn("[submit-shop-lead] Telegram sendMessage failed:", res.status, errBody.slice(0, 300));
    } catch (err) {
        console.warn("[submit-shop-lead] Telegram sendMessage threw:", err);
    }
    return false;
}

Deno.serve(async (req: Request) => {
    if (req.method === "OPTIONS") {
        return new Response(null, { headers: buildCorsHeaders(req) });
    }
    if (req.method !== "POST") {
        return jsonResp(req, 405, { error: "method_not_allowed" });
    }

    try {
        const formData = await req.formData();

        // Silent honeypot trap for bots (non-autofillable field name)
        const trap = String(formData.get("hp_fax_9x") || "").trim();
        if (trap) {
            console.warn("[submit-shop-lead] honeypot triggered, dropping submission");
            return jsonResp(req, 200, { ok: true });
        }

        const shopName = String(formData.get("shop_name") || "").trim().slice(0, 120);
        const email = String(formData.get("email") || "").trim().toLowerCase().slice(0, 160);
        const notes = String(formData.get("notes") || "").trim().slice(0, 1000);
        const lang = String(formData.get("lang") || "en").trim().toLowerCase().slice(0, 8) || "en";
        const source = String(formData.get("source") || "repair-shops").trim().slice(0, 40) || "repair-shops";

        if (shopName.length < 2) {
            return jsonResp(req, 400, { error: "invalid_shop_name" });
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
            return jsonResp(req, 400, { error: "invalid_email" });
        }

        const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
        const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
        const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

        // Rate limit: max 5 requests per hour per trusted client IP
        const rawIp = extractClientIp(req) || "unknown";
        const ipSalt = (Deno.env.get("VERIFY_IP_SALT") || "").trim() || serviceKey;
        const ipHash = await sha256Hex(`${ipSalt}:shop-lead:${rawIp}`);
        const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
        const { count: recentCount, error: countErr } = await admin
            .from("shop_leads")
            .select("id", { count: "exact", head: true })
            .eq("ip_hash", ipHash)
            .gte("created_at", oneHourAgo);

        if (countErr) {
            console.error("[submit-shop-lead] rate limit check error:", countErr);
            return jsonResp(req, 503, { error: "rate_limit_unavailable" });
        }
        if ((recentCount || 0) >= 5) {
            return jsonResp(req, 429, { error: "rate_limited" });
        }

        const leadId = crypto.randomUUID();
        let pricelistPath: string | null = null;
        let pricelistName: string | null = null;
        let signedUrl: string | null = null;

        const fileEntry = formData.get("pricelist");
        if (fileEntry && fileEntry instanceof File && fileEntry.size > 0) {
            if (fileEntry.size > 10 * 1024 * 1024) {
                return jsonResp(req, 400, { error: "file_too_large" });
            }
            const origName = String(fileEntry.name || "pricelist").slice(0, 120);
            const extMatch = /\.([a-z0-9]+)$/i.exec(origName);
            const ext = extMatch ? extMatch[1].toLowerCase() : "";
            if (!ALLOWED_EXT.has(ext)) {
                return jsonResp(req, 400, { error: "unsupported_file_type" });
            }
            const bytes = new Uint8Array(await fileEntry.arrayBuffer());
            if (!verifyMagicBytes(ext, bytes)) {
                return jsonResp(req, 400, { error: "invalid_file_content" });
            }
            const safeBase = origName
                .replace(/\.[^.]+$/, "")
                .replace(/[^a-zA-Z0-9_-]+/g, "_")
                .slice(0, 60) || "pricelist";
            const storagePath = `${leadId}/${safeBase}.${ext}`;
            const contentType = EXT_TO_MIME[ext] || "application/octet-stream";

            const { error: upErr } = await admin.storage
                .from("lead-pricelists")
                .upload(storagePath, bytes, { contentType, upsert: false });
            if (upErr) {
                console.error("lead-pricelists upload error:", upErr);
                return jsonResp(req, 500, { error: "upload_failed" });
            }
            pricelistPath = storagePath;
            pricelistName = origName;

            const { data: signed } = await admin.storage
                .from("lead-pricelists")
                .createSignedUrl(storagePath, 7 * 24 * 60 * 60);
            signedUrl = signed?.signedUrl || null;
        }

        const channel = String(formData.get("utm_source") || "").trim().toLowerCase();
        const campaign = String(formData.get("utm_campaign") || "").trim();
        const { error: insErr } = await admin.from("shop_leads").insert({
            id: leadId,
            shop_name: shopName,
            email,
            notes: notes || null,
            pricelist_path: pricelistPath,
            pricelist_name: pricelistName,
            lang,
            source,
            channel: /^[a-z0-9_-]{1,40}$/.test(channel) ? channel : "website",
            campaign: /^[a-z0-9_-]{1,80}$/i.test(campaign) ? campaign : null,
            ip_hash: ipHash,
            status: "new",
        });

        if (insErr) {
            console.error("shop_leads insert error:", insErr);
            if (pricelistPath) {
                try {
                    await admin.storage.from("lead-pricelists").remove([pricelistPath]);
                } catch (cleanupErr) {
                    console.warn("[submit-shop-lead] failed to cleanup orphan pricelist:", cleanupErr);
                }
            }
            return jsonResp(req, 500, { error: "save_failed" });
        }

        // Best-effort notification to owner's Telegram via Valuon bot (no email quota used)
        const notified = await notifySupportTelegram({
            leadId,
            shopName,
            email,
            notes,
            lang,
            source,
            pricelistName,
            signedUrl,
        });

        return jsonResp(req, 200, { ok: true, id: leadId, notified });
    } catch (err) {
        console.error("submit-shop-lead error:", err);
        return jsonResp(req, 500, { error: "internal_error" });
    }
});
