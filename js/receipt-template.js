// Builds the printable receipt card as a real DOM element (mirrors the
// visual design signed off in docs/test.html) so it can be rasterized by
// html2canvas into a pixel-accurate PDF. All user-controlled strings go
// through textContent — never innerHTML — since business owners and buyers
// are in different trust domains (a shop's item/store name ends up
// rendered in a *buyer's* browser when they download their receipt).

import { getCustomerContactLines, formatPhoneDisplay } from './phone-utils.js?v=202701020458';
import { resolveReceiptSellerDisplay } from './seller-display.js?v=202701020458';

const FONTS_LINK_ID = 'valuon-receipt-fonts';
const CARD_WIDTH = 800; // css px — the layout units below assume this width

const COLORS = {
    cardBg: '#FFFFFF',
    text: '#0B0D10',
    muted: '#868C98',
    secondary: '#525866',
    divider: '#E5E7EB',
    dividerLight: '#ECEEF2',
    accent: '#047857',
    accentDot: '#10B981',
    accentBg: '#ECFDF5',
    accentBorder: '#A7F3D0',
    warrantyBg: '#F0FDF4',
    warrantyBorder: '#BBF7D0',
    warrantyText: '#15803D',
    discountText: '#B91C1C',
    discountBg: '#FEF2F2',
    rowBg: '#F8F9FB',
};

const FONT_SANS = "'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', sans-serif";
const FONT_MONO = "'IBM Plex Mono', ui-monospace, 'SF Mono', Menlo, 'Courier New', monospace";

function el(tag, style = {}, { text, attrs, cls } = {}) {
    const node = document.createElement(tag);
    Object.assign(node.style, style);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (attrs) for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (cls) node.className = cls;
    return node;
}

// Marks an element as a unit that must never be split across PDF pages —
// see findSafePageBreaks() in receipt-generator.js.
function atomic(node) {
    node.dataset.pageAtomic = '1';
    return node;
}

export function ensureReceiptFontsLoaded() {
    if (!document.getElementById(FONTS_LINK_ID)) {
        const preconnect = document.createElement('link');
        preconnect.rel = 'preconnect';
        preconnect.href = 'https://fonts.googleapis.com';
        document.head.appendChild(preconnect);

        const link = document.createElement('link');
        link.id = FONTS_LINK_ID;
        link.rel = 'stylesheet';
        link.href = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&display=swap';
        document.head.appendChild(link);
    }

    const specimens = [
        '700 24px Inter', '600 15px Inter', '500 14px Inter', '400 14px Inter',
        '600 20px "IBM Plex Mono"', '500 13px "IBM Plex Mono"', '400 11px "IBM Plex Mono"',
    ];

    const loadAll = Promise.all(specimens.map((s) => document.fonts.load(s).catch(() => null)))
        .then(() => document.fonts.ready);

    // Fonts should load in well under a second off a warm CDN cache; if
    // something stalls (offline, blocked request) we still render rather
    // than hang the download forever — the fallback stacks above keep the
    // result legible even without the webfonts.
    const timeout = new Promise((resolve) => setTimeout(resolve, 3000));
    return Promise.race([loadAll, timeout]);
}

function deriveDiscountPct(item) {
    if (item.discount_rate !== undefined && item.discount_rate !== null) {
        const stored = Number(item.discount_rate);
        if (Number.isFinite(stored)) return stored;
    }
    const qty = Number(item.qty) || 0;
    const unitPrice = Number(item.unit_price) || 0;
    const netTotal = Number(item.net_total);
    const base = qty * unitPrice;
    if (!base || !Number.isFinite(netTotal)) return 0;
    const pct = (1 - netTotal / base) * 100;
    return pct > 0.05 ? pct : 0;
}

const RECEIPT_LOCALE_MAP = {
    en: 'en-US',
    ru: 'ru-RU',
    et: 'et-EE',
    de: 'de-DE',
    fr: 'fr-FR',
    es: 'es-ES',
};

const RECEIPT_I18N = {
    en: {
        eyebrow: 'VALUON · DIGITAL RECEIPT',
        receipt: 'Receipt',
        unnamedStore: 'Unnamed Store',
        digitalReceipt: 'Digital Receipt',
        taxId: 'TAX ID',
        regSn: 'REG S/N',
        date: 'Date',
        customer: 'Customer',
        payment: 'Payment',
        payments: { card: 'Card', cash: 'Cash', bank_transfer: 'Bank Transfer', transfer: 'Bank Transfer', online: 'Online', other: 'Other' },
        colItem: 'Item',
        colQty: 'Qty',
        colPrice: 'Price',
        colDiscount: 'Discount',
        colTax: 'Tax',
        colTotal: 'Total',
        serviceBadge: 'SERVICE',
        warrantyPrefix: 'Warranty · ',
        workWarrantyPrefix: 'Work warranty · ',
        day: (n) => (n === 1 ? '1 day' : `${n} days`),
        month: (n) => (n === 1 ? '1 month' : `${n} months`),
        subtotal: 'Subtotal',
        discount: 'Discount',
        netAmount: 'Net amount',
        tax: 'Tax',
        grossTotal: 'Gross total',
        saved: (amt) => `You saved ${amt} on this order`,
        scanToVerify: 'Scan to verify',
        scanDesc: 'Cryptographic proof of the total, tax, seller identity and timestamp on this receipt.',
        pending: 'PENDING',
        digitallySigned: 'Digitally signed',
        statusVoided: 'VOIDED',
        statusRefunded: 'REFUNDED',
        statusPartial: 'PARTIAL REFUND',
        footerTitle: 'VALUON DIGITAL RECEIPT SYSTEM',
        footerLine1: 'This document is cryptographically signed by the issuing merchant via Valuon.',
        footerLine2: 'Verification questions — support@valuon.online',
    },
    ru: {
        eyebrow: 'VALUON · ЦИФРОВОЙ ЧЕК',
        receipt: 'Чек',
        unnamedStore: 'Магазин',
        digitalReceipt: 'Цифровой чек',
        taxId: 'ИНН / VAT',
        regSn: 'КАССА S/N',
        date: 'Дата',
        customer: 'Покупатель',
        payment: 'Оплата',
        payments: { card: 'Карта', cash: 'Наличные', bank_transfer: 'Перевод', transfer: 'Перевод', online: 'Онлайн', other: 'Другое' },
        colItem: 'Позиция',
        colQty: 'Кол-во',
        colPrice: 'Цена',
        colDiscount: 'Скидка',
        colTax: 'Налог',
        colTotal: 'Итого',
        serviceBadge: 'УСЛУГА',
        warrantyPrefix: 'Гарантия · ',
        workWarrantyPrefix: 'Гарантия на работы · ',
        day: (n) => {
            const m10 = n % 10, m100 = n % 100;
            if (m10 === 1 && m100 !== 11) return `${n} день`;
            if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return `${n} дня`;
            return `${n} дней`;
        },
        month: (n) => {
            const m10 = n % 10, m100 = n % 100;
            if (m10 === 1 && m100 !== 11) return `${n} месяц`;
            if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return `${n} месяца`;
            return `${n} месяцев`;
        },
        subtotal: 'Подытог',
        discount: 'Скидка',
        netAmount: 'Без налога',
        tax: 'Налог',
        grossTotal: 'Итого',
        saved: (amt) => `Вы сэкономили ${amt} на этом заказе`,
        scanToVerify: 'Сканируйте для проверки',
        scanDesc: 'Криптографическое подтверждение суммы, налога, продавца и времени выдачи чека.',
        pending: 'ОЖИДАНИЕ',
        digitallySigned: 'Подписано ЭЦП',
        statusVoided: 'АННУЛИРОВАН',
        statusRefunded: 'ВОЗВРАТ',
        statusPartial: 'ЧАСТИЧНЫЙ ВОЗВРАТ',
        footerTitle: 'СИСТЕМА ЦИФРОВЫХ ЧЕКОВ VALUON',
        footerLine1: 'Документ подписан криптографическим ключом магазина в инфраструктуре Valuon.',
        footerLine2: 'Вопросы по проверке — support@valuon.online',
    },
    et: {
        eyebrow: 'VALUON · DIGITAALNE TŠEKK',
        receipt: 'Tšekk',
        unnamedStore: 'Nimetu pood',
        digitalReceipt: 'Digitaalne tšekk',
        taxId: 'KMKR / REG',
        regSn: 'KASSA S/N',
        date: 'Kuupäev',
        customer: 'Klient',
        payment: 'Makse',
        payments: { card: 'Kaart', cash: 'Sularaha', bank_transfer: 'Ülekanne', transfer: 'Ülekanne', online: 'Veebimakse', other: 'Muu' },
        colItem: 'Toode',
        colQty: 'Kogus',
        colPrice: 'Hind',
        colDiscount: 'Allah.',
        colTax: 'KM',
        colTotal: 'Kokku',
        serviceBadge: 'TEENUS',
        warrantyPrefix: 'Garantii · ',
        workWarrantyPrefix: 'Töögarantii · ',
        day: (n) => (n === 1 ? '1 päev' : `${n} päeva`),
        month: (n) => (n === 1 ? '1 kuu' : `${n} kuud`),
        subtotal: 'Vahesumma',
        discount: 'Allahindlus',
        netAmount: 'Netosumma',
        tax: 'KM',
        grossTotal: 'Kokku',
        saved: (amt) => `Säästsid sellelt tellimuselt ${amt}`,
        scanToVerify: 'Skaneeri kontrollimiseks',
        scanDesc: 'Krüptograafiline kinnitus tšeki summa, maksu, müüja ja aja kohta.',
        pending: 'OOTEL',
        digitallySigned: 'Digiallkirjastatud',
        statusVoided: 'TÜHISTATUD',
        statusRefunded: 'TAGASTATUD',
        statusPartial: 'OSALINE TAGASTUS',
        footerTitle: 'VALUON DIGITAALNE TŠEKISÜSTEEM',
        footerLine1: 'Dokument on krüptograafiliselt allkirjastatud müüja võtmega Valuon platvormil.',
        footerLine2: 'Küsimused kontrollimise kohta — support@valuon.online',
    },
    de: {
        eyebrow: 'VALUON · DIGITALER BELEG',
        receipt: 'Beleg',
        unnamedStore: 'Unbenannter Shop',
        digitalReceipt: 'Digitaler Beleg',
        taxId: 'UST-ID',
        regSn: 'KASSE S/N',
        date: 'Datum',
        customer: 'Kunde',
        payment: 'Zahlung',
        payments: { card: 'Karte', cash: 'Bar', bank_transfer: 'Überweisung', transfer: 'Überweisung', online: 'Online', other: 'Sonstige' },
        colItem: 'Artikel',
        colQty: 'Menge',
        colPrice: 'Preis',
        colDiscount: 'Rabatt',
        colTax: 'MwSt.',
        colTotal: 'Gesamt',
        serviceBadge: 'SERVICE',
        warrantyPrefix: 'Garantie · ',
        workWarrantyPrefix: 'Arbeitsgarantie · ',
        day: (n) => (n === 1 ? '1 Tag' : `${n} Tage`),
        month: (n) => (n === 1 ? '1 Monat' : `${n} Monate`),
        subtotal: 'Zwischensumme',
        discount: 'Rabatt',
        netAmount: 'Nettobetrag',
        tax: 'MwSt.',
        grossTotal: 'Gesamt',
        saved: (amt) => `Sie haben ${amt} bei dieser Bestellung gespart`,
        scanToVerify: 'Zur Prüfung scannen',
        scanDesc: 'Kryptografischer Nachweis für Betrag, Steuer, Händler und Zeitstempel dieses Belegs.',
        pending: 'AUSSTEHEND',
        digitallySigned: 'Digital signiert',
        statusVoided: 'STORNIERT',
        statusRefunded: 'ERSTATTET',
        statusPartial: 'TEILERSTATTUNG',
        footerTitle: 'VALUON DIGITALES BELEGSYSTEM',
        footerLine1: 'Dieses Dokument wurde kryptografisch mit dem Händlerschlüssel über Valuon signiert.',
        footerLine2: 'Fragen zur Verifizierung — support@valuon.online',
    },
    fr: {
        eyebrow: 'VALUON · REÇU NUMÉRIQUE',
        receipt: 'Reçu',
        unnamedStore: 'Boutique',
        digitalReceipt: 'Reçu numérique',
        taxId: 'TVA / ID',
        regSn: 'CAISSE S/N',
        date: 'Date',
        customer: 'Client',
        payment: 'Paiement',
        payments: { card: 'Carte', cash: 'Espèces', bank_transfer: 'Virement', transfer: 'Virement', online: 'En ligne', other: 'Autre' },
        colItem: 'Article',
        colQty: 'Qté',
        colPrice: 'Prix',
        colDiscount: 'Remise',
        colTax: 'TVA',
        colTotal: 'Total',
        serviceBadge: 'SERVICE',
        warrantyPrefix: 'Garantie · ',
        workWarrantyPrefix: 'Garantie main-d\'œuvre · ',
        day: (n) => (n === 1 ? '1 jour' : `${n} jours`),
        month: (n) => `${n} mois`,
        subtotal: 'Sous-total',
        discount: 'Remise',
        netAmount: 'Montant HT',
        tax: 'TVA',
        grossTotal: 'Total TTC',
        saved: (amt) => `Vous avez économisé ${amt} sur cette commande`,
        scanToVerify: 'Scanner pour vérifier',
        scanDesc: 'Preuve cryptographique du montant, de la taxe, du vendeur et de l\'horodatage de ce reçu.',
        pending: 'EN ATTENTE',
        digitallySigned: 'Signé numériquement',
        statusVoided: 'ANNULÉ',
        statusRefunded: 'REMBOURSÉ',
        statusPartial: 'REMB. PARTIEL',
        footerTitle: 'SYSTÈME DE REÇUS NUMÉRIQUES VALUON',
        footerLine1: 'Ce document est signé cryptographiquement par le commerçant via Valuon.',
        footerLine2: 'Questions de vérification — support@valuon.online',
    },
    es: {
        eyebrow: 'VALUON · RECIBO DIGITAL',
        receipt: 'Recibo',
        unnamedStore: 'Tienda',
        digitalReceipt: 'Recibo digital',
        taxId: 'NIF / IVA',
        regSn: 'CAJA S/N',
        date: 'Fecha',
        customer: 'Cliente',
        payment: 'Pago',
        payments: { card: 'Tarjeta', cash: 'Efectivo', bank_transfer: 'Transferencia', transfer: 'Transferencia', online: 'Online', other: 'Otro' },
        colItem: 'Artículo',
        colQty: 'Cant.',
        colPrice: 'Precio',
        colDiscount: 'Dto.',
        colTax: 'IVA',
        colTotal: 'Total',
        serviceBadge: 'SERVICIO',
        warrantyPrefix: 'Garantía · ',
        workWarrantyPrefix: 'Garantía de trabajo · ',
        day: (n) => (n === 1 ? '1 día' : `${n} días`),
        month: (n) => (n === 1 ? '1 mes' : `${n} meses`),
        subtotal: 'Subtotal',
        discount: 'Descuento',
        netAmount: 'Importe neto',
        tax: 'IVA',
        grossTotal: 'Total',
        saved: (amt) => `Ahorraste ${amt} en este pedido`,
        scanToVerify: 'Escanear para verificar',
        scanDesc: 'Prueba criptográfica del total, impuestos, vendedor y fecha de emisión de este recibo.',
        pending: 'PENDIENTE',
        digitallySigned: 'Firmado digitalmente',
        statusVoided: 'ANULADO',
        statusRefunded: 'REEMBOLSADO',
        statusPartial: 'REEMB. PARCIAL',
        footerTitle: 'SISTEMA DE RECIBOS DIGITALES VALUON',
        footerLine1: 'Este documento está firmado criptográficamente por el comercio a través de Valuon.',
        footerLine2: 'Consultas de verificación — support@valuon.online',
    },
};

function resolveReceiptLang(explicitLang) {
    const raw = explicitLang
        || (typeof window !== 'undefined' && typeof window.getValuonLang === 'function' ? window.getValuonLang() : '')
        || (typeof document !== 'undefined' ? document.documentElement.lang : '')
        || 'en';
    const code = String(raw).toLowerCase().split(/[-_]/)[0];
    return RECEIPT_I18N[code] ? code : 'en';
}

function getReceiptDict(lang) {
    return RECEIPT_I18N[lang] || RECEIPT_I18N.en;
}

// fiscal_hash is a base64-encoded Ed25519 signature, so it's case-sensitive
// — unlike the placeholder hex string in the original mockup, it must not
// be uppercased (that would silently fold distinct signatures together).
function formatFiscalHashChip(hash, pendingLabel = 'PENDING') {
    if (!hash) return pendingLabel;
    const clean = String(hash).replace(/\s+/g, '').slice(0, 16);
    if (!clean) return pendingLabel;
    return clean.match(/.{1,4}/g).join(' ');
}

// Steps the store-name font size down for long names so the header stays
// compact instead of wrapping to 4-5 lines at the full 33px size.
function titleFontSizeFor(name) {
    const len = String(name || '').length;
    if (len <= 24) return '24px';
    if (len <= 40) return '21px';
    if (len <= 60) return '18px';
    return '16px';
}

function initialsFor(name) {
    const words = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return '—';
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + words[1][0]).toUpperCase();
}

function formatDate(isoString, lang = 'en') {
    if (!isoString) return '—';
    const locale = RECEIPT_LOCALE_MAP[lang] || 'en-US';
    const raw = String(isoString).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        const [y, m, day] = raw.split('-').map(Number);
        const d = new Date(y, m - 1, day);
        if (Number.isNaN(d.getTime())) return '—';
        return d.toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
    }
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return '—';
    const datePart = d.toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
    const timePart = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
    return `${datePart} · ${timePart}`;
}

function formatPayment(method, dict) {
    if (!method) return '—';
    return dict.payments[method] || (method.charAt(0).toUpperCase() + method.slice(1));
}

function moneyFormatter(currency, lang = 'en') {
    return (v) => window.formatCurrency(Number(v) || 0, currency || 'EUR', lang);
}

function buildStatusBadge(receipt, dict) {
    const lc = String(receipt.lifecycle_status || receipt.status || '').toLowerCase();
    if (lc === 'voided' || lc === 'cancelled' || lc === 'refunded') {
        return el('span', {
            display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 10px',
            borderRadius: '999px', background: COLORS.discountBg, border: '1px solid #FECACA',
            color: COLORS.discountText, fontFamily: FONT_MONO, fontSize: '10.5px', fontWeight: '600',
            letterSpacing: '0.04em', textTransform: 'uppercase', whiteSpace: 'nowrap',
        }, { text: lc === 'refunded' ? (dict.statusRefunded || 'REFUNDED') : (dict.statusVoided || 'VOIDED') });
    }
    if (lc === 'partially_refunded') {
        return el('span', {
            display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 10px',
            borderRadius: '999px', background: '#FFFBEB', border: '1px solid #FDE68A',
            color: '#B45309', fontFamily: FONT_MONO, fontSize: '10.5px', fontWeight: '600',
            letterSpacing: '0.04em', textTransform: 'uppercase', whiteSpace: 'nowrap',
        }, { text: dict.statusPartial || 'PARTIAL REFUND' });
    }
    const signed = Boolean(receipt.fiscal_hash);
    return el('span', {
        display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 10px',
        borderRadius: '999px',
        background: signed ? COLORS.accentBg : COLORS.rowBg,
        border: `1px solid ${signed ? COLORS.accentBorder : COLORS.divider}`,
        color: signed ? COLORS.accent : COLORS.secondary,
        fontFamily: FONT_MONO, fontSize: '10.5px', fontWeight: '600',
        letterSpacing: '0.04em', textTransform: 'uppercase', whiteSpace: 'nowrap',
    }, { text: signed ? (dict.digitallySigned || 'Digitally signed') : dict.pending });
}

function buildHeader(receipt, shop, opts, lang, dict) {
    const wrap = el('div', {
        display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start',
        gap: '24px', paddingBottom: '26px', borderBottom: `1px solid ${COLORS.divider}`,
    });

    const left = el('div', { display: 'flex', alignItems: 'flex-start', gap: '16px', minWidth: '0', flex: '1 1 auto' });

    let avatar;
    if (opts.logoDataUrl) {
        avatar = el('img', {
            width: '50px', height: '50px', borderRadius: '12px', border: `1px solid ${COLORS.divider}`,
            objectFit: 'cover', flex: 'none', marginTop: '2px', display: 'block',
        }, { attrs: { src: opts.logoDataUrl, 'data-receipt-logo': '1' } });
    } else {
        avatar = el('div', {
            width: '50px', height: '50px', borderRadius: '12px',
            background: COLORS.text, color: '#FFFFFF', display: 'flex', alignItems: 'center',
            justifyContent: 'center', fontFamily: FONT_SANS, fontWeight: '700', fontSize: '17px',
            letterSpacing: '-0.02em', flex: 'none', marginTop: '2px',
        }, { text: initialsFor(shop.shop_name) });
    }
    left.appendChild(avatar);

    const seller = resolveReceiptSellerDisplay(receipt, shop, { lang });
    const info = el('div', { minWidth: '0', flex: '1 1 auto' });
    const shopName = seller.businessName || dict.unnamedStore;
    info.appendChild(el('h1', {
        fontFamily: FONT_SANS, fontWeight: '700', fontSize: titleFontSizeFor(shopName),
        letterSpacing: '-0.025em', margin: '0 0 6px', lineHeight: '1.15',
        color: COLORS.text, overflowWrap: 'break-word',
    }, { text: shopName }));

    if (seller.showBranchName && seller.branchName) {
        info.appendChild(el('p', {
            margin: '0 0 3px', fontSize: '12.5px', fontWeight: '600', color: COLORS.text, lineHeight: '1.4', overflowWrap: 'break-word',
        }, { text: seller.branchName }));
    }

    const countryName = typeof window.countryName === 'function' ? window.countryName(seller.country, lang) : seller.country;
    const locationLine = [seller.address, countryName].filter(Boolean).join(', ');
    if (locationLine) {
        info.appendChild(el('p', {
            margin: '0 0 3px', fontSize: '12.5px', color: COLORS.secondary, lineHeight: '1.5', overflowWrap: 'break-word',
        }, { text: locationLine }));
    }

    const shopContactParts = [];
    if (seller.phone) {
        const formattedShopPhone = formatPhoneDisplay(seller.phone) || seller.phone;
        shopContactParts.push(formattedShopPhone);
    }
    if (seller.email) {
        shopContactParts.push(String(seller.email).trim());
    }
    if (shopContactParts.length) {
        info.appendChild(el('p', {
            margin: '0 0 3px', fontSize: '12.5px', color: COLORS.secondary, lineHeight: '1.5', overflowWrap: 'break-word',
        }, { text: shopContactParts.join('  ·  ') }));
    }

    const idLine = [];
    if (seller.legacyTaxId) idLine.push(`${dict.taxId} ${seller.legacyTaxId}`);
    if (receipt.pos_serial) idLine.push(`${dict.regSn} ${receipt.pos_serial}`);
    if (idLine.length) {
        info.appendChild(el('p', {
            margin: '7px 0 0', fontFamily: FONT_MONO, fontSize: '11px', color: '#717684',
            letterSpacing: '0.01em', overflowWrap: 'break-word', lineHeight: '1.5',
        }, { text: idLine.join('  ·  ') }));
    }
    left.appendChild(info);
    wrap.appendChild(left);

    const right = el('div', { textAlign: 'right', flex: 'none', minWidth: '0' });
    right.appendChild(el('div', {
        fontFamily: FONT_MONO, fontSize: '10px', fontWeight: '500', letterSpacing: '0.12em',
        color: COLORS.muted, textTransform: 'uppercase',
    }, { text: dict.receipt }));
    const serial = receipt.receipt_number ? `RCP-${receipt.receipt_number}` : `RCP-${String(receipt.id || '').slice(0, 8).toUpperCase()}`;
    right.appendChild(el('div', {
        fontFamily: FONT_MONO, fontSize: '20px', fontWeight: '600', letterSpacing: '-0.02em',
        marginTop: '6px', color: COLORS.text, fontVariantNumeric: 'tabular-nums',
        overflowWrap: 'break-word', maxWidth: '220px',
    }, { text: serial }));
    if (receipt.location_receipt_code) {
        right.appendChild(el('div', {
            fontFamily: FONT_MONO, fontSize: '11.5px', fontWeight: '500',
            color: COLORS.secondary, marginTop: '2px',
        }, { text: String(receipt.location_receipt_code) }));
    }
    wrap.appendChild(right);

    return wrap;
}

function metaCol(label, value, opts = {}) {
    const col = el('div', {
        padding: opts.padding || '18px 20px', minWidth: '0',
        ...(opts.border ? { borderLeft: `1px solid ${COLORS.divider}` } : {}),
    });
    col.appendChild(el('div', {
        fontFamily: FONT_MONO, fontSize: '10px', fontWeight: '500', letterSpacing: '0.1em',
        textTransform: 'uppercase', color: COLORS.muted, marginBottom: '6px',
    }, { text: label }));
    col.appendChild(el('div', {
        fontSize: '13.5px', fontWeight: '500', color: '#111827',
        fontVariantNumeric: 'tabular-nums', overflowWrap: 'break-word', minWidth: '0',
    }, { text: value }));
    return col;
}

function buildTopBlock(receipt, shop, opts, lang, dict) {
    const block = atomic(el('div', {}));

    const eyebrow = el('div', {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        gap: '12px', marginBottom: '26px',
    });
    const eyebrowLeft = el('div', {
        display: 'inline-flex', alignItems: 'center', gap: '8px',
        fontFamily: FONT_MONO, fontSize: '10.5px', fontWeight: '500',
        letterSpacing: '0.12em', color: '#6B7280', textTransform: 'uppercase',
    });
    eyebrowLeft.appendChild(el('span', {
        width: '6px', height: '6px', borderRadius: '50%', background: COLORS.accentDot, flex: 'none',
    }));
    eyebrowLeft.appendChild(el('span', {}, { text: dict.eyebrow }));
    eyebrow.appendChild(eyebrowLeft);
    eyebrow.appendChild(buildStatusBadge(receipt, dict));
    block.appendChild(eyebrow);

    block.appendChild(buildHeader(receipt, shop, opts, lang, dict));

    const grid = el('div', {
        display: 'grid', gridTemplateColumns: '0.9fr 1.35fr 0.75fr',
        borderBottom: `1px solid ${COLORS.divider}`,
    });
    grid.appendChild(metaCol(dict.date, formatDate(receipt.purchase_date, lang), { padding: '18px 20px 18px 0' }));

    const contactLines = getCustomerContactLines(receipt);
    const customerCol = el('div', {
        padding: '18px 20px', minWidth: '0', borderLeft: `1px solid ${COLORS.divider}`,
    });
    customerCol.appendChild(el('div', {
        fontFamily: FONT_MONO, fontSize: '10px', fontWeight: '500', letterSpacing: '0.1em',
        textTransform: 'uppercase', color: COLORS.muted, marginBottom: '6px',
    }, { text: dict.customer }));
    if (contactLines.length === 0) {
        customerCol.appendChild(el('div', {
            fontSize: '13.5px', fontWeight: '500', color: '#111827', overflowWrap: 'break-word', minWidth: '0',
        }, { text: '—' }));
    } else {
        customerCol.appendChild(el('div', {
            fontSize: '13.5px', fontWeight: '500', color: '#111827', overflowWrap: 'break-word', minWidth: '0',
        }, { text: contactLines[0] }));
        if (contactLines[1]) {
            customerCol.appendChild(el('div', {
                fontFamily: FONT_MONO, fontSize: '11.5px', fontWeight: '400', color: '#6B7280',
                marginTop: '3px', overflowWrap: 'break-word', minWidth: '0',
            }, { text: contactLines[1] }));
        }
    }
    grid.appendChild(customerCol);

    grid.appendChild(metaCol(dict.payment, formatPayment(receipt.payment_method, dict), { border: true, padding: '18px 0 18px 20px' }));
    block.appendChild(grid);

    return block;
}

function tableHeaderRow(dict) {
    const cols = [
        [dict.colItem, 'left', true], [dict.colQty, 'right', false], [dict.colPrice, 'right', false], [dict.colDiscount, 'right', false], [dict.colTax, 'right', false], [dict.colTotal, 'right', false],
    ];
    const tr = el('tr', {});
    cols.forEach(([label, align, isItem]) => {
        tr.appendChild(el('th', {
            width: isItem ? '42%' : undefined, textAlign: align, fontFamily: FONT_MONO, fontSize: '10px',
            letterSpacing: '0.1em', textTransform: 'uppercase', color: '#6B7280', fontWeight: '500',
            padding: isItem ? '0 0 11px' : '0 0 11px 10px', whiteSpace: 'nowrap', borderBottom: `1px solid ${COLORS.text}`,
        }, { text: label }));
    });
    return tr;
}

function itemRow(item, isLast, moneyFn, dict) {
    const borderColor = isLast ? COLORS.text : COLORS.dividerLight;
    const tr = atomic(el('tr', {}));

    const nameCell = el('td', {
        padding: '16px 0', borderBottom: `1px solid ${borderColor}`, verticalAlign: 'top',
        maxWidth: '0', width: '42%',
    });
    const isService = item.item_kind === 'service';
    const titleWrap = el('div', {
        fontWeight: '600', fontSize: '14.5px', color: COLORS.text,
        lineHeight: '1.35', overflowWrap: 'break-word', minWidth: '0',
    });
    titleWrap.appendChild(document.createTextNode(item.item_name || '—'));
    if (isService) {
        titleWrap.appendChild(el('span', {
            display: 'inline-block',
            marginLeft: '7px',
            padding: '2px 6px',
            borderRadius: '4px',
            background: '#F3F4F6',
            border: `1px solid ${COLORS.divider}`,
            color: '#374151',
            fontFamily: FONT_MONO,
            fontSize: '9.5px',
            fontWeight: '600',
            letterSpacing: '0.06em',
            verticalAlign: 'middle',
            whiteSpace: 'nowrap',
        }, { text: dict.serviceBadge }));
    }
    nameCell.appendChild(titleWrap);

    const serialStr = typeof item.serial_number === 'string' ? item.serial_number.trim() : '';
    const wDays = Math.trunc(Number(item.warranty_days ?? item.warrantyDays ?? 0) || 0);
    const wMonths = Math.trunc(Number(item.warranty_months ?? item.warrantyMonths ?? 0) || 0);
    if (serialStr || wDays > 0 || wMonths > 0) {
        const chips = el('div', {
            display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '7px',
        });
        if (serialStr) {
            const snChip = el('span', {
                display: 'inline-flex', alignItems: 'center', gap: '5px',
                padding: '3px 7px', borderRadius: '5px', background: COLORS.rowBg,
                border: `1px solid ${COLORS.divider}`, fontFamily: FONT_MONO,
                fontSize: '11px', fontWeight: '500', color: '#374151',
                overflowWrap: 'break-word', maxWidth: '100%',
            });
            snChip.appendChild(el('span', { color: COLORS.muted, fontWeight: '400' }, { text: 'S/N' }));
            snChip.appendChild(document.createTextNode(serialStr));
            chips.appendChild(snChip);
        }
        if (wDays > 0 || wMonths > 0) {
            const wLabel = wDays > 0 ? dict.day(wDays) : dict.month(wMonths);
            const wChip = el('span', {
                display: 'inline-flex', alignItems: 'center', padding: '3px 7px',
                borderRadius: '5px', background: COLORS.warrantyBg,
                border: `1px solid ${COLORS.warrantyBorder}`, fontFamily: FONT_MONO,
                fontSize: '11px', fontWeight: '500', color: COLORS.warrantyText,
            }, { text: `${isService ? dict.workWarrantyPrefix : dict.warrantyPrefix}${wLabel}` });
            chips.appendChild(wChip);
        }
        nameCell.appendChild(chips);
    }
    tr.appendChild(nameCell);

    const numCell = (text, opts = {}) => el('td', {
        padding: '16px 0 16px 10px', borderBottom: `1px solid ${borderColor}`, verticalAlign: 'top',
        textAlign: 'right', whiteSpace: 'nowrap', fontFamily: FONT_MONO, fontSize: '13.5px',
        fontWeight: '500', fontVariantNumeric: 'tabular-nums', color: '#111827', ...opts,
    }, { text });

    tr.appendChild(numCell(String(item.qty ?? '—')));
    tr.appendChild(numCell(moneyFn(item.unit_price)));

    const discountPct = deriveDiscountPct(item);
    const discountCell = el('td', {
        padding: '16px 0 16px 10px', borderBottom: `1px solid ${borderColor}`, verticalAlign: 'top',
        textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums',
    });
    if (discountPct > 0) {
        discountCell.appendChild(el('span', {
            display: 'inline-block', fontFamily: FONT_MONO, fontSize: '11px', fontWeight: '600',
            color: COLORS.discountText, background: COLORS.discountBg, borderRadius: '4px', padding: '2px 6px',
            whiteSpace: 'nowrap',
        }, { text: `−${Math.round(discountPct)}%` }));
    } else {
        discountCell.textContent = '—';
        discountCell.style.color = '#9CA3AF';
        discountCell.style.fontFamily = FONT_MONO;
        discountCell.style.fontSize = '13.5px';
    }
    tr.appendChild(discountCell);

    const vatRate = item.vat_rate;
    tr.appendChild(numCell(vatRate !== undefined && vatRate !== null ? `${Number(vatRate)}%` : '—', { color: '#6B7280' }));
    tr.appendChild(numCell(moneyFn(item.gross_total), { fontWeight: '600', color: COLORS.text }));

    return tr;
}

function buildItemsTable(items, moneyFn, dict) {
    const table = el('table', { width: '100%', borderCollapse: 'collapse', marginTop: '24px' });
    // Marked atomic so a page break can never land inside the header row
    // itself — receipt-generator.js separately crops this band out to
    // repeat it atop continuation pages, and relies on it staying intact.
    const thead = atomic(el('thead', {}));
    thead.appendChild(tableHeaderRow(dict));
    table.appendChild(thead);

    const tbody = el('tbody', {});
    items.forEach((item, i) => tbody.appendChild(itemRow(item, i === items.length - 1, moneyFn, dict)));
    table.appendChild(tbody);

    return table;
}

function buildTotalsBlock(receipt, items, moneyFn, dict) {
    const block = atomic(el('div', { display: 'flex', justifyContent: 'flex-end', marginTop: '22px' }));
    const box = el('div', { width: '310px', display: 'flex', flexDirection: 'column' });

    const row = (label, value, style = {}) => {
        const r = el('div', {
            display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px',
            fontSize: '13px', padding: '5.5px 0', color: COLORS.secondary, ...style,
        });
        r.appendChild(el('span', {}, { text: label }));
        r.appendChild(el('span', {
            fontFamily: FONT_MONO, fontSize: '13.5px', fontWeight: '500',
            fontVariantNumeric: 'tabular-nums', color: style.color || '#111827',
        }, { text: value }));
        return r;
    };

    const netTotal = Number(receipt.net_total) || 0;
    const vatAmount = Number(receipt.vat_amount) || 0;
    const grossTotal = Number(receipt.gross_total) || 0;

    let totalNetDiscount = 0;
    let totalGrossDiscount = 0;
    for (const it of items) {
        const pct = deriveDiscountPct(it);
        if (pct <= 0) continue;
        const baseNet = (Number(it.qty) || 0) * (Number(it.unit_price) || 0);
        const itemNet = Number.isFinite(Number(it.net_total)) ? Number(it.net_total) : baseNet * (1 - pct / 100);
        const itemNetDisc = Math.max(0, baseNet - itemNet);
        const itemVatRate = Number(it.vat_rate) || 0;
        totalNetDiscount += itemNetDisc;
        totalGrossDiscount += itemNetDisc * (1 + itemVatRate / 100);
    }

    if (totalNetDiscount > 0.005) {
        box.appendChild(row(dict.subtotal, moneyFn(netTotal + totalNetDiscount)));
        box.appendChild(row(dict.discount, `−${moneyFn(totalNetDiscount)}`, { color: COLORS.discountText }));
    }
    box.appendChild(row(dict.netAmount, moneyFn(netTotal)));

    const rates = [...new Set(items.map((it) => (it.vat_rate !== undefined && it.vat_rate !== null ? Number(it.vat_rate) : null)).filter((v) => v !== null))].sort((a, b) => a - b);
    const vatLabel = rates.length <= 1 ? `${dict.tax}${rates.length ? ` (${rates[0]}%)` : ''}` : `${dict.tax} (${rates.join('/')}%)`;
    const vatRow = row(vatLabel, moneyFn(vatAmount));
    vatRow.style.flexWrap = 'wrap';
    box.appendChild(vatRow);

    const grossRow = el('div', {
        display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px',
        marginTop: '8px', paddingTop: '12px', borderTop: `1px solid ${COLORS.text}`,
    });
    grossRow.appendChild(el('span', {
        fontFamily: FONT_SANS, fontSize: '13px', fontWeight: '600', color: COLORS.text,
    }, { text: dict.grossTotal }));
    grossRow.appendChild(el('span', {
        fontFamily: FONT_SANS, fontWeight: '700', fontSize: '24px', letterSpacing: '-0.03em',
        fontVariantNumeric: 'tabular-nums', color: COLORS.text, overflowWrap: 'break-word', textAlign: 'right',
    }, { text: moneyFn(grossTotal) }));
    box.appendChild(grossRow);

    block.appendChild(box);

    const wrapper = el('div', {});
    wrapper.appendChild(block);
    if (totalGrossDiscount > 0.005) {
        wrapper.appendChild(el('div', {
            marginTop: '8px', textAlign: 'right', fontSize: '11.5px', fontWeight: '500', color: COLORS.accent,
        }, { text: dict.saved(moneyFn(totalGrossDiscount)) }));
    }
    return wrapper;
}

function buildVerifyBlock(receipt, qrDataUrl, dict) {
    const block = atomic(el('div', {
        marginTop: '30px', padding: '18px 20px', borderRadius: '12px',
        background: COLORS.rowBg, border: `1px solid ${COLORS.divider}`,
        display: 'flex', alignItems: 'center', gap: '18px',
    }));

    if (qrDataUrl) {
        block.appendChild(el('img', {
            width: '84px', height: '84px', border: `1px solid ${COLORS.divider}`, borderRadius: '8px',
            padding: '4px', background: '#FFFFFF', flex: 'none', boxSizing: 'border-box',
        }, { attrs: { src: qrDataUrl } }));
    }

    const sigCol = el('div', { flex: '1 1 auto', minWidth: '0' });
    sigCol.appendChild(el('div', {
        margin: '0 0 4px', fontSize: '13px', fontWeight: '600', color: COLORS.text,
    }, { text: dict.scanToVerify }));
    sigCol.appendChild(el('div', {
        margin: '0 0 10px', fontSize: '11.5px', color: '#6B7280', lineHeight: '1.45', overflowWrap: 'break-word',
    }, { text: dict.scanDesc }));

    const pills = el('div', { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' });
    const sigPill = el('span', {
        display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 9px',
        borderRadius: '6px', background: '#FFFFFF', border: '1px solid #D1D5DB',
        fontFamily: FONT_MONO, fontSize: '11px', fontWeight: '500', color: '#111827',
    });
    sigPill.appendChild(el('span', { color: COLORS.accent, fontWeight: '600' }, { text: 'Ed25519' }));
    sigPill.appendChild(document.createTextNode(formatFiscalHashChip(receipt.fiscal_hash, dict.pending)));
    pills.appendChild(sigPill);

    if (receipt.short_code) {
        pills.appendChild(el('span', {
            fontFamily: FONT_MONO, fontSize: '11px', fontWeight: '500', color: COLORS.secondary,
        }, { text: `valuon.online/r/${receipt.short_code}` }));
    }
    sigCol.appendChild(pills);
    block.appendChild(sigCol);

    return block;
}

function buildWarrantyTermsBlock(terms, dict) {
    const clean = typeof terms === 'string' ? terms.trim() : '';
    if (!clean) return null;
    const block = atomic(el('div', {
        marginTop: '22px',
        padding: '14px 18px',
        borderRadius: '10px',
        background: COLORS.rowBg,
        border: `1px solid ${COLORS.divider}`,
        fontSize: '11.5px',
        lineHeight: '1.55',
        color: COLORS.secondary,
    }));
    const heading = el('div', {
        fontFamily: FONT_MONO,
        fontSize: '9.5px',
        fontWeight: '600',
        letterSpacing: '0.1em',
        textTransform: 'uppercase',
        color: COLORS.muted,
        marginBottom: '5px',
    }, { text: dict.warrantyTermsTitle || 'WARRANTY TERMS' });
    const body = el('div', { whiteSpace: 'pre-wrap' }, { text: clean });
    block.appendChild(heading);
    block.appendChild(body);
    return block;
}

function buildLegalFooterBlock(legalLines) {
    if (!Array.isArray(legalLines) || legalLines.length === 0) return null;
    const block = atomic(el('div', {
        marginTop: '14px', paddingTop: '12px', borderTop: `1px solid ${COLORS.dividerLight}`,
        fontSize: '11px', color: COLORS.secondary, lineHeight: '1.55',
    }));
    legalLines.forEach((line) => {
        block.appendChild(el('div', { overflowWrap: 'break-word' }, { text: line }));
    });
    return block;
}

function buildFooter(dict) {
    const block = atomic(el('div', {
        marginTop: '22px', paddingTop: '14px', borderTop: `1px solid ${COLORS.dividerLight}`,
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '16px', flexWrap: 'wrap',
        fontSize: '11px', color: COLORS.muted, lineHeight: '1.5',
    }));
    block.appendChild(el('span', {
        color: '#374151', fontFamily: FONT_SANS, fontWeight: '600', fontSize: '11px',
    }, { text: dict.footerTitle }));
    block.appendChild(el('span', {}, { text: dict.footerLine2 }));
    return block;
}

/**
 * @param {object} receipt - business_receipts row (+ receipt_items[])
 * @param {object} shop - shop_name/address/tax_id/country/currency/logo_path
 * @param {object} opts - { logoDataUrl, qrDataUrl, lang }
 * @returns {HTMLElement} the card, already appended off-screen to <body>
 */
export function buildReceiptCard(receipt, shop, opts = {}) {
    const lang = resolveReceiptLang(opts.lang);
    const dict = getReceiptDict(lang);
    const safeShop = shop || {};
    const hasLineItems = Array.isArray(receipt.receipt_items) && receipt.receipt_items.length > 0;
    if (!hasLineItems && receipt.items_unloaded === true) {
        const err = new Error('receipt_items_unloaded');
        err.code = 'RECEIPT_ITEMS_UNLOADED';
        throw err;
    }
    const items = hasLineItems
        ? receipt.receipt_items
        : [{ item_name: safeShop.shop_name || dict.digitalReceipt, qty: 1, unit_price: Number(receipt.net_total) || Number(receipt.gross_total) || 0, vat_rate: 0, net_total: Number(receipt.net_total) || 0, gross_total: Number(receipt.gross_total) || 0 }];

    const moneyFn = moneyFormatter(receipt.currency || safeShop.currency || 'EUR', lang);

    const card = el('div', {
        position: 'fixed', top: '0', left: '-10000px', width: `${CARD_WIDTH}px`, boxSizing: 'border-box',
        background: COLORS.cardBg, padding: '0', overflow: 'hidden', color: COLORS.text,
        fontFamily: FONT_SANS, zIndex: '-1',
    }, { attrs: { id: `valuon-receipt-card-${Math.random().toString(36).slice(2, 8)}` } });

    card.appendChild(el('div', {
        height: '4px', width: '100%',
        background: `linear-gradient(90deg, ${COLORS.text} 0%, ${COLORS.text} 72%, ${COLORS.accentDot} 100%)`,
    }));

    const content = el('div', {
        position: 'relative', zIndex: '1', display: 'flex', flexDirection: 'column',
        padding: '44px 48px 40px',
    });
    content.appendChild(buildTopBlock(receipt, safeShop, opts, lang, dict));
    content.appendChild(buildItemsTable(items, moneyFn, dict));
    content.appendChild(buildTotalsBlock(receipt, items, moneyFn, dict));
    const sigVer = Number(receipt?.sig_version ?? 1);
    const resolvedWarrantyTerms = sigVer >= 3
        ? (receipt?.warranty_terms ?? '')
        : (receipt?.warranty_terms ?? safeShop.warranty_terms ?? '');
    const warrantyTermsBlock = buildWarrantyTermsBlock(resolvedWarrantyTerms, dict);
    if (warrantyTermsBlock) content.appendChild(warrantyTermsBlock);
    const sellerForFooter = resolveReceiptSellerDisplay(receipt, safeShop, { lang });
    const legalFooterBlock = buildLegalFooterBlock(sellerForFooter.legalLines);
    content.appendChild(buildVerifyBlock(receipt, opts.qrDataUrl, dict));
    if (legalFooterBlock) content.appendChild(legalFooterBlock);
    content.appendChild(buildFooter(dict));
    card.appendChild(content);

    document.body.appendChild(card);
    return card;
}
