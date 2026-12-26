// supabase/functions/_shared/receipt-email.ts
//
// Transactional digital receipt email delivery with:
// - 6-language localization (en, ru, de, fr, es, et) with automatic country fallback
// - Reply-To header (RECEIPT_EMAIL_REPLY_TO or support@valuon.online)
// - Per-shop daily quota (30/day)
// - Resend (primary) -> Brevo (fallback, capped at 150/day globally to protect Supabase Auth emails)

const DEFAULT_SHOP_DAILY_EMAIL_LIMIT = 30;
const MAX_SHOP_DAILY_EMAIL_LIMIT = 5000;
const DEFAULT_BREVO_FALLBACK_GLOBAL_CAP = 150;
const EMAIL_TIMEOUT_MS = 6500;
const DEFAULT_APP_URL = "https://valuon.online";
const DEFAULT_REPLY_TO = "support@valuon.online";

type SupportedLang = "en" | "ru" | "de" | "fr" | "es" | "et";

export interface ReceiptEmailItem {
  item_name: string;
  item_kind?: string | null;
  serial_number?: string | null;
  qty: number;
  gross_total: number;
  warranty_months?: number | null;
  warranty_days?: number | null;
}

export interface SendReceiptEmailParams {
  shopId: string;
  shopName: string;
  shopCountry?: string | null;
  shopLogoPath?: string | null;
  dailyEmailLimit?: number | null;
  warrantyTerms?: string | null;
  lang?: string | null;
  replyTo?: string | null;
  toEmail: string | null | undefined;
  receiptNumber: number;
  currency: string;
  grossTotal: number;
  purchaseDate: string;
  shortCode: string | null;
  claimToken?: string | null;
  items: ReceiptEmailItem[];
}

export interface ReceiptEmailResult {
  sent: boolean;
  provider: "resend" | "brevo" | null;
  reason?: string;
  quota?: {
    used: number;
    limit: number;
  };
}

interface EmailDict {
  locale: string;
  badge: string;
  subject: (num: string, shop: string, total: string) => string;
  totalLabel: string;
  ctaLabel: string;
  note: string;
  footerPowered: string;
  footerTagline: string;
  replyNote: (shop: string) => string;
  warrantyTermsTitle: string;
  serialPrefix: string;
  warrantyDays: (n: number) => string;
  warrantyMonths: (n: number) => string;
  textTitle: (shop: string, num: string) => string;
  textDate: string;
  textVerify: string;
}

const EMAIL_DICTS: Record<SupportedLang, EmailDict> = {
  en: {
    locale: "en-GB",
    badge: "Verified Digital Receipt",
    subject: (num, shop, total) => `Your digital receipt ${num} from ${shop} (${total})`,
    totalLabel: "Total",
    ctaLabel: "Verify & Save Warranty",
    note: "This receipt is protected by a tamper-proof digital signature. Open the link above anytime to verify authenticity, check live refund status, or track warranty expiry — no app required.",
    footerPowered: "Powered by",
    footerTagline: "Tamper-proof digital receipts & warranties",
    replyNote: (shop) => `Questions about this receipt? Reply directly to this email to contact ${shop}.`,
    warrantyTermsTitle: "Warranty Terms",
    serialPrefix: "IMEI / S/N",
    warrantyDays: (n) => `${n}-day warranty`,
    warrantyMonths: (n) => `${n}-month warranty`,
    textTitle: (shop, num) => `${shop} — Digital Receipt ${num}`,
    textDate: "Date",
    textVerify: "Verify & save warranty",
  },
  ru: {
    locale: "ru-RU",
    badge: "Защищённый цифровой чек",
    subject: (num, shop, total) => `Ваш цифровой чек ${num} от ${shop} (${total})`,
    totalLabel: "Итого",
    ctaLabel: "Проверить чек и гарантию",
    note: "Этот чек защищён цифровой подписью магазина. Откройте ссылку выше в любой момент, чтобы проверить подлинность, статус возврата и остаток гарантии — приложение не требуется.",
    footerPowered: "Выдано через",
    footerTagline: "Защищённые цифровые чеки и гарантии",
    replyNote: (shop) => `Есть вопрос по чеку? Просто ответьте на это письмо — оно уйдёт напрямую в ${shop}.`,
    warrantyTermsTitle: "Условия гарантии",
    serialPrefix: "IMEI / S/N",
    warrantyDays: (n) => `Гарантия ${n} дн.`,
    warrantyMonths: (n) => `Гарантия ${n} мес.`,
    textTitle: (shop, num) => `${shop} — Цифровой чек ${num}`,
    textDate: "Дата",
    textVerify: "Проверить чек и сохранить гарантию",
  },
  de: {
    locale: "de-DE",
    badge: "Verifizierter digitaler Beleg",
    subject: (num, shop, total) => `Ihr digitaler Beleg ${num} von ${shop} (${total})`,
    totalLabel: "Gesamt",
    ctaLabel: "Beleg & Garantie prüfen",
    note: "Dieser Beleg ist durch eine fälschungssichere digitale Signatur geschützt. Öffnen Sie den Link oben jederzeit, um Echtheit, Rückgabestatus und Garantiezeit zu prüfen — ohne App.",
    footerPowered: "Bereitgestellt von",
    footerTagline: "Fälschungssichere digitale Belege & Garantien",
    replyNote: (shop) => `Fragen zu diesem Beleg? Antworten Sie einfach auf diese E-Mail, um ${shop} direkt zu erreichen.`,
    warrantyTermsTitle: "Garantiebedingungen",
    serialPrefix: "IMEI / S/N",
    warrantyDays: (n) => `${n} Tage Garantie`,
    warrantyMonths: (n) => `${n} Monate Garantie`,
    textTitle: (shop, num) => `${shop} — Digitaler Beleg ${num}`,
    textDate: "Datum",
    textVerify: "Beleg prüfen & Garantie speichern",
  },
  fr: {
    locale: "fr-FR",
    badge: "Reçu numérique vérifié",
    subject: (num, shop, total) => `Votre reçu numérique ${num} de ${shop} (${total})`,
    totalLabel: "Total",
    ctaLabel: "Vérifier et enregistrer la garantie",
    note: "Ce reçu est protégé par une signature numérique infalsifiable. Ouvrez le lien ci-dessus à tout moment pour vérifier son authenticité, le statut de remboursement et la garantie — sans application.",
    footerPowered: "Propulsé par",
    footerTagline: "Reçus numériques et garanties infalsifiables",
    replyNote: (shop) => `Une question sur ce reçu ? Répondez directement à cet e-mail pour contacter ${shop}.`,
    warrantyTermsTitle: "Conditions de garantie",
    serialPrefix: "IMEI / N° série",
    warrantyDays: (n) => `Garantie ${n} j`,
    warrantyMonths: (n) => `Garantie ${n} mois`,
    textTitle: (shop, num) => `${shop} — Reçu numérique ${num}`,
    textDate: "Date",
    textVerify: "Vérifier et enregistrer la garantie",
  },
  es: {
    locale: "es-ES",
    badge: "Recibo digital verificado",
    subject: (num, shop, total) => `Tu recibo digital ${num} de ${shop} (${total})`,
    totalLabel: "Total",
    ctaLabel: "Verificar y guardar garantía",
    note: "Este recibo está protegido por una firma digital a prueba de manipulaciones. Abre el enlace superior en cualquier momento para comprobar su autenticidad, estado de reembolso y garantía — sin app.",
    footerPowered: "Con tecnología de",
    footerTagline: "Recibos digitales y garantías verificables",
    replyNote: (shop) => `¿Tienes dudas sobre este recibo? Responde directamente a este correo para contactar con ${shop}.`,
    warrantyTermsTitle: "Condiciones de garantía",
    serialPrefix: "IMEI / N.º serie",
    warrantyDays: (n) => `Garantía ${n} días`,
    warrantyMonths: (n) => `Garantía ${n} meses`,
    textTitle: (shop, num) => `${shop} — Recibo digital ${num}`,
    textDate: "Fecha",
    textVerify: "Verificar y guardar garantía",
  },
  et: {
    locale: "et-EE",
    badge: "Kinnitatud digitaalne tšekk",
    subject: (num, shop, total) => `Sinu digitaalne tšekk ${num} — ${shop} (${total})`,
    totalLabel: "Kokku",
    ctaLabel: "Kontrolli tšekki ja garantiid",
    note: "See tšekk on kaitstud võltsimiskindla digitaalallkirjaga. Ava ülaltoodud link igal ajal, et kontrollida ehtsust, tagastuse staatust ja garantii kehtivust — äppi pole vaja.",
    footerPowered: "Väljastatud läbi",
    footerTagline: "Võltsimiskindlad digitaalsed tšekid ja garantiid",
    replyNote: (shop) => `Küsimusi tšeki kohta? Vasta otse sellele kirjale, et võtta ühendust poega ${shop}.`,
    warrantyTermsTitle: "Garantiitingimused",
    serialPrefix: "IMEI / S/N",
    warrantyDays: (n) => `${n} p garantii`,
    warrantyMonths: (n) => `${n} kuud garantii`,
    textTitle: (shop, num) => `${shop} — Digitaalne tšekk ${num}`,
    textDate: "Kuupäev",
    textVerify: "Kontrolli tšekki ja salvesta garantii",
  },
};

function resolveEmailLang(lang?: string | null, shopCountry?: string | null): SupportedLang {
  const norm = String(lang || "").trim().toLowerCase().slice(0, 2);
  if (norm === "en" || norm === "ru" || norm === "de" || norm === "fr" || norm === "es" || norm === "et") {
    return norm;
  }
  const c = String(shopCountry || "").trim().toLowerCase();
  if (!c) return "en";
  if (c === "de" || c === "at" || c === "ch" || c.includes("germany") || c.includes("deutschland") || c.includes("austria") || c.includes("österreich") || c.includes("switzerland") || c.includes("schweiz")) {
    return "de";
  }
  if (c === "fr" || c === "be" || c === "lu" || c.includes("france")) return "fr";
  if (c === "es" || c.includes("spain") || c.includes("españa")) return "es";
  if (c === "ee" || c.includes("estonia") || c.includes("eesti")) return "et";
  if (c === "ru" || c.includes("russia") || c.includes("россия")) return "ru";
  return "en";
}

function escapeHtml(val: unknown): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatMoney(amount: number, currency: string, locale: string): string {
  const code = String(currency || "EUR").trim().toUpperCase();
  const num = Number.isFinite(amount) ? amount : 0;
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(num);
  } catch {
    return `${num.toFixed(2)} ${code}`;
  }
}

function formatDate(raw: string, locale: string): string {
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw || "").slice(0, 10);
  try {
    return d.toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

function formatWarranty(it: ReceiptEmailItem, dict: EmailDict): string {
  const wDays = Math.trunc(Number(it.warranty_days ?? 0) || 0);
  const wMonths = Math.trunc(Number(it.warranty_months ?? 0) || 0);
  if (wDays > 0) return dict.warrantyDays(wDays);
  if (wMonths > 0) return dict.warrantyMonths(wMonths);
  return "";
}

function parseFromHeader(raw: string): { raw: string; name: string; email: string } {
  const cleaned = (raw || "").trim() || "Valuon Receipts <receipts@valuon.online>";
  const m = cleaned.match(/^(.+?)\s*<([^<>@\s]+@[^<>@\s]+)>$/);
  if (m) {
    return {
      raw: cleaned,
      name: m[1].trim().replace(/^["']|["']$/g, "") || "Valuon Receipts",
      email: m[2].trim(),
    };
  }
  return {
    raw: cleaned,
    name: "Valuon Receipts",
    email: cleaned.includes("@") ? cleaned : "receipts@valuon.online",
  };
}

const SIMPLE_EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function sanitizeReplyTo(raw?: string | null): string | null {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return s && s.length <= 254 && SIMPLE_EMAIL_RE.test(s) ? s : null;
}

function buildShopLogoUrl(logoPath?: string | null): string | null {
  if (!logoPath || typeof logoPath !== "string") return null;
  const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, "");
  if (!supabaseUrl) return null;
  const safePath = logoPath
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s && s !== "." && s !== "..")
    .map(encodeURIComponent)
    .join("/");
  if (!safePath) return null;
  return `${supabaseUrl}/storage/v1/object/public/shop-logos/${safePath}`;
}

function buildVerifyUrl(shortCode: string | null, claimToken?: string | null): string {
  const base = (Deno.env.get("APP_BASE_URL") || DEFAULT_APP_URL).replace(/\/+$/, "");
  if (!shortCode) return `${base}/verify`;
  const url = `${base}/r/${encodeURIComponent(shortCode)}`;
  return claimToken ? `${url}#c=${encodeURIComponent(claimToken)}` : url;
}

function buildEmailContent(params: SendReceiptEmailParams, hasShopReplyTo: boolean) {
  const lang = resolveEmailLang(params.lang, params.shopCountry);
  const dict = EMAIL_DICTS[lang];
  const shopName = String(params.shopName || "Merchant").trim();
  const receiptLabel = `#RCP-${params.receiptNumber}`;
  const totalFormatted = formatMoney(params.grossTotal, params.currency, dict.locale);
  const dateFormatted = formatDate(params.purchaseDate, dict.locale);
  const verifyUrl = buildVerifyUrl(params.shortCode, params.claimToken);
  const logoUrl = buildShopLogoUrl(params.shopLogoPath);

  const subject = dict.subject(receiptLabel, shopName, totalFormatted);
  const logoCellHtml = logoUrl
    ? `<td style="padding-right:12px;vertical-align:middle;width:42px;">
         <img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(shopName)}" width="42" height="42" style="display:block;width:42px;height:42px;border-radius:11px;object-fit:cover;border:1px solid #e5e7eb;background:#ffffff;" />
       </td>`
    : "";
  const replyNoteHtml = hasShopReplyTo
    ? `<p style="margin:14px 0 0;font-size:11.5px;line-height:1.5;color:#86868b;text-align:center;">${escapeHtml(dict.replyNote(shopName))}</p>`
    : "";
  const cleanWarrantyTerms = typeof params.warrantyTerms === "string" ? params.warrantyTerms.trim().slice(0, 350) : "";
  const warrantyTermsHtml = cleanWarrantyTerms
    ? `<div style="margin:18px 0 0;padding:12px 14px;border-radius:10px;background:#f8f9fb;border:1px solid #e5e7eb;text-align:left;">
         <div style="font-family:ui-monospace,'SF Mono',Menlo,Monaco,Consolas,monospace;font-size:10px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#868c98;margin-bottom:4px;">${escapeHtml(dict.warrantyTermsTitle)}</div>
         <div style="font-size:12px;line-height:1.5;color:#525866;">${escapeHtml(cleanWarrantyTerms).replace(/\n/g, "<br>")}</div>
       </div>`
    : "";

  const itemsSlice = (params.items || []).slice(0, 30);
  const itemsRowsHtml = itemsSlice.map((it, idx) => {
    const qty = Number(it.qty) || 1;
    const linePrice = formatMoney(Number(it.gross_total) || 0, params.currency, dict.locale);
    const sn = typeof it.serial_number === "string" && it.serial_number.trim()
      ? it.serial_number.trim()
      : "";
    const warranty = formatWarranty(it, dict);
    const borderBottom = idx === itemsSlice.length - 1 ? "1px solid #0b0d10" : "1px solid #eceef2";
    const chipsHtml = [
      sn
        ? `<span style="display:inline-block;margin:6px 6px 0 0;padding:2px 7px;border-radius:5px;background:#f8f9fb;border:1px solid #e5e7eb;font-family:ui-monospace,'SF Mono',Menlo,Monaco,Consolas,monospace;font-size:11px;color:#374151;">${escapeHtml(dict.serialPrefix)}: ${escapeHtml(sn)}</span>`
        : "",
      warranty
        ? `<span style="display:inline-block;margin:6px 0 0;padding:2px 7px;border-radius:5px;background:#f0fdf4;border:1px solid #bbf7d0;font-family:ui-monospace,'SF Mono',Menlo,Monaco,Consolas,monospace;font-size:11px;color:#15803d;">${escapeHtml(warranty)}</span>`
        : "",
    ].join("");
    return `
      <tr>
        <td style="padding:14px 0;border-bottom:${borderBottom};vertical-align:top;">
          <div style="font-size:14px;font-weight:600;color:#1d1d1f;line-height:1.35;">${escapeHtml(it.item_name)} <span style="font-weight:500;color:#86868b;">×${qty}</span></div>
          ${chipsHtml ? `<div>${chipsHtml}</div>` : ""}
        </td>
        <td style="padding:14px 0 14px 12px;border-bottom:${borderBottom};vertical-align:top;text-align:right;white-space:nowrap;font-family:ui-monospace,'SF Mono',Menlo,Monaco,Consolas,monospace;font-size:14px;font-weight:600;color:#1d1d1f;font-variant-numeric:tabular-nums;">
          ${escapeHtml(linePrice)}
        </td>
      </tr>`;
  }).join("");

  const html = `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="color-scheme" content="light" />
</head>
<body style="margin:0;padding:0;background:#f5f5f7;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1d1d1f;-webkit-font-smoothing:antialiased;">
  <div style="padding:32px 14px;">
    <div style="max-width:540px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:18px;padding:26px 26px 28px;">
      <div style="background:#f5f5f7;border-radius:14px;padding:18px 20px;margin-bottom:20px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
          <tr>
            ${logoCellHtml}
            <td style="vertical-align:middle;">
              <div style="font-size:11px;font-weight:600;color:#047857;margin-bottom:4px;">&#10003; ${escapeHtml(dict.badge)}</div>
              <div style="font-size:19px;font-weight:700;letter-spacing:-0.02em;color:#1d1d1f;line-height:1.2;">${escapeHtml(shopName)}</div>
              <div style="font-size:12px;color:#6e6e73;margin-top:3px;font-family:ui-monospace,'SF Mono',Menlo,Monaco,Consolas,monospace;">${escapeHtml(receiptLabel)} &middot; ${escapeHtml(dateFormatted)}</div>
            </td>
            <td style="text-align:right;vertical-align:middle;white-space:nowrap;padding-left:12px;">
              <div style="font-size:23px;font-weight:700;letter-spacing:-0.03em;color:#1d1d1f;font-variant-numeric:tabular-nums;">${escapeHtml(totalFormatted)}</div>
            </td>
          </tr>
        </table>
      </div>

      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
        ${itemsRowsHtml}
        <tr>
          <td style="padding:14px 0 4px;font-size:14px;font-weight:600;color:#1d1d1f;">${escapeHtml(dict.totalLabel)}</td>
          <td style="padding:14px 0 4px;text-align:right;font-size:20px;font-weight:700;letter-spacing:-0.025em;color:#1d1d1f;font-variant-numeric:tabular-nums;">${escapeHtml(totalFormatted)}</td>
        </tr>
      </table>

      <div style="margin-top:22px;text-align:center;">
        <a href="${escapeHtml(verifyUrl)}" target="_blank" rel="noopener noreferrer"
           style="display:block;padding:13px 20px;border-radius:11px;background:#0b0d10;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;letter-spacing:-0.01em;">
          ${escapeHtml(dict.ctaLabel)}
        </a>
        <p style="margin:14px 0 0;font-size:12px;line-height:1.55;color:#6e6e73;">
          ${escapeHtml(dict.note)}
        </p>
        ${warrantyTermsHtml}
        ${replyNoteHtml}
      </div>
    </div>

    <div style="max-width:540px;margin:14px auto 0;text-align:center;font-size:11px;color:#86868b;">
      ${escapeHtml(dict.footerPowered)} <a href="https://valuon.online" style="color:#525866;text-decoration:none;font-weight:600;">Valuon</a> &middot; ${escapeHtml(dict.footerTagline)}
    </div>
  </div>
</body>
</html>`;

  const itemsText = (params.items || []).slice(0, 30).map((it) => {
    const qty = Number(it.qty) || 1;
    const linePrice = formatMoney(Number(it.gross_total) || 0, params.currency, dict.locale);
    const sn = typeof it.serial_number === "string" && it.serial_number.trim()
      ? ` [${dict.serialPrefix}: ${it.serial_number.trim()}]`
      : "";
    const w = formatWarranty(it, dict);
    const wPart = w ? ` (${w})` : "";
    return `- ${it.item_name} x${qty}${sn}${wPart}: ${linePrice}`;
  }).join("\n");

  const text = [
    dict.textTitle(shopName, receiptLabel),
    `${dict.textDate}: ${dateFormatted}`,
    "",
    itemsText,
    "",
    `${dict.totalLabel}: ${totalFormatted}`,
    "",
    `${dict.textVerify}: ${verifyUrl}`,
    ...(cleanWarrantyTerms ? ["", `${dict.warrantyTermsTitle}: ${cleanWarrantyTerms}`] : []),
    "",
    `${dict.footerPowered} Valuon (https://valuon.online).`,
  ].join("\n");

  return { subject, html, text };
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EMAIL_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

type DeliveryStatus = "accepted" | "rejected" | "unknown";

function failedBeforeConnecting(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const cause = error.cause as { code?: string; message?: string } | undefined;
  return /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|UND_ERR_CONNECT_TIMEOUT)$/.test(cause?.code || "")
    || /\b(dns error|tcp connect error)\b/i.test(cause?.message || error.message);
}

async function sendViaResend(
  apiKey: string,
  idempotencyKey: string,
  fromRaw: string,
  replyTo: string,
  toEmail: string,
  subject: string,
  html: string,
  text: string,
): Promise<DeliveryStatus> {
  const request = {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify({
      from: fromRaw,
      reply_to: replyTo,
      to: [toEmail],
      subject,
      html,
      text,
    }),
  };

  let uncertain = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchWithTimeout("https://api.resend.com/emails", request);
      if (res.ok) return "accepted";
      await res.body?.cancel().catch(() => {});
      console.warn("[receipt-email] Resend failed:", res.status);
      // A 409 may mean the idempotent request is still in progress.
      if (!uncertain && ![408, 409, 502, 504].includes(res.status)) return "rejected";
    } catch (error) {
      console.warn("[receipt-email] Resend transport error:", error instanceof Error ? error.name : "unknown");
      if (!uncertain && failedBeforeConnecting(error)) return "rejected";
    }
    uncertain = true;
  }
  return "unknown";
}

async function sendViaBrevo(
  apiKey: string,
  from: { name: string; email: string },
  replyTo: string,
  toEmail: string,
  subject: string,
  html: string,
  text: string,
): Promise<boolean> {
  const res = await fetchWithTimeout("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": apiKey,
      "Content-Type": "application/json",
      "Accept": "application/json",
    },
    body: JSON.stringify({
      sender: { name: from.name, email: from.email },
      replyTo: { email: replyTo },
      to: [{ email: toEmail }],
      subject,
      htmlContent: html,
      textContent: text,
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    console.warn("[receipt-email] Brevo fallback failed:", res.status, errText.slice(0, 200));
    return false;
  }
  return true;
}

export async function sendReceiptEmailWithQuota(
  // deno-lint-ignore no-explicit-any
  serviceClient: any,
  params: SendReceiptEmailParams,
): Promise<ReceiptEmailResult> {
  const toEmail = String(params.toEmail || "").trim().toLowerCase();
  if (!toEmail) {
    return { sent: false, provider: null, reason: "no_email" };
  }

  const resendKey = (Deno.env.get("EMAIL_RECEIPTS_RESEND_API_KEY") || Deno.env.get("RESEND_API_KEY") || "").trim();
  const brevoKey = (Deno.env.get("EMAIL_RECEIPTS_BREVO_API_KEY") || Deno.env.get("BREVO_API_KEY") || "").trim();
  if (!resendKey && !brevoKey) {
    return { sent: false, provider: null, reason: "not_configured" };
  }

  const from = parseFromHeader(Deno.env.get("RECEIPT_EMAIL_FROM") || "");
  const shopReplyTo = sanitizeReplyTo(params.replyTo);
  const replyTo = shopReplyTo || sanitizeReplyTo(Deno.env.get("RECEIPT_EMAIL_REPLY_TO")) || DEFAULT_REPLY_TO;

  const rawShopLimit = params.dailyEmailLimit;
  const resolvedDailyLimit = (typeof rawShopLimit === "number" && Number.isFinite(rawShopLimit))
    ? Math.max(0, Math.min(MAX_SHOP_DAILY_EMAIL_LIMIT, Math.trunc(rawShopLimit)))
    : DEFAULT_SHOP_DAILY_EMAIL_LIMIT;
  const rawBrevoCap = Number(Deno.env.get("BREVO_FALLBACK_GLOBAL_CAP") || "");
  const brevoGlobalCap = Number.isFinite(rawBrevoCap) && rawBrevoCap >= 0
    ? Math.trunc(rawBrevoCap)
    : DEFAULT_BREVO_FALLBACK_GLOBAL_CAP;

  if (resolvedDailyLimit === 0) {
    return {
      sent: false,
      provider: null,
      reason: "daily_limit_reached",
      quota: { used: 0, limit: 0 },
    };
  }

  let quotaUsed = 0;
  let quotaLimit = resolvedDailyLimit;
  let brevoGlobalUsed = 0;

  try {
    const { data: qData, error: qErr } = await serviceClient.rpc("reserve_receipt_email_quota", {
      p_shop_id: params.shopId,
      p_daily_limit: resolvedDailyLimit,
    });
    if (qErr || !qData) {
      console.error("[receipt-email] quota rpc error:", qErr);
      return { sent: false, provider: null, reason: "quota_unavailable" };
    }
    quotaUsed = Number(qData.used ?? 0);
    quotaLimit = Number(qData.limit ?? resolvedDailyLimit);
    brevoGlobalUsed = Number(qData.brevo_global_used ?? 0);

    if (qData.allowed !== true) {
      return {
        sent: false,
        provider: null,
        reason: "daily_limit_reached",
        quota: { used: quotaUsed, limit: quotaLimit },
      };
    }
  } catch (err) {
    console.error("[receipt-email] quota check threw:", err);
    return { sent: false, provider: null, reason: "quota_unavailable" };
  }

  const { subject, html, text } = buildEmailContent(params, Boolean(shopReplyTo));
  let status: DeliveryStatus = "rejected";
  let provider: "resend" | "brevo" | null = null;
  let brevoAttempted = false;

  if (resendKey) {
    status = await sendViaResend(
      resendKey, `receipt-email/${params.shopId}/${params.receiptNumber}`,
      from.raw, replyTo, toEmail, subject, html, text,
    );
    if (status === "accepted") provider = "resend";
  }

  if (status === "rejected" && brevoKey && brevoGlobalUsed < brevoGlobalCap) {
    brevoAttempted = true;
    try {
      const accepted = await sendViaBrevo(brevoKey, from, replyTo, toEmail, subject, html, text);
      if (accepted) {
        status = "accepted";
        provider = "brevo";
      }
    } catch (error) {
      console.warn("[receipt-email] Brevo transport error:", error instanceof Error ? error.name : "unknown");
      if (!failedBeforeConnecting(error)) status = "unknown";
    }
  }

  const sent = status === "accepted";
  // Keep the reservation when a provider might already have accepted the email.
  const countTowardsQuota = status !== "rejected";
  try {
    await serviceClient.rpc("finalize_receipt_email_usage", {
      p_shop_id: params.shopId,
      p_succeeded: countTowardsQuota,
      p_used_brevo: brevoAttempted && countTowardsQuota,
    });
  } catch (err) {
    console.error("[receipt-email] finalize quota error:", err);
  }

  const finalUsed = countTowardsQuota ? quotaUsed : Math.max(0, quotaUsed - 1);
  return {
    sent,
    provider,
    reason: sent ? undefined : status === "unknown" ? "delivery_unknown" : "delivery_failed",
    quota: { used: finalUsed, limit: quotaLimit },
  };
}
