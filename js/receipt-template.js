// Builds the printable receipt card as a real DOM element (mirrors the
// visual design signed off in docs/test.html) so it can be rasterized by
// html2canvas into a pixel-accurate PDF. All user-controlled strings go
// through textContent — never innerHTML — since business owners and buyers
// are in different trust domains (a shop's item/store name ends up
// rendered in a *buyer's* browser when they download their receipt).

import { getCustomerContactLines, formatPhoneDisplay } from './phone-utils.js?v=202612240301';

const FONTS_LINK_ID = 'valuon-receipt-fonts';
const CARD_WIDTH = 800; // css px — the layout units below assume this width

const COLORS = {
    cardBg: '#FAFAF9',
    text: '#15171A',
    muted: '#9A9C9F',
    secondary: '#63666C',
    divider: '#E2E1DC',
    accent: '#0E6B4C',
    accentBg: '#E8F2ED',
    discountText: '#B4552F',
    discountBg: '#FBEEE8',
    rowBg: '#F2F1ED',
};

const FONT_SERIF = "'Fraunces', Georgia, 'Times New Roman', serif";
const FONT_SANS = "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
const FONT_MONO = "'IBM Plex Mono', 'Courier New', monospace";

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
        link.href = 'https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,400;9..144,500;9..144,600;9..144,700&family=Inter:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap';
        document.head.appendChild(link);
    }

    const specimens = [
        '600 33px Fraunces', '500 19px Fraunces', '600 29px Fraunces',
        '400 14px Inter', '500 14px Inter', '600 15px Inter',
        '400 11px "IBM Plex Mono"', '500 11px "IBM Plex Mono"',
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
    if (len <= 24) return '33px';
    if (len <= 40) return '27px';
    if (len <= 60) return '23px';
    return '20px';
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

function crosshair(vSide, hSide) {
    const wrap = el('div', {
        position: 'absolute', [vSide]: '24px', [hSide]: '24px', width: '14px', height: '14px',
    });
    wrap.appendChild(el('div', { position: 'absolute', width: '100%', height: '1px', top: '50%', left: '0', background: COLORS.muted, opacity: '0.55' }));
    wrap.appendChild(el('div', { position: 'absolute', width: '1px', height: '100%', left: '50%', top: '0', background: COLORS.muted, opacity: '0.55' }));
    return wrap;
}

function buildHeader(receipt, shop, opts, lang, dict) {
    const wrap = el('div', { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '24px', marginBottom: '34px' });

    const left = el('div', { display: 'flex', alignItems: 'flex-start', gap: '18px', minWidth: '0', flex: '1 1 auto' });

    let avatar;
    if (opts.logoDataUrl) {
        avatar = el('img', {
            width: '58px', height: '58px', borderRadius: '10px', border: `1px solid ${COLORS.text}`,
            objectFit: 'cover', flex: 'none', marginTop: '2px',
        }, { attrs: { src: opts.logoDataUrl } });
    } else {
        avatar = el('div', {
            width: '58px', height: '58px', borderRadius: '10px', border: `1px solid ${COLORS.text}`,
            background: COLORS.accentBg, color: COLORS.accent, display: 'flex', alignItems: 'center',
            justifyContent: 'center', fontFamily: FONT_SERIF, fontWeight: '500', fontSize: '19px',
            flex: 'none', marginTop: '2px',
        }, { text: initialsFor(shop.shop_name) });
    }
    left.appendChild(avatar);

    const info = el('div', { minWidth: '0', flex: '1 1 auto' });
    const shopName = shop.shop_name || dict.unnamedStore;
    info.appendChild(el('h1', {
        fontFamily: FONT_SERIF, fontWeight: '600', fontSize: titleFontSizeFor(shopName), letterSpacing: '-0.01em',
        margin: '0 0 10px', lineHeight: '1.15', overflowWrap: 'break-word',
    }, { text: shopName }));

    const countryName = typeof window.countryName === 'function' ? window.countryName(shop.country, lang) : shop.country;
    const locationLine = [shop.address, countryName].filter(Boolean).join(', ');
    if (locationLine) {
        info.appendChild(el('p', {
            margin: '0 0 4px', fontSize: '13.5px', color: COLORS.secondary, lineHeight: '1.5', overflowWrap: 'break-word',
        }, { text: locationLine }));
    }

    const shopContactParts = [];
    if (shop.contact_phone) {
        const formattedShopPhone = formatPhoneDisplay(shop.contact_phone) || shop.contact_phone;
        shopContactParts.push(formattedShopPhone);
    }
    if (shop.contact_email) {
        shopContactParts.push(String(shop.contact_email).trim());
    }
    if (shopContactParts.length) {
        info.appendChild(el('p', {
            margin: '0 0 4px', fontSize: '12.5px', color: COLORS.secondary, lineHeight: '1.45', overflowWrap: 'break-word',
        }, { text: shopContactParts.join('   ·   ') }));
    }

    const idLine = [];
    if (shop.tax_id) idLine.push(`${dict.taxId} ${shop.tax_id}`);
    if (receipt.pos_serial) idLine.push(`${dict.regSn} ${receipt.pos_serial}`);
    if (idLine.length) {
        info.appendChild(el('p', {
            margin: '10px 0 0', fontFamily: FONT_MONO, fontSize: '11px', color: COLORS.muted,
            letterSpacing: '0.02em', overflowWrap: 'break-word', lineHeight: '1.6',
        }, { text: idLine.join('   ·   ') }));
    }
    left.appendChild(info);
    wrap.appendChild(left);

    const right = el('div', { textAlign: 'right', flex: 'none', minWidth: '0' });
    right.appendChild(el('div', {
        fontFamily: FONT_MONO, fontSize: '10px', letterSpacing: '0.14em', color: COLORS.muted, textTransform: 'uppercase',
    }, { text: dict.receipt }));
    const serial = receipt.receipt_number ? `RCP-${receipt.receipt_number}` : `RCP-${String(receipt.id || '').slice(0, 8).toUpperCase()}`;
    right.appendChild(el('div', {
        fontFamily: FONT_MONO, fontSize: '22px', fontWeight: '500', marginTop: '8px', color: COLORS.text,
        overflowWrap: 'break-word', maxWidth: '220px',
    }, { text: serial }));
    wrap.appendChild(right);

    return wrap;
}

function metaCol(label, value, opts = {}) {
    const col = el('div', { padding: opts.padding || '0 20px', minWidth: '0', ...(opts.border ? { borderLeft: `1px solid ${COLORS.divider}` } : {}) });
    col.appendChild(el('div', {
        fontFamily: FONT_MONO, fontSize: '10px', letterSpacing: '0.12em', textTransform: 'uppercase',
        color: COLORS.muted, marginBottom: '7px',
    }, { text: label }));
    col.appendChild(el('div', {
        fontSize: '14.5px', fontWeight: '500', overflowWrap: 'break-word', minWidth: '0',
    }, { text: value }));
    return col;
}

function buildTopBlock(receipt, shop, opts, lang, dict) {
    const block = atomic(el('div', {}));

    const eyebrow = el('div', {
        display: 'flex', alignItems: 'center', gap: '10px', fontFamily: FONT_MONO, fontSize: '11px',
        letterSpacing: '0.14em', color: COLORS.muted, textTransform: 'uppercase', marginBottom: '40px',
    });
    eyebrow.appendChild(el('span', { width: '6px', height: '6px', borderRadius: '50%', background: COLORS.accent, flex: 'none' }));
    eyebrow.appendChild(el('span', {}, { text: dict.eyebrow }));
    eyebrow.appendChild(el('span', { flex: '1', height: '1px', background: COLORS.divider }));
    block.appendChild(eyebrow);

    block.appendChild(buildHeader(receipt, shop, opts, lang, dict));
    block.appendChild(el('div', { height: '1px', background: COLORS.divider }));

    const grid = el('div', { display: 'flex', padding: '26px 0' });
    grid.appendChild(metaCol(dict.date, formatDate(receipt.purchase_date, lang), { padding: '0 20px 0 0' }));

    const contactLines = getCustomerContactLines(receipt);
    const customerCol = el('div', { padding: '0 20px', minWidth: '0', borderLeft: `1px solid ${COLORS.divider}` });
    customerCol.appendChild(el('div', {
        fontFamily: FONT_MONO, fontSize: '10px', letterSpacing: '0.12em', textTransform: 'uppercase',
        color: COLORS.muted, marginBottom: '7px',
    }, { text: dict.customer }));
    if (contactLines.length === 0) {
        customerCol.appendChild(el('div', {
            fontSize: '14.5px', fontWeight: '500', overflowWrap: 'break-word', minWidth: '0',
        }, { text: '—' }));
    } else {
        customerCol.appendChild(el('div', {
            fontSize: '14.5px', fontWeight: '500', overflowWrap: 'break-word', minWidth: '0',
        }, { text: contactLines[0] }));
        if (contactLines[1]) {
            customerCol.appendChild(el('div', {
                fontFamily: FONT_MONO, fontSize: '12px', fontWeight: '400', color: COLORS.secondary,
                marginTop: '4px', overflowWrap: 'break-word', minWidth: '0',
            }, { text: contactLines[1] }));
        }
    }
    grid.appendChild(customerCol);

    grid.appendChild(metaCol(dict.payment, formatPayment(receipt.payment_method, dict), { border: true, padding: '0 0 0 20px' }));
    grid.style.display = 'grid';
    grid.style.gridTemplateColumns = '0.75fr 1.55fr 0.7fr';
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
            width: isItem ? '36%' : undefined, textAlign: align, fontFamily: FONT_MONO, fontSize: '10px',
            letterSpacing: '0.12em', textTransform: 'uppercase', color: COLORS.muted, fontWeight: '500',
            padding: isItem ? '0 0 14px' : '0 0 14px 8px', whiteSpace: 'nowrap', borderBottom: `1px solid ${COLORS.text}`,
        }, { text: label }));
    });
    return tr;
}

function itemRow(item, isLast, moneyFn, dict) {
    const borderColor = isLast ? COLORS.text : COLORS.divider;
    const tr = atomic(el('tr', {}));

    const nameCell = el('td', { padding: '22px 0', borderBottom: `1px solid ${borderColor}`, verticalAlign: 'top', maxWidth: '0', width: '36%' });
    const isService = item.item_kind === 'service';
    const titleWrap = el('div', {
        fontWeight: '600', fontSize: '15.5px', marginBottom: '5px', overflowWrap: 'break-word', minWidth: '0',
    });
    titleWrap.appendChild(document.createTextNode(item.item_name || '—'));
    if (isService) {
        titleWrap.appendChild(el('span', {
            display: 'inline-block',
            marginLeft: '7px',
            padding: '2px 7px',
            borderRadius: '4px',
            background: '#f3e8ff',
            color: '#6d28d9',
            fontFamily: FONT_MONO,
            fontSize: '9.5px',
            fontWeight: '700',
            letterSpacing: '0.05em',
            verticalAlign: 'middle',
            whiteSpace: 'nowrap',
        }, { text: dict.serviceBadge }));
    }
    nameCell.appendChild(titleWrap);
    const serialStr = typeof item.serial_number === 'string' ? item.serial_number.trim() : '';
    if (serialStr) {
        const snDiv = el('div', {
            fontSize: '11.5px',
            fontFamily: FONT_MONO,
            color: COLORS.secondary,
            marginBottom: '3px',
            overflowWrap: 'break-word',
        });
        snDiv.appendChild(el('span', { color: COLORS.muted }, { text: 'IMEI / S/N: ' }));
        snDiv.appendChild(document.createTextNode(serialStr));
        nameCell.appendChild(snDiv);
    }
    const wDays = Math.trunc(Number(item.warranty_days ?? item.warrantyDays ?? 0) || 0);
    const wMonths = Math.trunc(Number(item.warranty_months ?? item.warrantyMonths ?? 0) || 0);
    if (wDays > 0 || wMonths > 0) {
        const warrantyDiv = el('div', { fontSize: '12px', color: COLORS.secondary, overflowWrap: 'break-word' });
        warrantyDiv.appendChild(el('span', { color: COLORS.muted }, { text: isService ? dict.workWarrantyPrefix : dict.warrantyPrefix }));
        const wLabel = wDays > 0 ? dict.day(wDays) : dict.month(wMonths);
        warrantyDiv.appendChild(document.createTextNode(wLabel));
        nameCell.appendChild(warrantyDiv);
    }
    tr.appendChild(nameCell);

    const numCell = (text, opts = {}) => el('td', {
        padding: '22px 0', borderBottom: `1px solid ${borderColor}`, verticalAlign: 'top', textAlign: 'right',
        whiteSpace: 'nowrap', fontFamily: FONT_MONO, fontSize: '14px', ...opts,
    }, { text });

    tr.appendChild(numCell(String(item.qty ?? '—')));
    tr.appendChild(numCell(moneyFn(item.unit_price)));

    const discountPct = deriveDiscountPct(item);
    const discountCell = el('td', { padding: '22px 0', borderBottom: `1px solid ${borderColor}`, verticalAlign: 'top', textAlign: 'right', whiteSpace: 'nowrap' });
    if (discountPct > 0) {
        discountCell.appendChild(el('span', {
            display: 'inline-block', fontFamily: FONT_MONO, fontSize: '11px', fontWeight: '500',
            color: COLORS.discountText, background: COLORS.discountBg, borderRadius: '4px', padding: '3px 8px',
            whiteSpace: 'nowrap',
        }, { text: `−${Math.round(discountPct)}%` }));
    } else {
        discountCell.textContent = '—';
        discountCell.style.color = COLORS.muted;
        discountCell.style.fontFamily = FONT_MONO;
        discountCell.style.fontSize = '14px';
    }
    tr.appendChild(discountCell);

    const vatRate = item.vat_rate;
    tr.appendChild(numCell(vatRate !== undefined && vatRate !== null ? `${Number(vatRate)}%` : '—'));
    tr.appendChild(numCell(moneyFn(item.gross_total), { fontSize: '14.5px', fontWeight: '600' }));

    return tr;
}

function buildItemsTable(items, moneyFn, dict) {
    const table = el('table', { width: '100%', borderCollapse: 'collapse', marginTop: '6px' });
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
    const block = atomic(el('div', { display: 'flex', justifyContent: 'flex-end', marginTop: '28px' }));
    const box = el('div', { width: '320px', background: COLORS.rowBg, padding: '18px 22px', display: 'flex', flexDirection: 'column' });

    const row = (label, value, style = {}) => {
        const r = el('div', { display: 'flex', justifyContent: 'space-between', gap: '12px', fontSize: '13px', padding: '6px 0', color: COLORS.secondary, ...style });
        r.appendChild(el('span', {}, { text: label }));
        r.appendChild(el('span', {}, { text: value }));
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
        box.appendChild(row(dict.discount, `−${moneyFn(totalNetDiscount)}`, { color: COLORS.discountText, fontWeight: '500' }));
    }
    box.appendChild(row(dict.netAmount, moneyFn(netTotal)));

    const rates = [...new Set(items.map((it) => (it.vat_rate !== undefined && it.vat_rate !== null ? Number(it.vat_rate) : null)).filter((v) => v !== null))].sort((a, b) => a - b);
    const vatLabel = rates.length <= 1 ? `${dict.tax}${rates.length ? ` (${rates[0]}%)` : ''}` : `${dict.tax} (${rates.join('/')}%)`;
    const vatRow = row(vatLabel, moneyFn(vatAmount));
    vatRow.style.flexWrap = 'wrap';
    box.appendChild(vatRow);

    const grossRow = el('div', {
        display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px', marginTop: '12px',
        paddingTop: '16px', borderTop: `1px solid ${COLORS.text}`,
    });
    grossRow.appendChild(el('span', {
        fontFamily: FONT_MONO, fontSize: '11px', letterSpacing: '0.1em', textTransform: 'uppercase', color: COLORS.text,
    }, { text: dict.grossTotal }));
    grossRow.appendChild(el('span', {
        fontFamily: FONT_SERIF, fontWeight: '600', fontSize: '29px', color: COLORS.text, overflowWrap: 'break-word', textAlign: 'right',
    }, { text: moneyFn(grossTotal) }));
    box.appendChild(grossRow);

    block.appendChild(box);

    const wrapper = el('div', {});
    wrapper.appendChild(block);
    if (totalGrossDiscount > 0.005) {
        wrapper.appendChild(el('div', {
            marginTop: '10px', textAlign: 'right', fontSize: '11.5px', color: COLORS.accent,
        }, { text: dict.saved(moneyFn(totalGrossDiscount)) }));
    }
    return wrapper;
}

function buildVerifyBlock(receipt, qrDataUrl, dict) {
    const block = atomic(el('div', {
        marginTop: '48px', padding: '24px', background: COLORS.rowBg, display: 'flex',
        alignItems: 'center', justifyContent: 'space-between', gap: '24px', flexWrap: 'wrap',
    }));

    const left = el('div', { display: 'flex', alignItems: 'center', gap: '18px', minWidth: '0' });
    if (qrDataUrl) {
        left.appendChild(el('img', {
            width: '112px', height: '112px', border: `1px solid ${COLORS.divider}`, borderRadius: '4px',
            padding: '4px', flex: 'none', boxSizing: 'border-box',
        }, { attrs: { src: qrDataUrl } }));
    }
    const textCol = el('div', { minWidth: '0' });
    textCol.appendChild(el('h4', { margin: '0 0 5px', fontSize: '13.5px', fontWeight: '600' }, { text: dict.scanToVerify }));
    textCol.appendChild(el('p', {
        margin: '0', fontSize: '11.5px', color: COLORS.secondary, lineHeight: '1.5', maxWidth: '230px', overflowWrap: 'break-word',
    }, { text: dict.scanDesc }));
    textCol.appendChild(el('div', {
        marginTop: '8px', fontFamily: FONT_MONO, fontSize: '10.5px', color: COLORS.muted, letterSpacing: '0.06em', overflowWrap: 'break-word',
    }, { text: formatFiscalHashChip(receipt.fiscal_hash, dict.pending) }));
    left.appendChild(textCol);
    block.appendChild(left);

    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 120 120');
    Object.assign(svg.style, { width: '100px', height: '100px', display: 'block', flex: 'none' });

    const ringId = `ringPath-${Math.random().toString(36).slice(2, 9)}`;
    const defs = document.createElementNS(ns, 'defs');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('id', ringId);
    path.setAttribute('d', 'M 60,60 m -46,0 a 46,46 0 1,1 92,0 a 46,46 0 1,1 -92,0');
    defs.appendChild(path);
    svg.appendChild(defs);

    const mk = (tag, attrs) => {
        const n = document.createElementNS(ns, tag);
        for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
        return n;
    };
    svg.appendChild(mk('circle', { cx: '60', cy: '60', r: '34', fill: COLORS.accentBg }));
    svg.appendChild(mk('circle', { cx: '60', cy: '60', r: '46', fill: 'none', stroke: COLORS.accent, 'stroke-width': '1', opacity: '0.35' }));
    svg.appendChild(mk('circle', { cx: '60', cy: '60', r: '40', fill: 'none', stroke: COLORS.accent, 'stroke-width': '1', opacity: '0.35' }));

    const text = document.createElementNS(ns, 'text');
    Object.assign(text.style, { fontFamily: FONT_MONO, fontSize: '6.6px', letterSpacing: '0.15em', fill: COLORS.accent, textTransform: 'uppercase' });
    const textPath = document.createElementNS(ns, 'textPath');
    textPath.setAttributeNS('http://www.w3.org/1999/xlink', 'href', `#${ringId}`);
    textPath.setAttribute('href', `#${ringId}`);
    textPath.setAttribute('startOffset', '0%');
    textPath.textContent = 'ED25519 SIGNED · VERIFIED · ED25519 SIGNED · VERIFIED · ';
    text.appendChild(textPath);
    svg.appendChild(text);

    svg.appendChild(mk('path', { d: 'M46 61 L56 71 L76 49', stroke: COLORS.accent, fill: 'none', 'stroke-width': '2.4', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));

    const svgWrap = el('div', { position: 'relative', width: '100px', height: '100px', flex: 'none' });
    svgWrap.appendChild(svg);
    block.appendChild(svgWrap);

    return block;
}

function buildWarrantyTermsBlock(terms, dict) {
    const clean = typeof terms === 'string' ? terms.trim() : '';
    if (!clean) return null;
    const block = atomic(el('div', {
        marginTop: '24px',
        padding: '14px 18px',
        borderRadius: '10px',
        background: '#f8fafc',
        border: `1px solid ${COLORS.divider}`,
        fontSize: '11.5px',
        lineHeight: '1.55',
        color: COLORS.secondary,
    }));
    const heading = el('div', {
        fontFamily: FONT_MONO,
        fontSize: '9.5px',
        fontWeight: '700',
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

function buildFooter(dict) {
    const block = atomic(el('div', {
        marginTop: '36px', paddingTop: '20px', borderTop: `1px solid ${COLORS.divider}`, textAlign: 'center',
        fontSize: '10.5px', color: COLORS.muted, lineHeight: '1.6',
    }));
    const strong = el('strong', {
        color: COLORS.secondary, fontFamily: FONT_MONO, fontSize: '10px', letterSpacing: '0.1em',
    }, { text: dict.footerTitle });
    block.appendChild(strong);
    block.appendChild(document.createElement('br'));
    block.appendChild(document.createTextNode(dict.footerLine1));
    block.appendChild(document.createElement('br'));
    block.appendChild(document.createTextNode(dict.footerLine2));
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
    const items = Array.isArray(receipt.receipt_items) && receipt.receipt_items.length > 0
        ? receipt.receipt_items
        : [{ item_name: safeShop.shop_name || dict.digitalReceipt, qty: 1, unit_price: Number(receipt.net_total) || Number(receipt.gross_total) || 0, vat_rate: 0, net_total: Number(receipt.net_total) || 0, gross_total: Number(receipt.gross_total) || 0 }];

    const moneyFn = moneyFormatter(receipt.currency || safeShop.currency || 'EUR', lang);

    const card = el('div', {
        position: 'fixed', top: '0', left: '-10000px', width: `${CARD_WIDTH}px`, boxSizing: 'border-box',
        background: COLORS.cardBg, padding: '64px 68px 52px', overflow: 'hidden', color: COLORS.text,
        fontFamily: FONT_SANS, zIndex: '-1',
    }, { attrs: { id: `valuon-receipt-card-${Math.random().toString(36).slice(2, 8)}` } });

    card.appendChild(crosshair('top', 'left'));
    card.appendChild(crosshair('top', 'right'));
    card.appendChild(crosshair('bottom', 'left'));
    card.appendChild(crosshair('bottom', 'right'));

    const watermark = el('div', {
        position: 'absolute', inset: '0', zIndex: '0', display: 'flex', alignItems: 'center',
        justifyContent: 'center', pointerEvents: 'none', overflow: 'hidden',
    });
    watermark.appendChild(el('span', {
        fontFamily: FONT_MONO, fontSize: '13px', letterSpacing: '0.5em', color: COLORS.text, opacity: '0.025',
        whiteSpace: 'nowrap', transform: 'rotate(-32deg)',
    }, { text: 'VALUON · SIGNED & VERIFIED   VALUON · SIGNED & VERIFIED   VALUON · SIGNED & VERIFIED' }));
    card.appendChild(watermark);

    const content = el('div', { position: 'relative', zIndex: '1', display: 'flex', flexDirection: 'column' });
    content.appendChild(buildTopBlock(receipt, safeShop, opts, lang, dict));
    content.appendChild(buildItemsTable(items, moneyFn, dict));
    content.appendChild(buildTotalsBlock(receipt, items, moneyFn, dict));
    const warrantyTermsBlock = buildWarrantyTermsBlock(safeShop.warranty_terms, dict);
    if (warrantyTermsBlock) content.appendChild(warrantyTermsBlock);
    content.appendChild(buildVerifyBlock(receipt, opts.qrDataUrl, dict));
    content.appendChild(buildFooter(dict));
    card.appendChild(content);

    document.body.appendChild(card);
    return card;
}
