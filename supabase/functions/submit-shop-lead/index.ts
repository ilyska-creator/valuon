import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

const ALLOWED_ORIGINS = new Set([
    "https://valuon.online",
    "https://www.valuon.online",
    "http://localhost:3000",
    "http://localhost:5500",
    "http://127.0.0.1:5500",
]);

function corsHeaders(req: Request): Record<string, string> {
    const origin = req.headers.get("origin") || "";
    const allowOrigin = ALLOWED_ORIGINS.has(origin) ? origin : "https://valuon.online";
    return {
        "Access-Control-Allow-Origin": allowOrigin,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey",
        "Vary": "Origin",
    };
}

function jsonResp(req: Request, status: number, body: Record<string, unknown>) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { ...corsHeaders(req), "Content-Type": "application/json" },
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

async function notifySupportEmail(params: {
    leadId: string;
    shopName: string;
    email: string;
    notes: string;
    lang: string;
    pricelistName: string | null;
    signedUrl: string | null;
}) {
    const resendKey = (Deno.env.get("EMAIL_RECEIPTS_RESEND_API_KEY") || Deno.env.get("RESEND_API_KEY") || "").trim();
    const brevoKey = (Deno.env.get("EMAIL_RECEIPTS_BREVO_API_KEY") || Deno.env.get("BREVO_API_KEY") || "").trim();
    const fromHeader = (Deno.env.get("RECEIPT_EMAIL_FROM") || "").trim() || "Valuon <receipts@valuon.online>";
    const toEmail = (Deno.env.get("LEAD_NOTIFY_EMAIL") || "support@valuon.online").trim();

    if (!resendKey && !brevoKey) {
        console.error("[submit-shop-lead] No Resend or Brevo API key configured in Edge Function secrets");
        return false;
    }

    const subject = `New Repair Shop Setup Request: ${params.shopName}`;
    const fileBlock = params.signedUrl
        ? `<p style="margin:14px 0 0;"><strong>Price list attached:</strong> ${escapeHtml(params.pricelistName || "file")}<br>
           <a href="${escapeHtml(params.signedUrl)}" style="display:inline-block;margin-top:8px;padding:10px 16px;background:#2563eb;color:#ffffff;border-radius:8px;text-decoration:none;font-weight:700;">Download Price List (valid 7 days)</a></p>`
        : `<p style="margin:14px 0 0;color:#64748b;">No price list file attached.</p>`;

    const html = `
        <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#f8fafc;color:#0f172a;border-radius:14px;border:1px solid #e2e8f0;">
            <h2 style="margin:0 0 12px;font-size:18px;">New Repair Shop Request</h2>
            <p style="margin:6px 0;"><strong>Shop:</strong> ${escapeHtml(params.shopName)}</p>
            <p style="margin:6px 0;"><strong>Email:</strong> <a href="mailto:${escapeHtml(params.email)}">${escapeHtml(params.email)}</a></p>
            <p style="margin:6px 0;"><strong>Language:</strong> ${escapeHtml(params.lang)}</p>
            ${params.notes ? `<p style="margin:10px 0 0;"><strong>Notes:</strong><br>${escapeHtml(params.notes).replace(/\n/g, "<br>")}</p>` : ""}
            ${fileBlock}
            <hr style="border:none;border-top:1px solid #e2e8f0;margin:18px 0;">
            <p style="margin:0;font-size:12px;color:#64748b;">Lead ID: ${escapeHtml(params.leadId)} · Reply directly to this email to reach ${escapeHtml(params.shopName)}.</p>
        </div>
    `;

    const text = [
        `New Repair Shop Request`,
        `Shop: ${params.shopName}`,
        `Email: ${params.email}`,
        `Language: ${params.lang}`,
        params.notes ? `Notes: ${params.notes}` : "",
        params.signedUrl ? `Price list (${params.pricelistName || "file"}): ${params.signedUrl}` : "No price list file attached.",
        `Lead ID: ${params.leadId}`,
    ].filter(Boolean).join("\n");

    if (resendKey) {
        try {
            const res = await fetch("https://api.resend.com/emails", {
                method: "POST",
                headers: {
                    "Authorization": `Bearer ${resendKey}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    from: fromHeader,
                    to: [toEmail],
                    reply_to: params.email,
                    subject,
                    html,
                    text,
                }),
            });
            if (res.ok) {
                console.log("[submit-shop-lead] Notification email sent via Resend to", toEmail);
                return true;
            }
            const errBody = await res.text().catch(() => "");
            console.warn("[submit-shop-lead] Resend failed:", res.status, errBody.slice(0, 300));
        } catch (err) {
            console.warn("[submit-shop-lead] Resend threw:", err);
        }
    }

    if (brevoKey) {
        try {
            const m = /^(.*?)<([^>]+)>$/.exec(fromHeader.trim());
            const senderName = m ? m[1].trim().replace(/^["']|["']$/g, "") || "Valuon" : "Valuon";
            const senderEmail = m ? m[2].trim() : fromHeader.trim();
            const res = await fetch("https://api.brevo.com/v3/smtp/email", {
                method: "POST",
                headers: {
                    "api-key": brevoKey,
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                },
                body: JSON.stringify({
                    sender: { name: senderName, email: senderEmail },
                    to: [{ email: toEmail }],
                    replyTo: { email: params.email },
                    subject,
                    htmlContent: html,
                    textContent: text,
                }),
            });
            if (res.ok) {
                console.log("[submit-shop-lead] Notification email sent via Brevo to", toEmail);
                return true;
            }
            const errBody = await res.text().catch(() => "");
            console.warn("[submit-shop-lead] Brevo failed:", res.status, errBody.slice(0, 300));
        } catch (err) {
            console.warn("[submit-shop-lead] Brevo threw:", err);
        }
    }
    return false;
}

serve(async (req: Request) => {
    if (req.method === "OPTIONS") {
        return new Response("ok", { headers: corsHeaders(req) });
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

        // Rate limit: max 5 requests per hour per IP
        const rawIp = (req.headers.get("x-forwarded-for") || req.headers.get("cf-connecting-ip") || "unknown")
            .split(",")[0]
            .trim();
        const ipHash = await sha256Hex(`shop-lead:${rawIp}`);
        const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
        const { count: recentCount } = await admin
            .from("shop_leads")
            .select("id", { count: "exact", head: true })
            .eq("ip_hash", ipHash)
            .gte("created_at", oneHourAgo);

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

        const { error: insErr } = await admin.from("shop_leads").insert({
            id: leadId,
            shop_name: shopName,
            email,
            notes: notes || null,
            pricelist_path: pricelistPath,
            pricelist_name: pricelistName,
            lang,
            source,
            ip_hash: ipHash,
            status: "new",
        });

        if (insErr) {
            console.error("shop_leads insert error:", insErr);
            return jsonResp(req, 500, { error: "save_failed" });
        }

        // Best-effort notification email to support@valuon.online
        const emailSent = await notifySupportEmail({
            leadId,
            shopName,
            email,
            notes,
            lang,
            pricelistName,
            signedUrl,
        });

        return jsonResp(req, 200, { ok: true, id: leadId, email_sent: emailSent });
    } catch (err) {
        console.error("submit-shop-lead error:", err);
        return jsonResp(req, 500, { error: "internal_error" });
    }
});
