// Lazy-loaded CSV / Excel product catalog importer for Business Panel

import { escapeHtml } from './security.js?v=202701020450';
import { attachModalA11y } from './modal-a11y.js?v=202701020450';
import { normalizeCartCurrency, refreshShopCurrencyFromServer } from './cart-currency-guard.js?v=202701020450';
import { attachWindowFileDrop, haptic } from './ui-effects.js?v=202701020450';
import { buildXlsxBlob } from './xlsx-export.js?v=202701020450';

const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_ROWS = 2000;
const INSERT_BATCH_SIZE = 100;

/**
 * Execute batched catalog inserts and duplicate updates through the atomic
 * server RPC `save_shop_products_batch`, checking `expectedCurrency` under
 * `FOR SHARE` on `public.shops` for EVERY batch.
 * Never silently replaces `expectedCurrency` on mismatch.
 */
export async function runCurrencyCheckedCatalogImportBatches({
    client,
    shopId,
    expectedCurrency,
    inserts = [],
    updates = [],
    batchSize = INSERT_BATCH_SIZE,
    batchIso = new Date().toISOString(),
    onBatchDone = null,
}) {
    const insertedRows = [];
    const updatedMap = new Map();
    const normExpected = normalizeCartCurrency(expectedCurrency);
    if (!normExpected) {
        return {
            ok: false,
            currencyMismatch: true,
            insertedRows,
            updatedMap,
            error: new Error('CURRENCY_MISMATCH'),
        };
    }

    try {
        // 1. Batched inserts
        for (let i = 0; i < inserts.length; i += batchSize) {
            const slice = inserts.slice(i, i + batchSize);
            const chunk = slice.map((it) => ({
                name: it.name,
                item_kind: it.item_kind === 'service' ? 'service' : 'product',
                sku: it.sku,
                price: it.price,
                price_incl_vat: Boolean(it.price_incl_vat),
                vat_rate: it.vat_rate,
                warranty_months: it.warranty_months,
                warranty_days: it.warranty_days || 0,
                category: it.category,
                updated_at: batchIso,
            }));
            const { data, error } = await client.rpc('save_shop_products_batch', {
                p_shop_id: shopId,
                p_expected_currency: normExpected,
                p_inserts: chunk,
                p_updates: [],
            });
            if (error) {
                const isCurr = String(error.message || '').includes('CURRENCY_MISMATCH');
                return { ok: false, currencyMismatch: isCurr, insertedRows, updatedMap, error };
            }
            if (Array.isArray(data?.inserted)) insertedRows.push(...data.inserted);
            onBatchDone?.({ insertedRows, updatedMap });
        }

        // 2. Batched duplicate updates
        for (let i = 0; i < updates.length; i += batchSize) {
            const slice = updates.slice(i, i + batchSize);
            const chunk = slice.map((it) => ({
                id: it.existingId,
                patch: it.updatePatch
                    ? { ...it.updatePatch, updated_at: batchIso }
                    : {
                        name: it.name,
                        item_kind: it.item_kind === 'service' ? 'service' : 'product',
                        sku: it.sku,
                        price: it.price,
                        price_incl_vat: Boolean(it.price_incl_vat),
                        vat_rate: it.vat_rate,
                        warranty_months: it.warranty_months,
                        warranty_days: it.warranty_days || 0,
                        category: it.category,
                        updated_at: batchIso,
                    },
            }));
            const { data, error } = await client.rpc('save_shop_products_batch', {
                p_shop_id: shopId,
                p_expected_currency: normExpected,
                p_inserts: [],
                p_updates: chunk,
            });
            if (error) {
                const isCurr = String(error.message || '').includes('CURRENCY_MISMATCH');
                return { ok: false, currencyMismatch: isCurr, insertedRows, updatedMap, error };
            }
            if (Array.isArray(data?.updated)) {
                for (const row of data.updated) {
                    if (row?.id) updatedMap.set(row.id, row);
                }
            }
            onBatchDone?.({ insertedRows, updatedMap });
        }

        return { ok: true, currencyMismatch: false, insertedRows, updatedMap, error: null };
    } catch (error) {
        const isCurr = String(error?.message || '').includes('CURRENCY_MISMATCH');
        return { ok: false, currencyMismatch: isCurr, insertedRows, updatedMap, error };
    }
}
const UPDATE_CONCURRENCY = 10;
const XLSX_CDN_URL = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
const XLSX_CDN_SRI = 'sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT';

let xlsxLoadPromise = null;

function ensureXlsxLoaded() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    if (xlsxLoadPromise) return xlsxLoadPromise;
    xlsxLoadPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = XLSX_CDN_URL;
        script.integrity = XLSX_CDN_SRI;
        script.crossOrigin = 'anonymous';
        script.async = true;
        script.onload = () => {
            if (window.XLSX) resolve(window.XLSX);
            else {
                xlsxLoadPromise = null;
                reject(new Error('XLSX library failed to initialize'));
            }
        };
        script.onerror = () => {
            xlsxLoadPromise = null;
            reject(new Error('Failed to load Excel parser'));
        };
        document.head.appendChild(script);
    });
    return xlsxLoadPromise;
}

function detectDelimiter(headerLine) {
    let commas = 0;
    let semis = 0;
    let tabs = 0;
    let inQuotes = false;
    for (let i = 0; i < headerLine.length; i++) {
        const ch = headerLine[i];
        if (ch === '"') {
            inQuotes = !inQuotes;
        } else if (!inQuotes) {
            if (ch === ',') commas++;
            else if (ch === ';') semis++;
            else if (ch === '\t') tabs++;
        }
    }
    if (semis >= commas && semis >= tabs && semis > 0) return ';';
    if (tabs > commas && tabs > semis) return '\t';
    return ',';
}

export function parseCsvText(rawText) {
    const text = String(rawText || '').replace(/^\uFEFF/, '');
    if (!text.trim()) return [];
    const firstBreak = text.search(/\r?\n/);
    const firstLine = firstBreak === -1 ? text : text.slice(0, firstBreak);
    const delimiter = detectDelimiter(firstLine);

    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (inQuotes) {
            if (ch === '"') {
                if (text[i + 1] === '"') {
                    field += '"';
                    i++;
                } else {
                    inQuotes = false;
                }
            } else {
                field += ch;
            }
        } else {
            if (ch === '"' && field === '') {
                inQuotes = true;
            } else if (ch === delimiter) {
                row.push(field);
                field = '';
            } else if (ch === '\r') {
                if (text[i + 1] === '\n') i++;
                row.push(field);
                field = '';
                if (row.some((cell) => String(cell).trim() !== '')) rows.push(row);
                row = [];
            } else if (ch === '\n') {
                row.push(field);
                field = '';
                if (row.some((cell) => String(cell).trim() !== '')) rows.push(row);
                row = [];
            } else {
                field += ch;
            }
        }
    }
    row.push(field);
    if (row.some((cell) => String(cell).trim() !== '')) rows.push(row);
    return rows;
}

const HEADER_ALIASES = {
    name: [
        'name', 'title', 'product', 'product_name', 'item', 'item_name', 'goods',
        'название', 'наименование', 'товар', 'позиция', 'название товара', 'наименование товара',
        'bezeichnung', 'artikelname', 'nombre', 'nom', 'nimi',
    ],
    item_kind: [
        'kind', 'item_kind', 'item_type', 'product_type', 'type',
        'тип', 'вид', 'тип позиции',
        'typ', 'tipo', 'tüüp', 'tuup',
    ],
    sku: [
        'sku', 'code', 'article', 'barcode', 'ean', 'upc', 'part_number',
        'артикул', 'код', 'код товара', 'штрихкод', 'штрих-код', 'sku / артикул', 'sku/артикул',
        'artikelnummer', 'código', 'codigo', 'référence', 'reference', 'tootekood',
    ],
    price: [
        'price', 'unit_price', 'cost', 'amount', 'retail_price',
        'цена', 'стоимость', 'цена за шт', 'цена, ед.',
        'preis', 'precio', 'prix', 'hind',
    ],
    price_incl_vat: [
        'price_incl_vat', 'incl_vat', 'incl. vat', 'incl vat', 'with_vat', 'vat_included', 'gross', 'gross_price',
        'с ндс', 'цена с ндс', 'включая ндс', 'ндс включён', 'ндс включен',
        'inkl. mwst.', 'inkl. mwst', 'inkl mwst', 'iva incl.', 'iva incl', 'ttc', 'km-ga', 'km ga',
    ],
    vat_rate: [
        'vat', 'vat_rate', 'vat %', 'vat%', 'tax', 'tax_rate', 'tax %',
        'ндс', 'ндс %', 'ндс%', 'ставка ндс', 'налог', 'налог %',
        'mwst.', 'mwst', 'mwst. %', 'mwst %', 'iva', 'iva %', 'tva', 'tva %', 'km', 'km %',
    ],
    warranty_months: [
        'warranty', 'warranty_months', 'warranty_m', 'warranty (months)', 'warranty months',
        'гарантия', 'гарантия мес', 'гарантия мес.', 'гарантия (мес)', 'гарантия (мес.)', 'срок гарантии',
        'garantie (mon.)', 'garantie monate', 'garantía (meses)', 'garantia (meses)', 'garantie (mois)', 'garantii (kuud)', 'garantii kuud',
    ],
    warranty_days: [
        'warranty_days', 'warranty_d', 'warranty (days)', 'warranty days',
        'гарантия дн', 'гарантия дн.', 'гарантия (дн)', 'гарантия (дн.)', 'гарантия дней',
        'garantii päevad', 'garantii (päevad)', 'garantii paevad', 'garantie tage', 'garantie (tage)', 'garantie jours', 'garantie (jours)', 'garantía días', 'garantía (días)', 'garantia dias',
    ],
    category: [
        'category', 'group', 'device_type',
        'категория', 'группа',
        'kategorie', 'categoría', 'categoria', 'catégorie', 'categorie', 'kategooria',
    ],
};

function normalizeHeader(cell) {
    return String(cell || '')
        .trim()
        .toLowerCase()
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ');
}

function mapColumns(headerRow) {
    const map = {};
    let matchedCount = 0;
    headerRow.forEach((cell, idx) => {
        const norm = normalizeHeader(cell);
        if (!norm) return;
        for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
            if (map[field] !== undefined) continue;
            if (aliases.some((a) => normalizeHeader(a) === norm)) {
                map[field] = idx;
                matchedCount++;
                break;
            }
        }
    });
    return { map, matchedCount };
}

function buildCategoryLookup() {
    const lookup = new Map();
    if (typeof window.deviceTypeList === 'function') {
        ['en', 'ru', 'et', 'de', 'fr', 'es'].forEach((lang) => {
            window.deviceTypeList(lang, { noEmoji: true, kind: 'all' }).forEach(({ value, label }) => {
                lookup.set(String(value).toLowerCase(), value);
                lookup.set(String(label).trim().toLowerCase(), value);
            });
        });
    }
    return lookup;
}

function parseNumberCell(raw) {
    if (raw === null || raw === undefined) return { empty: true, value: 0 };
    if (typeof raw === 'number') {
        return Number.isFinite(raw) ? { empty: false, value: raw } : { empty: false, value: NaN };
    }
    let s = String(raw).trim();
    if (!s) return { empty: true, value: 0 };
    // Strip leading/trailing ISO 4217 currency codes (e.g. "99.90 EUR", "USD 1,200")
    s = s.replace(/^[A-Z]{3}(?=[\s\u00A0\u202F\d€$£₽₴₸¥])/i, '').replace(/(?<=[\s\u00A0\u202F\d€$£₽₴₸¥])[A-Z]{3}$/i, '').trim();
    // Strip spaces (including NBSP), currency symbols, and percent signs
    s = s.replace(/[\s\u00A0\u202F%€$£₽₴₸¥]+/g, '');
    // Handle "1,234.56" vs "1.234,56" vs "1,000" (English thousands) vs "149,90" (EU decimal)
    if (s.includes(',') && s.includes('.')) {
        if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
            s = s.replace(/\./g, '').replace(',', '.');
        } else {
            s = s.replace(/,/g, '');
        }
    } else if (s.includes(',')) {
        if (/^-?\d{1,3}(?:,\d{3})+$/.test(s)) {
            s = s.replace(/,/g, '');
        } else {
            s = s.replace(',', '.');
        }
    }
    const num = Number(s);
    return { empty: false, value: num };
}

function parseBoolCell(raw, fallback = false) {
    if (raw === null || raw === undefined) return fallback;
    if (typeof raw === 'boolean') return raw;
    if (typeof raw === 'number') return raw !== 0;
    const s = String(raw).trim().toLowerCase();
    if (!s) return fallback;
    if (['1', 'true', 'yes', 'y', 'да', 'д', 'ja', 'sí', 'si', 'oui', 'jah', 'incl', 'gross', '+'].includes(s)) return true;
    if (['0', 'false', 'no', 'n', 'нет', 'н', 'nein', 'non', 'ei', 'excl', 'net', '-'].includes(s)) return false;
    return fallback;
}

function parseRowsToCatalogEntries(rawRows, existingProducts, lang, defaultPriceInclVat = false, defaultVatRate = 0) {
    if (!rawRows || rawRows.length === 0) {
        return { error: window.t('catalog_msg_empty') };
    }

    const { map, matchedCount } = mapColumns(rawRows[0]);
    let dataStartIndex = 1;
    let colMap = map;

    if (matchedCount === 0 || colMap.name === undefined) {
        return {
            error: window.t('catalog_msg_headers'),
        };
    }

    const dataRows = rawRows.slice(dataStartIndex);
    if (dataRows.length === 0) {
        return { error: window.t('catalog_msg_no_rows') };
    }
    if (dataRows.length > MAX_ROWS) {
        return {
            error: window.t('catalog_msg_too_many', { n: dataRows.length, max: MAX_ROWS }),
        };
    }

    const categoryLookup = buildCategoryLookup();

    // Index existing products by SKU (preferred) and lowercase Name (preserving all same-name entries)
    const existingBySku = new Map();
    const existingByName = new Map();
    (existingProducts || []).forEach((p) => {
        const skuKey = String(p.sku || '').trim().toLowerCase();
        const nameKey = String(p.name || '').trim().toLowerCase();
        if (skuKey) existingBySku.set(skuKey, p);
        if (nameKey) {
            const list = existingByName.get(nameKey);
            if (list) list.push(p);
            else existingByName.set(nameKey, [p]);
        }
    });

    const seenInFileSku = new Set();
    const seenInFileName = new Set();

    const newItems = [];
    const duplicateItems = [];
    const rowErrors = [];

    dataRows.forEach((cells, i) => {
        const rowNum = i + 2; // 1-based Excel row (row 1 = headers)
        const getCell = (field) => (colMap[field] !== undefined ? cells[colMap[field]] : '');

        const name = String(getCell('name') ?? '').trim().slice(0, 160);
        if (!name) {
            rowErrors.push({
                row: rowNum,
                reason: window.t('catalog_msg_name'),
            });
            return;
        }

        const hasSkuCol = colMap.sku !== undefined;
        const hasPriceCol = colMap.price !== undefined;
        const hasVatCol = colMap.vat_rate !== undefined;
        const hasWarCol = colMap.warranty_months !== undefined;
        const hasWarDaysCol = colMap.warranty_days !== undefined;
        const hasCatCol = colMap.category !== undefined;
        const hasKindCol = colMap.item_kind !== undefined;
        const hasInclVatCol = colMap.price_incl_vat !== undefined;

        const sku = hasSkuCol ? String(getCell('sku') ?? '').trim().slice(0, 64) : '';

        const priceParsed = hasPriceCol ? parseNumberCell(getCell('price')) : { empty: true, value: 0 };
        const priceVal = priceParsed.empty ? 0 : priceParsed.value;
        if (hasPriceCol && (!Number.isFinite(priceVal) || priceVal < 0 || priceVal > 999999999)) {
            rowErrors.push({
                row: rowNum,
                reason: window.t('catalog_msg_price', { n: getCell('price') }),
            });
            return;
        }

        const vatParsed = hasVatCol ? parseNumberCell(getCell('vat_rate')) : { empty: true, value: 0 };
        const fallbackVat = Number.isFinite(Number(defaultVatRate)) && Number(defaultVatRate) >= 0 && Number(defaultVatRate) <= 100
            ? Number(defaultVatRate)
            : 0;
        const vatVal = vatParsed.empty ? fallbackVat : vatParsed.value;
        if (hasVatCol && (!Number.isFinite(vatVal) || vatVal < 0 || vatVal > 100)) {
            rowErrors.push({
                row: rowNum,
                reason: window.t('catalog_msg_vat', { n: getCell('vat_rate') }),
            });
            return;
        }

        const rawWarStr = hasWarCol ? String(getCell('warranty_months') ?? '').trim() : '';
        const rawWarDaysStr = hasWarDaysCol ? String(getCell('warranty_days') ?? '').trim() : '';
        const daysUnitRe = /\s*(?:d|day|days|д|дн|дней|дня|день|t|tag|tage|j|jour|jours|p|päev|päeva)\.?$/i;
        const isDaysCell = /(?:^|\d)\s*(?:d|day|days|д|дн|дней|дня|день|t|tag|tage|j|jour|jours|p|päev|päeva)\.?$/i.test(rawWarStr);
        const cleanWarStr = isDaysCell ? rawWarStr.replace(daysUnitRe, '').trim() : rawWarStr;
        const warParsed = hasWarCol ? parseNumberCell(cleanWarStr) : { empty: true, value: 0 };
        const warIsInt = warParsed.empty || (Number.isFinite(warParsed.value) && Number.isInteger(warParsed.value));
        const warNum = warParsed.empty ? 0 : warParsed.value;
        let warDays = isDaysCell ? warNum : 0;
        let warVal = isDaysCell ? 0 : warNum;
        if (hasWarCol) {
            if (isDaysCell) {
                if (!warIsInt || !Number.isFinite(warDays) || warDays < 0 || warDays > 3650) {
                    rowErrors.push({
                        row: rowNum,
                        reason: window.t('catalog_msg_days', { n: rawWarStr }),
                    });
                    return;
                }
            } else if (!warIsInt || !Number.isFinite(warVal) || warVal < 0 || warVal > 1200) {
                rowErrors.push({
                    row: rowNum,
                    reason: window.t('catalog_msg_months', { n: rawWarStr }),
                });
                return;
            }
        }
        if (hasWarDaysCol && rawWarDaysStr !== '') {
            const cleanDaysStr = rawWarDaysStr.replace(daysUnitRe, '').trim();
            const daysParsed = parseNumberCell(cleanDaysStr);
            const daysIsInt = daysParsed.empty || (Number.isFinite(daysParsed.value) && Number.isInteger(daysParsed.value));
            const daysNum = daysParsed.empty ? 0 : daysParsed.value;
            if (!daysIsInt || !Number.isFinite(daysNum) || daysNum < 0 || daysNum > 3650) {
                rowErrors.push({
                    row: rowNum,
                    reason: window.t('catalog_msg_days', { n: rawWarDaysStr }),
                });
                return;
            }
            if (daysNum > 0) {
                warDays = daysNum;
                warVal = 0;
            }
        }

        const rawCat = hasCatCol ? String(getCell('category') ?? '').trim().toLowerCase() : '';
        const category = rawCat ? (categoryLookup.get(rawCat) || '') : '';

        const rawKind = hasKindCol ? String(getCell('item_kind') ?? '').trim().toLowerCase() : '';
        const SERVICE_KIND_ALIASES = new Set(['service', 'srv', 'услуга', 'услуги', 'teenus', 'dienstleistung', 'dienst', 'prestation', 'servicio', 'servicios']);
        const PRODUCT_KIND_ALIASES = new Set(['product', 'prod', 'item', 'goods', 'товар', 'товары', 'toode', 'produkt', 'artikel', 'produit', 'producto', 'productos']);
        const item_kind = (SERVICE_KIND_ALIASES.has(rawKind) || category.startsWith('svc_'))
            ? 'service'
            : 'product';

        const skuKey = sku.toLowerCase();
        const nameKey = name.toLowerCase();

        // Intra-file deduplication
        if ((skuKey && seenInFileSku.has(skuKey)) || (!skuKey && seenInFileName.has(nameKey))) {
            rowErrors.push({
                row: rowNum,
                reason: window.t('catalog_msg_duplicate', { n: name }),
            });
            return;
        }
        if (skuKey) seenInFileSku.add(skuKey);
        seenInFileName.add(nameKey);

        const price_incl_vat = hasInclVatCol
            ? parseBoolCell(getCell('price_incl_vat'), defaultPriceInclVat)
            : Boolean(defaultPriceInclVat);

        const item = {
            rowNum,
            name,
            item_kind,
            sku,
            price: Math.round(priceVal * 100) / 100,
            price_incl_vat,
            vat_rate: Math.round(vatVal * 100) / 100,
            warranty_months: warVal,
            warranty_days: warDays,
            category,
        };

        let existingMatch = skuKey ? existingBySku.get(skuKey) : null;
        if (!existingMatch) {
            const byNameList = existingByName.get(nameKey) || [];
            // Do not overwrite an existing product that has a different non-empty SKU
            const candidates = byNameList.filter((p) => {
                const existingSkuKey = String(p?.sku || '').trim().toLowerCase();
                return !skuKey || !existingSkuKey || existingSkuKey === skuKey;
            });
            if (candidates.length > 1) {
                const skus = candidates
                    .map((p) => String(p?.sku || '').trim())
                    .filter(Boolean);
                rowErrors.push({
                    row: rowNum,
                    reason: skus.length > 0
                        ? window.t('catalog_msg_ambiguous_name', { n: name, skus: skus.join(', ') })
                        : window.t('catalog_msg_ambiguous_name_nosku', { n: name }),
                });
                return;
            }
            if (candidates.length === 1) {
                existingMatch = candidates[0];
            }
        }
        if (existingMatch) {
            const existingKind = existingMatch.item_kind === 'service' ? 'service' : 'product';
            const existingSku = String(existingMatch.sku || '').trim();
            const existingPrice = Math.round((Number(existingMatch.price) || 0) * 100) / 100;
            const existingInclVat = Boolean(existingMatch.price_incl_vat);
            const existingVat = Math.round((Number(existingMatch.vat_rate) || 0) * 100) / 100;
            const existingWarMonths = Number(existingMatch.warranty_months) || 0;
            const existingWarDays = Number(existingMatch.warranty_days) || 0;
            const existingCategory = String(existingMatch.category || '').trim();

            const updatePatch = { name };
            const clearedFields = [];

            let mergedSku = existingSku;
            if (hasSkuCol) {
                mergedSku = sku;
                updatePatch.sku = sku;
                if (existingSku && !sku) clearedFields.push('sku');
            }

            let mergedPrice = existingPrice;
            if (hasPriceCol) {
                mergedPrice = Math.round(priceVal * 100) / 100;
                updatePatch.price = mergedPrice;
            }

            let mergedInclVat = existingInclVat;
            if (hasInclVatCol) {
                mergedInclVat = parseBoolCell(getCell('price_incl_vat'), existingInclVat);
                updatePatch.price_incl_vat = mergedInclVat;
            }

            let mergedVat = existingVat;
            if (hasVatCol) {
                mergedVat = vatParsed.empty ? 0 : Math.round(vatVal * 100) / 100;
                updatePatch.vat_rate = mergedVat;
                if (existingVat > 0 && mergedVat === 0 && vatParsed.empty) clearedFields.push('vat');
            }

            let mergedWarMonths = existingWarMonths;
            let mergedWarDays = existingWarDays;
            if (hasWarCol) {
                mergedWarMonths = warVal;
                mergedWarDays = warDays;
                updatePatch.warranty_months = warVal;
                updatePatch.warranty_days = warDays;
                if ((existingWarMonths > 0 || existingWarDays > 0) && warVal === 0 && warDays === 0) {
                    clearedFields.push('warranty');
                }
            }

            let mergedCategory = existingCategory;
            if (hasCatCol) {
                mergedCategory = category;
                updatePatch.category = category;
                if (existingCategory && !category) clearedFields.push('category');
            }

            let mergedKind = existingKind;
            if (hasKindCol && rawKind) {
                if (SERVICE_KIND_ALIASES.has(rawKind)) mergedKind = 'service';
                else if (PRODUCT_KIND_ALIASES.has(rawKind)) mergedKind = 'product';
                updatePatch.item_kind = mergedKind;
            } else if (hasCatCol && category.startsWith('svc_') && existingKind !== 'service') {
                mergedKind = 'service';
                updatePatch.item_kind = 'service';
            }

            const kindChange = mergedKind !== existingKind
                ? { from: existingKind, to: mergedKind }
                : null;

            duplicateItems.push({
                rowNum,
                existingId: existingMatch.id,
                name,
                item_kind: mergedKind,
                sku: mergedSku,
                price: mergedPrice,
                price_incl_vat: mergedInclVat,
                vat_rate: mergedVat,
                warranty_months: mergedWarMonths,
                warranty_days: mergedWarDays,
                category: mergedCategory,
                updatePatch,
                clearedFields,
                kindChange,
            });
        } else {
            newItems.push(item);
        }
    });

    return { newItems, duplicateItems, rowErrors };
}

function buildCatalogTemplateData(lang) {
    const l = ['en', 'ru', 'de', 'es', 'fr', 'et'].includes(lang) ? lang : 'en';
    const copy = {
        en: {
            sheet: 'Catalog',
            headers: ['Name', 'Type', 'SKU', 'Price', 'Incl. VAT', 'VAT %', 'Warranty months', 'Warranty days', 'Category'],
            product: 'Product', service: 'Service', yes: 'Yes', no: 'No',
            sampleService: 'iPhone 15 Pro Screen Replacement',
            errTypeTitle: 'Invalid type', errType: 'Choose Product or Service from the list.',
            errVatTitle: 'Invalid value', errVat: 'Choose Yes or No from the list.',
            errCatTitle: 'Invalid category', errCat: 'Choose an available Valuon category from the list.',
        },
        ru: {
            sheet: 'Каталог',
            headers: ['Название', 'Тип', 'SKU', 'Цена', 'Цена с НДС', 'НДС %', 'Гарантия мес.', 'Гарантия дн.', 'Категория'],
            product: 'Товар', service: 'Услуга', yes: 'Да', no: 'Нет',
            sampleService: 'Замена экрана iPhone 15 Pro',
            errTypeTitle: 'Неверный тип', errType: 'Выберите «Товар» или «Услуга» из списка.',
            errVatTitle: 'Неверное значение', errVat: 'Выберите «Да» или «Нет» из списка.',
            errCatTitle: 'Неверная категория', errCat: 'Выберите доступную категорию Valuon из списка.',
        },
        de: {
            sheet: 'Katalog',
            headers: ['Name', 'Typ', 'SKU', 'Preis', 'Inkl. MwSt.', 'MwSt. %', 'Garantie (Mon.)', 'Garantie (Tage)', 'Kategorie'],
            product: 'Produkt', service: 'Dienstleistung', yes: 'Ja', no: 'Nein',
            sampleService: 'iPhone 15 Pro Display-Austausch',
            errTypeTitle: 'Ungültiger Typ', errType: 'Wählen Sie Produkt oder Dienstleistung aus der Liste.',
            errVatTitle: 'Ungültiger Wert', errVat: 'Wählen Sie Ja oder Nein aus der Liste.',
            errCatTitle: 'Ungültige Kategorie', errCat: 'Wählen Sie eine verfügbare Valuon-Kategorie aus der Liste.',
        },
        es: {
            sheet: 'Catálogo',
            headers: ['Nombre', 'Tipo', 'SKU', 'Precio', 'IVA incl.', 'IVA %', 'Garantía (meses)', 'Garantía (días)', 'Categoría'],
            product: 'Producto', service: 'Servicio', yes: 'Sí', no: 'No',
            sampleService: 'Cambio de pantalla iPhone 15 Pro',
            errTypeTitle: 'Tipo no válido', errType: 'Selecciona Producto o Servicio de la lista.',
            errVatTitle: 'Valor no válido', errVat: 'Selecciona Sí o No de la lista.',
            errCatTitle: 'Categoría no válida', errCat: 'Selecciona una categoría disponible de Valuon.',
        },
        fr: {
            sheet: 'Catalogue',
            headers: ['Nom', 'Type', 'SKU', 'Prix', 'TTC', 'TVA %', 'Garantie (mois)', 'Garantie (jours)', 'Catégorie'],
            product: 'Produit', service: 'Service', yes: 'Oui', no: 'Non',
            sampleService: 'Remplacement écran iPhone 15 Pro',
            errTypeTitle: 'Type invalide', errType: 'Choisissez Produit ou Service dans la liste.',
            errVatTitle: 'Valeur invalide', errVat: 'Choisissez Oui ou Non dans la liste.',
            errCatTitle: 'Catégorie invalide', errCat: 'Choisissez une catégorie Valuon disponible.',
        },
        et: {
            sheet: 'Kataloog',
            headers: ['Nimi', 'Tüüp', 'SKU', 'Hind', 'KM-ga', 'KM %', 'Garantii (kuud)', 'Garantii (päevad)', 'Kategooria'],
            product: 'Toode', service: 'Teenus', yes: 'Jah', no: 'Ei',
            sampleService: 'iPhone 15 Pro ekraani vahetus',
            errTypeTitle: 'Vigane tüüp', errType: 'Vali loendist Toode või Teenus.',
            errVatTitle: 'Vigane väärtus', errVat: 'Vali loendist Jah või Ei.',
            errCatTitle: 'Vigane kategooria', errCat: 'Vali loendist saadaval Valuon kategooria.',
        },
    }[l];

    const prodCats = typeof window.deviceTypeList === 'function'
        ? window.deviceTypeList(l, { noEmoji: true, kind: 'product' }).map((x) => x.label)
        : ['Phone', 'Headphones', 'Laptop'];
    const svcCats = typeof window.deviceTypeList === 'function'
        ? window.deviceTypeList(l, { noEmoji: true, kind: 'service' }).map((x) => x.label)
        : ['Tech Repair', 'Other Service'];

    const findCatLabel = (kind, code, fallback) => {
        if (typeof window.deviceTypeList !== 'function') return fallback;
        const found = window.deviceTypeList(l, { noEmoji: true, kind }).find((x) => x.value === code);
        return found ? found.label : fallback;
    };

    const phoneCat = findCatLabel('product', 'phone', prodCats[0] || 'Phone');
    const headphonesCat = findCatLabel('product', 'headphones', prodCats[1] || prodCats[0] || 'Headphones');
    const repairCat = findCatLabel('service', 'svc_repair', svcCats[0] || 'Tech Repair');

    const samples = [
        ['iPhone 16 Pro 256GB', copy.product, 'APL-16P-256', 1199.00, copy.yes, 20, 12, 0, phoneCat],
        ['AirPods Pro 2', copy.product, 'APL-APP2', 249.50, copy.yes, 20, 12, 0, headphonesCat],
        [copy.sampleService, copy.service, 'SVC-SCR-15P', 240.00, copy.yes, 20, 0, 30, repairCat],
    ];

    return { l, copy, prodCats, svcCats, samples };
}

function downloadCatalogTemplate(lang) {
    const { l, copy, prodCats, svcCats, samples } = buildCatalogTemplateData(lang);

    const listRowsCount = Math.max(2, prodCats.length, svcCats.length);
    const listRows = [];
    for (let i = 0; i < listRowsCount; i++) {
        listRows.push([
            i === 0 ? copy.product : (i === 1 ? copy.service : ''),
            i === 0 ? copy.yes : (i === 1 ? copy.no : ''),
            prodCats[i] || '',
            svcCats[i] || '',
        ]);
    }

    const prodEndRow = Math.max(2, prodCats.length + 1);
    const svcEndRow = Math.max(2, svcCats.length + 1);
    const svcLiteral = copy.service.replace(/"/g, '""');

    const blob = buildXlsxBlob([
        {
            name: copy.sheet,
            columns: [
                { header: copy.headers[0], minWidth: 30, maxWidth: 42 },
                { header: copy.headers[1], align: 'center', minWidth: 14, maxWidth: 18 },
                { header: copy.headers[2], minWidth: 16, maxWidth: 22 },
                { header: copy.headers[3], type: 'money', minWidth: 13, maxWidth: 16 },
                { header: copy.headers[4], align: 'center', minWidth: 13, maxWidth: 16 },
                { header: copy.headers[5], type: 'int', minWidth: 10, maxWidth: 14 },
                { header: copy.headers[6], type: 'int', minWidth: 17, maxWidth: 20 },
                { header: copy.headers[7], type: 'int', minWidth: 16, maxWidth: 20 },
                { header: copy.headers[8], minWidth: 24, maxWidth: 32 },
            ],
            rows: samples,
            dataValidations: [
                {
                    sqref: 'B2:B2001',
                    formula1: 'Lists!$A$2:$A$3',
                    errorStyle: 'stop',
                    errorTitle: copy.errTypeTitle,
                    error: copy.errType,
                },
                {
                    sqref: 'E2:E2001',
                    formula1: 'Lists!$B$2:$B$3',
                    errorStyle: 'stop',
                    errorTitle: copy.errVatTitle,
                    error: copy.errVat,
                },
                {
                    sqref: 'I2:I2001',
                    formula1: `IF($B2="${svcLiteral}",Lists!$D$2:$D$${svcEndRow},Lists!$C$2:$C$${prodEndRow})`,
                    errorStyle: 'warning',
                    errorTitle: copy.errCatTitle,
                    error: copy.errCat,
                },
            ],
        },
        {
            name: 'Lists',
            hidden: true,
            autoFilter: false,
            freezeHeader: false,
            columns: [
                { header: 'Type', minWidth: 14 },
                { header: 'YesNo', minWidth: 10 },
                { header: 'ProductCategories', minWidth: 26 },
                { header: 'ServiceCategories', minWidth: 26 },
            ],
            rows: listRows,
        },
    ]);

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = l === 'en' ? 'valuon-catalog-template.xlsx' : `valuon-catalog-template-${l}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadCatalogCsvTemplate(lang) {
    const { l, copy, samples } = buildCatalogTemplateData(lang);
    const sep = l === 'en' ? ',' : ';';
    const formatCell = (v, idx) => (idx === 3 && typeof v === 'number' ? v.toFixed(2) : String(v ?? ''));
    const escapeCell = (s) => (s.includes(sep) || s.includes('"') || s.includes('\n')
        ? `"${s.replace(/"/g, '""')}"`
        : s);
    const csvRows = [
        copy.headers,
        ...samples.map((row) => row.map((cell, idx) => formatCell(cell, idx))),
    ];
    const lines = csvRows.map((r) => r.map(escapeCell).join(sep)).join('\r\n');
    const blob = new Blob(['\uFEFF' + lines], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = l === 'en' ? 'valuon-catalog-template.csv' : `valuon-catalog-template-${l}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let initialized = false;
let controller = null;

export function openCatalogFileImportModal(ctx) {
    const modal = document.getElementById('catalog-file-import-modal');
    if (!modal) return;

    if (!initialized) {
        initialized = true;
        controller = createController(modal);
    }
    controller.open(ctx);
}

function createController(modal) {
    const closeBtn = document.getElementById('close-catalog-file-import');
    const cancelBtn = document.getElementById('cancel-catalog-file-import');
    const confirmBtn = document.getElementById('confirm-catalog-file-import');
    const confirmLabel = document.getElementById('confirm-catalog-file-import-label');
    const dropzone = document.getElementById('catalog-file-dropzone');
    const fileInput = document.getElementById('catalog-file-input');
    const templateBtn = document.getElementById('catalog-download-template-btn');
    const csvTemplateBtn = document.getElementById('catalog-download-csv-template-btn');
    const fileChip = document.getElementById('catalog-file-selected');
    const fileNameEl = document.getElementById('catalog-file-name');
    const fileClearBtn = document.getElementById('catalog-file-clear');
    const progressWrap = document.getElementById('catalog-file-progress');
    const progressLabelEl = document.getElementById('catalog-file-progress-label');
    const progressPctEl = document.getElementById('catalog-file-progress-pct');
    const progressFillEl = document.getElementById('catalog-file-progress-fill');
    const errorBanner = document.getElementById('catalog-file-error');
    const summaryEl = document.getElementById('catalog-file-summary');
    const dupModeWrap = document.getElementById('catalog-file-dup-mode');
    const previewWrap = document.getElementById('catalog-file-preview-wrap');
    const previewBody = document.getElementById('catalog-file-preview-body');
    const errorsWrap = document.getElementById('catalog-file-errors-wrap');
    const errorsList = document.getElementById('catalog-file-errors-list');

    let currentCtx = null;
    let importOpenedCurrency = null;
    let importCurrencyConflict = null;
    let parsedState = null; // { newItems, duplicateItems, rowErrors }
    let duplicateMode = 'skip'; // 'skip' | 'update'
    let previewShownCount = 50;
    let isImporting = false;
    let fileReadSeq = 0;

    const getLang = () => (currentCtx?.getLang ? currentCtx.getLang() : (window.getValuonLang ? window.getValuonLang() : 'en'));
    const getT = () => (currentCtx?.getT ? currentCtx.getT() : (window.businessTranslations?.[getLang()] || {}));

    let clearAnimTimer = null;

    function triggerReveal(el) {
        if (!el) return;
        el.classList.remove('cfi-is-leaving', 'cfi-reveal', 'is-entering');
        void el.offsetWidth;
        el.classList.add('cfi-reveal');
    }

    function setProgress({ visible = false, indeterminate = false, percent = 0, label = '', complete = false } = {}) {
        if (!progressWrap) return;
        if (!visible) {
            progressWrap.classList.add('is-hidden');
            progressWrap.classList.remove('is-indeterminate', 'is-complete');
            if (progressFillEl) progressFillEl.style.width = '0%';
            return;
        }
        const pct = Math.max(0, Math.min(100, Math.round(percent)));
        progressWrap.classList.remove('is-hidden', 'cfi-is-leaving');
        progressWrap.classList.toggle('is-indeterminate', Boolean(indeterminate));
        progressWrap.classList.toggle('is-complete', Boolean(complete));
        progressWrap.setAttribute('aria-valuenow', String(indeterminate ? 0 : pct));
        if (progressLabelEl) {
            progressLabelEl.innerHTML = complete
                ? `<i class="fa-solid fa-circle-check" aria-hidden="true"></i><span>${escapeHtml(label)}</span>`
                : `<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i><span>${escapeHtml(label)}</span>`;
        }
        if (progressPctEl) progressPctEl.textContent = indeterminate ? '' : `${pct}%`;
        if (progressFillEl && !indeterminate) progressFillEl.style.width = `${pct}%`;
    }

    function resetState({ animateDropzone = false } = {}) {
        if (clearAnimTimer) {
            clearTimeout(clearAnimTimer);
            clearAnimTimer = null;
        }
        ++fileReadSeq;
        parsedState = null;
        duplicateMode = 'skip';
        previewShownCount = 50;
        if (fileInput) fileInput.value = '';
        [fileChip, progressWrap, errorBanner, summaryEl, dupModeWrap, previewWrap, errorsWrap].forEach((el) => {
            el?.classList.remove('cfi-is-leaving', 'cfi-reveal', 'is-entering');
        });
        setProgress({ visible: false });
        if (fileChip) fileChip.classList.add('is-hidden');
        if (fileClearBtn) fileClearBtn.disabled = false;
        if (cancelBtn) cancelBtn.disabled = false;
        if (dropzone) {
            dropzone.classList.remove('is-hidden', 'is-dragover', 'is-entering');
            if (animateDropzone) {
                void dropzone.offsetWidth;
                dropzone.classList.add('is-entering');
            }
        }
        if (errorBanner) {
            errorBanner.textContent = '';
            errorBanner.classList.add('is-hidden');
        }
        if (summaryEl) {
            summaryEl.innerHTML = '';
            summaryEl.classList.add('is-hidden');
        }
        if (dupModeWrap) dupModeWrap.classList.add('is-hidden');
        if (previewWrap) previewWrap.classList.add('is-hidden');
        if (previewBody) previewBody.innerHTML = '';
        if (errorsWrap) errorsWrap.classList.add('is-hidden');
        if (errorsList) errorsList.innerHTML = '';
        modal.querySelectorAll('input[name="catalog-dup-mode"]').forEach((r) => {
            r.checked = r.value === 'skip';
        });
        syncConfirmButton();
    }

    function clearFileWithAnimation() {
        if (isImporting) return;
        haptic('light');
        const visibleEls = [fileChip, progressWrap, errorBanner, summaryEl, dupModeWrap, previewWrap, errorsWrap]
            .filter((el) => el && !el.classList.contains('is-hidden'));
        if (visibleEls.length === 0) {
            resetState({ animateDropzone: true });
            return;
        }
        visibleEls.forEach((el) => el.classList.add('cfi-is-leaving'));
        if (clearAnimTimer) clearTimeout(clearAnimTimer);
        clearAnimTimer = setTimeout(() => {
            clearAnimTimer = null;
            resetState({ animateDropzone: true });
        }, 270);
    }

    function showError(msg) {
        if (!errorBanner) return;
        errorBanner.textContent = msg;
        errorBanner.classList.remove('is-hidden');
    }

    function getTargetCount() {
        if (!parsedState) return 0;
        return parsedState.newItems.length + (duplicateMode === 'update' ? parsedState.duplicateItems.length : 0);
    }

    function syncConfirmButton() {
        if (!confirmBtn) return;
        const count = getTargetCount();
        const lang = getLang();
        const t = getT();
        confirmBtn.disabled = isImporting || count === 0;
        if (confirmLabel) {
            if (isImporting) {
                confirmLabel.textContent = t.file_importing || (lang !== 'ru' ? 'Importing...' : 'Импорт...');
            } else if (count > 0) {
                const tpl = t.file_import_confirm_n || (lang !== 'ru' ? 'Import ({n})' : 'Импортировать ({n})');
                confirmLabel.textContent = tpl.replace('{n}', String(count));
            } else {
                confirmLabel.textContent = t.file_import_confirm || (lang !== 'ru' ? 'Import' : 'Импортировать');
            }
        }
    }

    function renderParsedPreview() {
        if (!parsedState) return;
        const lang = getLang();
        const fmtMoney = currentCtx?.fmtMoney || ((v) => String(v));
        const { newItems, duplicateItems, rowErrors } = parsedState;

        if (summaryEl) {
            const pills = [];
            pills.push(`<span class="cfi-pill is-ok"><i class="fa-solid fa-plus"></i> ${escapeHtml(window.t('catalog_msg_new', { n: newItems.length }))}</span>`);
            if (duplicateItems.length > 0) {
                pills.push(`<span class="cfi-pill is-warn"><i class="fa-solid fa-clone"></i> ${escapeHtml(window.t('catalog_msg_duplicates', { n: duplicateItems.length }))}</span>`);
            }
            if (rowErrors.length > 0) {
                pills.push(`<span class="cfi-pill is-err"><i class="fa-solid fa-triangle-exclamation"></i> ${escapeHtml(window.t('catalog_msg_skipped', { n: rowErrors.length }))}</span>`);
            }
            summaryEl.innerHTML = pills.join('');
            summaryEl.classList.remove('is-hidden');
            triggerReveal(summaryEl);
        }

        if (dupModeWrap) {
            const showDup = duplicateItems.length > 0;
            dupModeWrap.classList.toggle('is-hidden', !showDup);
            if (showDup) triggerReveal(dupModeWrap);
        }

        const previewRows = duplicateMode === 'update'
            ? [...newItems, ...duplicateItems]
            : newItems;
        previewShownCount = Math.min(50, previewRows.length);

        if (previewWrap && previewBody) {
            if (previewRows.length > 0) {
                const fieldLabelMap = {
                    sku: window.t('catalog_field_sku') || 'SKU',
                    category: window.t('catalog_field_category') || 'Category',
                    warranty: window.t('catalog_field_warranty') || 'Warranty',
                    vat: window.t('catalog_field_vat') || 'VAT',
                };
                const kindLabel = (k) => (k === 'service'
                    ? (window.t('kind_service') || 'Service')
                    : (window.t('kind_product') || 'Product'));
                const renderRowHtml = (it) => {
                    const isUpd = Boolean(it.existingId);
                    const isSvc = it.item_kind === 'service';
                    const badge = isUpd
                        ? `<span class="cfi-row-badge is-upd">${escapeHtml(window.t('catalog_msg_update'))}</span>`
                        : '';
                    const svcBadge = isSvc
                        ? ` <span class="service-kind-badge">${escapeHtml(window.t('kind_service'))}</span>`
                        : '';
                    const changeBadges = [];
                    if (isUpd && it.kindChange) {
                        const kindTxt = window.t('catalog_msg_kind_change', {
                            from: kindLabel(it.kindChange.from),
                            to: kindLabel(it.kindChange.to),
                        });
                        changeBadges.push(`<span class="cfi-change-tag is-warn">${escapeHtml(kindTxt)}</span>`);
                    }
                    if (isUpd && Array.isArray(it.clearedFields) && it.clearedFields.length > 0) {
                        const fieldsStr = it.clearedFields.map((f) => fieldLabelMap[f] || f).join(', ');
                        const clearedTxt = window.t('catalog_msg_cleared', { fields: fieldsStr });
                        changeBadges.push(`<span class="cfi-change-tag is-clear">${escapeHtml(clearedTxt)}</span>`);
                    }
                    const changesHtml = changeBadges.length > 0
                        ? `<div class="cfi-row-changes">${changeBadges.join('')}</div>`
                        : '';
                    return `<tr>
                        <td class="cfi-td-name">${badge}${escapeHtml(it.name)}${svcBadge}${it.sku ? `<span class="cfi-td-sku">${escapeHtml(it.sku)}</span>` : ''}${changesHtml}</td>
                        <td class="cfi-td-num">${escapeHtml(fmtMoney(it.price))}</td>
                        <td class="cfi-td-num">${it.vat_rate > 0 ? `${it.vat_rate}%` : '—'}</td>
                        <td class="cfi-td-num">${it.warranty_days > 0 ? `${it.warranty_days}${window.t('unit_d')}` : (it.warranty_months > 0 ? `${it.warranty_months}${window.t('unit_m')}` : '—')}</td>
                    </tr>`;
                };
                const renderMoreRowHtml = (remaining) => {
                    if (remaining <= 0) return '';
                    const step = Math.min(100, remaining);
                    const isRu = lang === 'ru';
                    const label = remaining > 100
                        ? (window.t('catalog_preview_show_next', { rem: remaining, step })
                            || (isRu ? `Ещё ${remaining} · Показать следующие ${step}` : `${remaining} more · Show next ${step}`))
                        : (window.t('catalog_preview_show_remaining', { rem: remaining })
                            || (isRu ? `Показать оставшиеся ${remaining}` : `Show remaining ${remaining}`));
                    return `<tr class="cfi-more-row"><td colspan="4" class="cfi-td-more"><button type="button" class="cfi-load-more-btn"><span>${escapeHtml(label)}</span><i class="fa-solid fa-chevron-down" aria-hidden="true"></i></button></td></tr>`;
                };
                const bindMoreBtn = () => {
                    const btn = previewBody.querySelector('.cfi-load-more-btn');
                    btn?.addEventListener('click', () => {
                        haptic('light');
                        previewBody.querySelector('.cfi-more-row')?.remove();
                        const nextSlice = previewRows.slice(previewShownCount, previewShownCount + 100);
                        previewShownCount += nextSlice.length;
                        const remaining = previewRows.length - previewShownCount;
                        previewBody.insertAdjacentHTML('beforeend', nextSlice.map(renderRowHtml).join('') + renderMoreRowHtml(remaining));
                        bindMoreBtn();
                    }, { once: true });
                };
                const initialSlice = previewRows.slice(0, previewShownCount);
                const initialRemaining = previewRows.length - previewShownCount;
                previewBody.innerHTML = initialSlice.map(renderRowHtml).join('') + renderMoreRowHtml(initialRemaining);
                bindMoreBtn();
                previewWrap.classList.remove('is-hidden');
            } else {
                previewWrap.classList.add('is-hidden');
            }
        }

        if (errorsWrap && errorsList) {
            if (rowErrors.length > 0) {
                const slice = rowErrors.slice(0, 30);
                errorsList.innerHTML = slice.map((e) =>
                    `<li><strong>${escapeHtml(window.t('catalog_msg_row', { n: e.row }))}:</strong> ${escapeHtml(e.reason)}</li>`
                ).join('') + (rowErrors.length > 30
                    ? `<li>${escapeHtml(window.t('catalog_msg_more', { n: rowErrors.length - 30 }))}</li>`
                    : '');
                errorsWrap.classList.remove('is-hidden');
            } else {
                errorsWrap.classList.add('is-hidden');
            }
        }

        syncConfirmButton();
    }

    async function handleFile(file) {
        if (!file) return;
        const lang = getLang();
        resetState();
        const seq = ++fileReadSeq;

        if (file.size > MAX_FILE_BYTES) {
            showError(window.t('catalog_msg_size'));
            return;
        }

        const ext = (file.name.split('.').pop() || '').toLowerCase();
        if (!['csv', 'xlsx', 'xls'].includes(ext)) {
            showError(window.t('catalog_msg_format'));
            return;
        }

        if (fileNameEl) fileNameEl.textContent = file.name;
        if (fileChip) {
            fileChip.classList.remove('is-hidden', 'cfi-is-leaving', 'is-entering');
            void fileChip.offsetWidth;
            fileChip.classList.add('is-entering');
        }
        if (dropzone) dropzone.classList.add('is-hidden');
        setProgress({
            visible: true,
            indeterminate: true,
            label: lang === 'ru' ? 'Чтение файла...' : 'Reading file...',
        });

        try {
            let rawRows;
            if (ext === 'csv') {
                const buf = await file.arrayBuffer();
                if (seq !== fileReadSeq) return;
                let text;
                try {
                    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
                } catch (_) {
                    // Inspect high bytes to detect Cyrillic (windows-1251) regardless of UI language
                    const bytes = new Uint8Array(buf);
                    let cyrLower = 0;
                    let highBytes = 0;
                    for (let idx = 0; idx < Math.min(bytes.length, 16384); idx++) {
                        const b = bytes[idx];
                        if (b >= 0x80) {
                            highBytes++;
                            if (b >= 0xE0 && b <= 0xFF) cyrLower++;
                        }
                    }
                    const looksCyrillic = highBytes > 0 && (cyrLower / highBytes) >= 0.45;
                    const fallbackEncoding = looksCyrillic || (highBytes === 0 && lang === 'ru')
                        ? 'windows-1251'
                        : 'windows-1252';
                    text = new TextDecoder(fallbackEncoding).decode(buf);
                }
                rawRows = parseCsvText(text);
            } else {
                const XLSX = await ensureXlsxLoaded();
                if (seq !== fileReadSeq) return;
                const buf = await file.arrayBuffer();
                if (seq !== fileReadSeq) return;
                const wb = XLSX.read(buf, { type: 'array' });
                const firstSheetName = wb.SheetNames[0];
                if (!firstSheetName) {
                    showError(window.t('catalog_msg_sheets'));
                    return;
                }
                const sheet = wb.Sheets[firstSheetName];
                rawRows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' })
                    .filter((r) => Array.isArray(r) && r.some((c) => String(c ?? '').trim() !== ''));
            }

            if (seq !== fileReadSeq) return;
            const existingProducts = currentCtx?.getProducts ? currentCtx.getProducts() : [];
            const defaultPriceInclVat = Boolean(currentCtx?.getDefaultPriceInclVat?.());
            const shopDefaultVat = Number(currentCtx?.getShop?.()?.default_vat_rate) || 0;
            const res = parseRowsToCatalogEntries(rawRows, existingProducts, lang, defaultPriceInclVat, shopDefaultVat);
            if (seq !== fileReadSeq) return;
            setProgress({ visible: false });
            if (res.error) {
                showError(res.error);
                return;
            }
            parsedState = res;
            renderParsedPreview();
            if (previewWrap && !previewWrap.classList.contains('is-hidden')) triggerReveal(previewWrap);
            if (errorsWrap && !errorsWrap.classList.contains('is-hidden')) triggerReveal(errorsWrap);
        } catch (err) {
            if (seq !== fileReadSeq) return;
            setProgress({ visible: false });
            console.error('[catalog-import] parse error:', err);
            showError(window.t('catalog_msg_read'));
        }
    }

    function close() {
        if (modal.classList.contains('is-hidden') || modal.classList.contains('closing')) return;
        if (isImporting) return;
        ++fileReadSeq;
        const catalogModal = document.getElementById('catalog-modal');
        catalogModal?.querySelector('.modal-content')?.classList.remove('is-stacked-behind');
        modal.classList.add('closing');
        setTimeout(() => {
            modal.classList.add('is-hidden');
            modal.classList.remove('closing');
            modal.setAttribute('aria-hidden', 'true');
            if (document.querySelectorAll('.modal-overlay:not(.is-hidden)').length === 0) {
                document.documentElement.classList.remove('modal-open');
            }
        }, 220);
    }

    async function runImport() {
        if (isImporting || !parsedState || !currentCtx) return;
        const shop = currentCtx.getShop?.();
        const client = currentCtx.getClient?.();
        if (!shop || !client) return;

        const lang = getLang();
        const toInsert = parsedState.newItems;
        const toUpdate = duplicateMode === 'update' ? parsedState.duplicateItems : [];
        if (toInsert.length === 0 && toUpdate.length === 0) return;

        isImporting = true;
        if (fileClearBtn) fileClearBtn.disabled = true;
        if (cancelBtn) cancelBtn.disabled = true;
        syncConfirmButton();

        const totalPlanned = toInsert.length + toUpdate.length;
        const updateImportProgress = (doneCount, isDone = false) => {
            const pct = isDone
                ? 100
                : Math.min(96, Math.max(8, Math.round((doneCount / Math.max(1, totalPlanned)) * 100)));
            const lbl = isDone
                ? (lang === 'ru' ? `Готово (${doneCount}/${totalPlanned})` : `Done (${doneCount}/${totalPlanned})`)
                : (lang === 'ru' ? `Импорт ${doneCount} из ${totalPlanned}...` : `Importing ${doneCount} of ${totalPlanned}...`);
            setProgress({ visible: true, indeterminate: false, percent: pct, label: lbl, complete: isDone });
        };
        updateImportProgress(0, false);

        const batchIso = parsedState.importBatchIso || (parsedState.importBatchIso = new Date().toISOString());
        const insertedRows = [];
        const updatedMap = new Map();
        let succeeded = false;

        async function reconcileCommittedInserts(pendingItems) {
            if (!pendingItems.length) return { alreadySaved: [], missing: [] };
            const { data: committed, error: checkErr } = await client
                .from('shop_products')
                .select('*')
                .eq('shop_id', shop.id)
                .eq('updated_at', batchIso);
            if (checkErr || !Array.isArray(committed) || committed.length === 0) {
                return { alreadySaved: [], missing: pendingItems };
            }
            const bySku = new Map();
            const byName = new Map();
            for (const row of committed) {
                const sk = String(row.sku || '').trim().toLowerCase();
                const nk = String(row.name || '').trim().toLowerCase();
                if (sk && !bySku.has(sk)) bySku.set(sk, row);
                if (nk) {
                    const list = byName.get(nk);
                    if (list) list.push(row);
                    else byName.set(nk, [row]);
                }
            }
            const alreadySaved = [];
            const missing = [];
            const usedIds = new Set();
            for (const it of pendingItems) {
                const sk = String(it.sku || '').trim().toLowerCase();
                const nk = String(it.name || '').trim().toLowerCase();
                let match = sk ? bySku.get(sk) : null;
                if (match && usedIds.has(match.id)) match = null;
                if (!match && !sk) {
                    const list = byName.get(nk) || [];
                    match = list.find((r) => !usedIds.has(r.id)) || null;
                }
                if (match) {
                    usedIds.add(match.id);
                    alreadySaved.push(match);
                } else {
                    missing.push(it);
                }
            }
            return { alreadySaved, missing };
        }

        let remainingInserts = toInsert.slice();
        let batchOutcome = null;

        try {
            // If a currency conflict was previously raised, only advance importOpenedCurrency
            // after explicit user confirmation via the confirmation prompt (never silently!).
            if (importCurrencyConflict) {
                const t = currentCtx?.bizT?.() || {};
                const lang = currentCtx?.bizLang?.() || 'en';
                const confirmText = (t.biz_currency_confirm_prices_btn || (lang === 'ru'
                    ? 'Подтвердить цены в {to}'
                    : 'Confirm prices in {to}')).replace('{to}', importCurrencyConflict.toCurrency);
                const detailText = (t.currency_product_form_changed || (lang === 'ru'
                    ? 'Валюта бизнеса изменилась на {to}. Проверьте цены перед сохранением.'
                    : 'Business currency changed to {to}. Review prices before saving.')).replace('{to}', importCurrencyConflict.toCurrency);
                const accepted = typeof window.confirm === 'function'
                    ? window.confirm(`${detailText}\n\n${confirmText}?`)
                    : false;
                if (!accepted) {
                    return;
                }
                importOpenedCurrency = importCurrencyConflict.toCurrency;
                importCurrencyConflict = null;
            }

            const expectedImportCurr = importOpenedCurrency || normalizeCartCurrency(shop.currency) || 'EUR';
            if (parsedState.importNeedsReconcile && remainingInserts.length > 0) {
                const rec = await reconcileCommittedInserts(remainingInserts);
                if (rec.alreadySaved.length > 0) insertedRows.push(...rec.alreadySaved);
                remainingInserts = rec.missing;
            }

            batchOutcome = await runCurrencyCheckedCatalogImportBatches({
                client,
                shopId: shop.id,
                expectedCurrency: expectedImportCurr,
                inserts: remainingInserts,
                updates: toUpdate,
                batchSize: INSERT_BATCH_SIZE,
                batchIso,
                onBatchDone: ({ insertedRows: batchIns, updatedMap: batchUpd }) => {
                    updateImportProgress(insertedRows.length + batchIns.length + batchUpd.size, false);
                },
            });

            if (batchOutcome.insertedRows.length > 0) insertedRows.push(...batchOutcome.insertedRows);
            for (const [id, row] of batchOutcome.updatedMap.entries()) updatedMap.set(id, row);

            if (!batchOutcome.ok) {
                throw batchOutcome.error || new Error('catalog_import_failed');
            }

            currentCtx.onImported?.({ insertedRows, updatedMap });

            const total = insertedRows.length + updatedMap.size;
            updateImportProgress(total, true);
            haptic('success');
            const msg = window.t('catalog_msg_done', { n: insertedRows.length, updated: updatedMap.size });
            window.showToast?.(total > 0 ? msg : (window.t('catalog_msg_nothing')), 'success');
            succeeded = true;
        } catch (err) {
            console.error('[catalog-import] save error:', err);
            const isCurrencyMismatch = Boolean(batchOutcome?.currencyMismatch)
                || String(err?.message || '').includes('CURRENCY_MISMATCH');
            if (parsedState) parsedState.importNeedsReconcile = true;

            let unconfirmedInserts = toInsert.slice(insertedRows.length);
            if (!isCurrencyMismatch && unconfirmedInserts.length > 0) {
                try {
                    const rec = await reconcileCommittedInserts(unconfirmedInserts);
                    if (rec.alreadySaved.length > 0) insertedRows.push(...rec.alreadySaved);
                    unconfirmedInserts = rec.missing;
                } catch (_) { /* keep unconfirmedInserts for next retry */ }
            }

            const remainingUpdates = toUpdate.filter((it) => !updatedMap.has(it.existingId));
            const partialTotal = insertedRows.length + updatedMap.size;

            if (unconfirmedInserts.length === 0 && remainingUpdates.length === 0) {
                currentCtx.onImported?.({ insertedRows, updatedMap });
                const msg = window.t('catalog_msg_done', { n: insertedRows.length, updated: updatedMap.size });
                window.showToast?.(partialTotal > 0 ? msg : (window.t('catalog_msg_nothing')), 'success');
                succeeded = true;
            } else {
                if (partialTotal > 0) {
                    currentCtx.onImported?.({ insertedRows, updatedMap });
                    if (parsedState) {
                        parsedState.newItems = unconfirmedInserts;
                        if (updatedMap.size > 0 && Array.isArray(parsedState.duplicateItems)) {
                            parsedState.duplicateItems = parsedState.duplicateItems.filter((it) => !updatedMap.has(it.existingId));
                        }
                        renderParsedPreview();
                    }
                }
                if (isCurrencyMismatch) {
                    // Never silently overwrite importOpenedCurrency! Record conflict so user must explicitly confirm.
                    const freshRes = await refreshShopCurrencyFromServer(client, shop.id);
                    const freshCurr = freshRes.currency || normalizeCartCurrency(shop.currency) || 'EUR';
                    if (freshRes.currency && shop) {
                        shop.currency = freshRes.currency;
                        window.dispatchEvent(new CustomEvent('business-shop-updated'));
                    }
                    importCurrencyConflict = {
                        fromCurrency: importOpenedCurrency,
                        toCurrency: freshCurr,
                    };
                    const t = currentCtx?.bizT?.() || {};
                    const lang = currentCtx?.bizLang?.() || 'en';
                    const currNotice = (t.currency_product_form_changed || (lang === 'ru'
                        ? 'Валюта бизнеса изменилась на {to}. Проверьте цены перед сохранением.'
                        : 'Business currency changed to {to}. Review prices before saving.')).replace('{to}', freshCurr);
                    const partialPrefix = partialTotal > 0 ? `${window.t('catalog_msg_partial', { n: partialTotal })} ` : '';
                    window.showToast?.(`${partialPrefix}${currNotice}`, 'warning');
                } else {
                    window.showToast?.(
                        partialTotal > 0
                            ? (window.t('catalog_msg_partial', { n: partialTotal }))
                            : (window.t('catalog_msg_failed')),
                        'error'
                    );
                }
            }
        } finally {
            isImporting = false;
            if (fileClearBtn) fileClearBtn.disabled = false;
            if (cancelBtn) cancelBtn.disabled = false;
            if (succeeded) {
                setTimeout(() => close(), 650);
            } else {
                setProgress({ visible: false });
                syncConfirmButton();
            }
        }
    }

    // Event wiring (bound once)
    closeBtn?.addEventListener('click', close);
    cancelBtn?.addEventListener('click', close);
    modal.addEventListener('click', (e) => {
        if (e.target === modal || e.target.classList.contains('modal-backdrop')) close();
    });
    attachModalA11y(modal, { mode: 'hidden', onClose: close });

    templateBtn?.addEventListener('click', () => downloadCatalogTemplate(getLang()));
    csvTemplateBtn?.addEventListener('click', () => downloadCatalogCsvTemplate(getLang()));
    fileClearBtn?.addEventListener('click', clearFileWithAnimation);
    confirmBtn?.addEventListener('click', runImport);

    dropzone?.addEventListener('click', () => fileInput?.click());
    dropzone?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            fileInput?.click();
        }
    });
    dropzone?.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('is-dragover');
    });
    dropzone?.addEventListener('dragleave', () => {
        dropzone.classList.remove('is-dragover');
    });
    dropzone?.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
        const file = e.dataTransfer?.files?.[0];
        if (file) handleFile(file);
    });
    fileInput?.addEventListener('change', () => {
        const file = fileInput.files?.[0];
        if (file) handleFile(file);
    });

    if (!window.__valuonCatalogImportWindowDropBound) {
        window.__valuonCatalogImportWindowDropBound = true;
        attachWindowFileDrop({
            icon: 'fa-solid fa-file-csv',
            getText: () => {
                const lang = getLang();
                const t = getT();
                return {
                    title: t.file_import_window_drop_title || (lang === 'ru'
                        ? 'Отпустите файл каталога здесь'
                        : 'Drop catalog file anywhere'),
                    subtitle: t.file_import_drop_sub || 'CSV, XLSX, XLS — up to 2,000 rows (max 5 MB)',
                };
            },
            shouldHandle: () => !isImporting && !modal.classList.contains('is-hidden') && !modal.classList.contains('closing'),
            onDropFiles: (files) => {
                const file = files?.[0];
                if (file) handleFile(file);
            },
        });
    }

    modal.querySelectorAll('input[name="catalog-dup-mode"]').forEach((radio) => {
        radio.addEventListener('change', () => {
            if (!radio.checked) return;
            duplicateMode = radio.value === 'update' ? 'update' : 'skip';
            renderParsedPreview();
        });
    });

    return {
        open(ctx) {
            currentCtx = ctx;
            importOpenedCurrency = normalizeCartCurrency(ctx?.shop?.currency) || 'EUR';
            importCurrencyConflict = null;
            resetState();
            const catalogModal = document.getElementById('catalog-modal');
            catalogModal?.querySelector('.modal-content')?.classList.add('is-stacked-behind');
            modal.classList.remove('is-hidden');
            modal.setAttribute('aria-hidden', 'false');
            document.documentElement.classList.add('modal-open');
        },
    };
}
