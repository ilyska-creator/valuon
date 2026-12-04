/**
 * Lightweight client-side Receipt OCR for Valuon
 * - Electronic PDFs: instant text-layer extraction via pdfjs-dist (lazy-loaded)
 * - Photos & scanned PDFs: canvas grayscale+contrast preprocessing + Tesseract.js v5 (eng+rus, lazy-loaded)
 * - Zero backend cost, zero third-party data sharing (100% in-browser)
 */

const TESSERACT_CDN = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.esm.min.js';
const PDFJS_CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';
const PDFJS_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';

let tesseractModPromise = null;
let pdfjsModPromise = null;

function loadTesseract() {
    if (!tesseractModPromise) {
        tesseractModPromise = import(TESSERACT_CDN).catch((err) => {
            tesseractModPromise = null;
            throw err;
        });
    }
    return tesseractModPromise;
}

function loadPdfJs() {
    if (!pdfjsModPromise) {
        pdfjsModPromise = import(PDFJS_CDN)
            .then((mod) => {
                if (mod.GlobalWorkerOptions) {
                    mod.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
                }
                return mod;
            })
            .catch((err) => {
                pdfjsModPromise = null;
                throw err;
            });
    }
    return pdfjsModPromise;
}

function checkAborted(signal) {
    if (signal?.aborted) {
        const err = new Error('OCR aborted');
        err.name = 'AbortError';
        throw err;
    }
}

/**
 * Downscale to <= 1400px width, flatten on white, grayscale + contrast stretch
 * to improve Tesseract accuracy and speed on mobile receipt photos.
 */
async function preprocessImageToCanvas(source) {
    let img = source;
    let revokeUrl = null;

    if (source instanceof Blob) {
        revokeUrl = URL.createObjectURL(source);
        img = await new Promise((resolve, reject) => {
            const i = new Image();
            i.onload = () => resolve(i);
            i.onerror = () => reject(new Error('image_decode_failed'));
            i.src = revokeUrl;
        });
    }

    try {
        const origW = img.naturalWidth || img.width;
        const origH = img.naturalHeight || img.height;
        const maxW = 1400;
        const scale = origW > maxW ? (maxW / origW) : 1;
        const w = Math.max(1, Math.round(origW * scale));
        const h = Math.max(1, Math.round(origH * scale));

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);

        const imgData = ctx.getImageData(0, 0, w, h);
        const d = imgData.data;
        const contrast = 1.35;
        const intercept = 128 * (1 - contrast);

        for (let i = 0; i < d.length; i += 4) {
            const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
            const adj = Math.max(0, Math.min(255, gray * contrast + intercept));
            d[i] = d[i + 1] = d[i + 2] = adj;
            d[i + 3] = 255;
        }
        ctx.putImageData(imgData, 0, 0);
        return canvas;
    } finally {
        if (revokeUrl) URL.revokeObjectURL(revokeUrl);
    }
}

async function extractPdfTextOrCanvas(file, signal) {
    const pdfjs = await loadPdfJs();
    checkAborted(signal);
    const buf = await file.arrayBuffer();
    checkAborted(signal);

    const pdf = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
    try {
        const maxPages = Math.min(pdf.numPages, 2);
        const textLines = [];
        for (let p = 1; p <= maxPages; p++) {
            checkAborted(signal);
            const page = await pdf.getPage(p);
            const content = await page.getTextContent();
            let line = '';
            let lastY = null;
            for (const item of content.items) {
                const str = typeof item.str === 'string' ? item.str : '';
                const y = item.transform ? Math.round(item.transform[5]) : null;
                if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
                    if (line.trim()) textLines.push(line.trim());
                    line = str;
                } else {
                    line += (line && str && !line.endsWith(' ') && !str.startsWith(' ') ? ' ' : '') + str;
                }
                if (y !== null) lastY = y;
            }
            if (line.trim()) textLines.push(line.trim());
        }

        const joined = textLines.join('\n').trim();
        if (joined.length >= 20) {
            return { text: joined, canvas: null };
        }

        // Scanned PDF without text layer — render page 1 to canvas for OCR
        const page1 = await pdf.getPage(1);
        const baseVp = page1.getViewport({ scale: 1 });
        const scale = Math.min(2.2, 1400 / Math.max(1, baseVp.width));
        const vp = page1.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page1.render({ canvasContext: ctx, viewport: vp }).promise;
        return { text: '', canvas };
    } finally {
        try { await pdf.destroy(); } catch (_) { /* ignore */ }
    }
}

async function runTesseractOnCanvas(canvas, { signal, onProgress } = {}) {
    const mod = await loadTesseract();
    const createWorker = mod.createWorker || mod.default?.createWorker;
    if (typeof createWorker !== 'function') {
        throw new Error('tesseract_load_failed');
    }
    checkAborted(signal);

    let workerError = null;
    let rejectWorkerErr = null;
    const workerErrPromise = new Promise((_, reject) => {
        rejectWorkerErr = reject;
    });

    const createPromise = createWorker(['eng', 'rus'], 1, {
        errorHandler: (err) => {
            workerError = err instanceof Error ? err : new Error(String(err || 'ocr_worker_error'));
            if (rejectWorkerErr) rejectWorkerErr(workerError);
        },
        logger: (m) => {
            if (signal?.aborted || typeof onProgress !== 'function' || !m) return;
            const p = typeof m.progress === 'number' ? m.progress : 0;
            const st = String(m.status || '');
            if (st === 'loading tesseract core') {
                onProgress(Math.round(10 + p * 10));
            } else if (st === 'initializing tesseract') {
                onProgress(Math.round(20 + p * 5));
            } else if (st === 'loading language traineddata') {
                onProgress(Math.round(25 + p * 15));
            } else if (st === 'initializing api') {
                onProgress(Math.round(40 + p * 5));
            } else if (st === 'recognizing text') {
                onProgress(Math.round(45 + p * 55));
            }
        },
    });

    let timeoutId = null;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('ocr_timeout')), 40000);
    });

    let worker = null;
    const onAbort = () => {
        try { worker?.terminate(); } catch (_) { /* ignore */ }
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    try {
        worker = await Promise.race([createPromise, workerErrPromise, timeoutPromise]);
        checkAborted(signal);
        if (workerError) throw workerError;
        const { data } = await Promise.race([worker.recognize(canvas), workerErrPromise, timeoutPromise]);
        checkAborted(signal);
        return String(data?.text || '');
    } finally {
        clearTimeout(timeoutId);
        if (signal) signal.removeEventListener('abort', onAbort);
        try { await worker?.terminate(); } catch (_) { /* ignore */ }
    }
}

// --- Receipt Text Parser (EN + RU + EU: FR / DE / ES / IT / ET / FI) ---

const MONTH_MAP = {
    // EN / RU / FR / DE / ES / IT / ET
    jan: 1, january: 1, янв: 1, января: 1, janv: 1, janvier: 1, januar: 1, enero: 1, gennaio: 1, jaan: 1, jaanuar: 1,
    feb: 2, february: 2, фев: 2, февраля: 2, fev: 2, fév: 2, fevrier: 2, février: 2, februar: 2, febrero: 2, febbraio: 2, veebr: 2, veebruar: 2,
    mar: 3, march: 3, мар: 3, марта: 3, mars: 3, mär: 3, märz: 3, maerz: 3, marzo: 3, märts: 3, marts: 3,
    apr: 4, april: 4, апр: 4, апреля: 4, avr: 4, avril: 4, abril: 4, aprile: 4, aprill: 4,
    may: 5, май: 5, мая: 5, mai: 5, mayo: 5, maggio: 5,
    jun: 6, june: 6, июн: 6, июня: 6, juin: 6, juni: 6, junio: 6, giugno: 6, juuni: 6,
    jul: 7, july: 7, июл: 7, июля: 7, juil: 7, juillet: 7, juli: 7, julio: 7, luglio: 7, juuli: 7,
    aug: 8, august: 8, авг: 8, августа: 8, aout: 8, août: 8, agosto: 8,
    sep: 9, sept: 9, september: 9, сен: 9, сент: 9, сентября: 9, septembre: 9, septiembre: 9, settembre: 9,
    oct: 10, october: 10, окт: 10, октября: 10, octobre: 10, okt: 10, oktober: 10, octubre: 10, ottobre: 10, oktoober: 10,
    nov: 11, november: 11, ноя: 11, ноября: 11, novembre: 11, noviembre: 11,
    dec: 12, december: 12, дек: 12, декабря: 12, decembre: 12, décembre: 12, déc: 12, dez: 12, dezember: 12, diciembre: 12, dicembre: 12, dets: 12, detsember: 12,
};

function isValidPastDate(y, m, d) {
    if (y < 2015 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return false;
    const today = new Date();
    today.setHours(23, 59, 59, 999);
    return dt <= today;
}

function toIsoDate(y, m, d) {
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function extractDate(text) {
    // 1. YYYY-MM-DD or YYYY.MM.DD or YYYY/MM/DD
    for (const m of text.matchAll(/\b(20\d{2})[-./](0?[1-9]|1[0-2])[-./](0?[1-9]|[12]\d|3[01])\b/g)) {
        const y = +m[1], mo = +m[2], d = +m[3];
        if (isValidPastDate(y, mo, d)) return toIsoDate(y, mo, d);
    }

    // 2. DD.MM.YYYY or DD/MM/YYYY or DD-MM-YYYY (also handles MM/DD/YYYY when second part > 12)
    for (const m of text.matchAll(/\b(0?[1-9]|[12]\d|3[01])[./-](0?[1-9]|[12]\d|3[01])[./-](20\d{2})\b/g)) {
        const a = +m[1], b = +m[2], y = +m[3];
        if (a <= 31 && b <= 12 && isValidPastDate(y, b, a)) return toIsoDate(y, b, a);
        if (a <= 12 && b <= 31 && isValidPastDate(y, a, b)) return toIsoDate(y, a, b);
    }

    // 3. DD.MM.YY or DD/MM/YY
    for (const m of text.matchAll(/\b(0?[1-9]|[12]\d|3[01])[./-](0?[1-9]|1[0-2])[./-](\d{2})\b/g)) {
        const d = +m[1], mo = +m[2], y = 2000 + (+m[3]);
        if (isValidPastDate(y, mo, d)) return toIsoDate(y, mo, d);
    }

    // 4. Textual month: "12 Jan 2026" / "12 янв 2026" / "27 mars 2025" / "15 février 2026"
    for (const m of text.matchAll(/\b(0?[1-9]|[12]\d|3[01])\s+([a-zA-Zа-яА-ЯёЁéèêëàâäîïôöùûüçõÉÈÊËÀÂÄÎÏÔÖÙÛÜÇÕ]{3,12})\.?\s+(20\d{2})\b/g)) {
        const d = +m[1], mo = MONTH_MAP[m[2].toLowerCase()], y = +m[3];
        if (mo && isValidPastDate(y, mo, d)) return toIsoDate(y, mo, d);
    }

    // 5. Month-first textual date: "Nov 27, 2026" / "November 27 2026"
    for (const m of text.matchAll(/\b([a-zA-Zа-яА-ЯёЁéèêëàâäîïôöùûüçõÉÈÊËÀÂÄÎÏÔÖÙÛÜÇÕ]{3,12})\.?\s+(0?[1-9]|[12]\d|3[01]),?\s+(20\d{2})\b/g)) {
        const mo = MONTH_MAP[m[1].toLowerCase()], d = +m[2], y = +m[3];
        if (mo && isValidPastDate(y, mo, d)) return toIsoDate(y, mo, d);
    }

    return '';
}

function extractCurrency(text) {
    // Tier 1: Explicit currency symbols & ISO codes
    const explicitChecks = [
        ['EUR', /(?:€|\bEUR\b|\bEURO\b|\bEUROS\b)/i],
        ['USD', /(?:\$|\bUSD\b)/i],
        ['GBP', /(?:£|\bGBP\b)/i],
        ['RUB', /(?:₽|\bRUB\b|\bRUR\b|\bруб\.?(?:\s|$))/i],
        ['PLN', /(?:\bPLN\b|\bzł\b)/i],
        ['CHF', /\bCHF\b/i],
        ['UAH', /(?:₴|\bUAH\b|\bгрн\.?)/i],
        ['KZT', /(?:₸|\bKZT\b)/i],
        ['SEK', /\bSEK\b/i],
        ['NOK', /\bNOK\b/i],
        ['CZK', /(?:\bCZK\b|\bKč\b)/i],
        ['TRY', /(?:₺|\bTRY\b)/i],
    ];
    for (const [code, re] of explicitChecks) {
        if (re.test(text)) return code;
    }

    // Tier 2: Regional tax/fiscal/country markers when OCR drops or mangles the currency symbol (e.g. "€" -> "C"/"E")
    const regionalChecks = [
        ['EUR', /\b(?:TVA|TTC|SIRET|SIREN|FRANCE|MWST|UST-?ID|DEUTSCHLAND|ÖSTERREICH|KMKR|EESTI|TALLINN|ALV|SUOMI|BTW|NEDERLAND|BELGIQUE|ESPAÑA|ITALIA|PORTUGAL|IRELAND|KASSENBON|JUSTIFICATIF|TICKET\s+DE\s+CAISSE)\b/i],
        ['RUB', /\b(?:ИНН|КПП|ОГРН|ФН|ФД|ФПД|ОФД|КАССОВЫЙ\s+ЧЕК|РОССИЯ)\b/i],
        ['GBP', /\b(?:UNITED\s+KINGDOM|VAT\s*(?:NO|REG)\.?\s*GB)\b/i],
        ['PLN', /\b(?:PARAGON\s+FISKALNY|NIP|POLSKA)\b/i],
        ['UAH', /\b(?:ЄДРПОУ|ФІСКАЛЬНИЙ\s+ЧЕК|УКРАЇНА)\b/i],
        ['CHF', /\b(?:SCHWEIZ|SUISSE|SVIZZERA|MWST-?NR\.?\s*CHE)\b/i],
    ];
    for (const [code, re] of regionalChecks) {
        if (re.test(text)) return code;
    }
    return '';
}

function parseAmountToken(raw) {
    let s = String(raw || '').replace(/[\s\u00A0']/g, '');
    if (s.includes(',') && s.includes('.')) {
        if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
            s = s.replace(/\./g, '').replace(',', '.');
        } else {
            s = s.replace(/,/g, '');
        }
    } else if (s.includes(',')) {
        s = s.replace(',', '.');
    }
    const n = parseFloat(s);
    return Number.isFinite(n) && n > 0 && n < 10000000 ? Math.round(n * 100) / 100 : null;
}

function extractAmountsFromLine(line) {
    const results = [];
    // Matches 123.45, 1 234,50, 1,234.56
    const re = /(?<![\d.,])(\d{1,3}(?:[\s\u00A0.,']\d{3})*[.,]\d{2}|\d+[.,]\d{2})(?!\d)/g;
    for (const m of line.matchAll(re)) {
        const val = parseAmountToken(m[1]);
        if (val !== null) results.push(val);
    }
    return results;
}

function extractAmount(lines) {
    const totalStrongRe = /\b(?:grand\s*total|total\s*ttc|montant\s*ttc|net\s*[aà]\s*payer|[aà]\s*payer|total\s*[aà]\s*payer|total\s*due|amount\s*due|balance\s*due|total|totale|totaal|importe\s*total|итого|итог|к\s*оплате|всего|сумма\s*к\s*оплате|kokku|tasuda|summa|gesamt|summe|zu\s*zahlen|montant\s*total)\b/i;
    const excludeRe = /\b(?:subtotal|sub\s*total|total\s*ht|montant\s*ht|hors\s*taxe|\bht\b|vat|tva|tax|mwst|ндс|налог|скидка|discount|change|сдача|rendu|кэшбэк|cashback|bonus|бонус|km\s*\d|net\s*total|net\s*amount)\b/i;

    const strongCandidates = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!totalStrongRe.test(line) || excludeRe.test(line)) continue;
        const onLine = extractAmountsFromLine(line);
        if (onLine.length) {
            strongCandidates.push(onLine[onLine.length - 1]);
        } else if (i + 1 < lines.length) {
            const nextLine = extractAmountsFromLine(lines[i + 1]);
            if (nextLine.length) strongCandidates.push(nextLine[nextLine.length - 1]);
        }
    }
    if (strongCandidates.length) {
        return Math.max(...strongCandidates);
    }

    // Fallback: largest plausible decimal amount in the receipt
    const allAmounts = [];
    for (const line of lines) {
        if (excludeRe.test(line)) continue;
        allAmounts.push(...extractAmountsFromLine(line));
    }
    return allAmounts.length ? Math.max(...allAmounts) : null;
}

function extractStoreName(lines) {
    const skipRe = /^(?:receipt|invoice|tax\s*invoice|cash\s*receipt|fiscal|digital\s*receipt|valuon|justificatif|non\s*valable.*|ticket\s*de\s*caisse|facture|duplicata|kassenbon|quittung|beleg|kviitung|arve|paragon.*|кассовый\s*чек|чек|товарный\s*чек|квитанция|сч[её]т|добро\s*пожаловать|welcome|bonjour|merci|thank\s*you|спасибо|date|дата|time|время|tel|phone|тел|инн|кпп|огрн|vat|tva|siret|siren|kmkr|reg\.?\s*nr|www\.|https?:|order|заказ|#|\d+[\d\s./:-]*)$/i;

    for (let i = 0; i < Math.min(lines.length, 8); i++) {
        let line = lines[i].replace(/\s+/g, ' ').trim();
        if (line.length < 2 || line.length > 60) continue;
        if (skipRe.test(line)) continue;
        // Skip lines that are mostly digits/punctuation (phones, IDs, dates)
        const letters = (line.match(/[a-zA-Zа-яА-ЯёЁäöüõéèêëàâîïôùûçÄÖÜÕÉÈÊËÀÂÎÏÔÙÛÇ]/g) || []).length;
        if (letters < 2 || letters / line.length < 0.4) continue;
        if (/^(?:инн|кпп|огрн|тел|tel|fax|vat|tva|siret|siren|reg\.?\s*no|kmkr|e-?mail|www\.|http)/i.test(line)) continue;
        // Clean stray leading/trailing non-word punctuation
        line = line.replace(/^[^a-zA-Zа-яА-ЯёЁ0-9]+|[^a-zA-Zа-яА-ЯёЁ0-9.+&)]+$/g, '').trim();
        if (line.length >= 2) return line;
    }
    return '';
}

export function parseReceiptText(rawText) {
    const text = String(rawText || '');
    const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

    const store_name = extractStoreName(lines);
    const amount = extractAmount(lines);
    const purchase_date = extractDate(text);
    const currency = extractCurrency(text);
    const receipt_name = store_name || '';

    return {
        store_name,
        amount,
        purchase_date,
        currency,
        receipt_name,
        raw_text: text,
    };
}

/**
 * Scan a receipt File (image or PDF) and return parsed fields.
 */
export async function scanReceiptFile(file, { signal, onProgress } = {}) {
    if (!file) throw new Error('no_file');
    checkAborted(signal);
    if (typeof onProgress === 'function') onProgress(5);

    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
    let rawText = '';

    if (isPdf) {
        const pdfRes = await extractPdfTextOrCanvas(file, signal);
        if (pdfRes.text) {
            if (typeof onProgress === 'function') onProgress(100);
            rawText = pdfRes.text;
        } else if (pdfRes.canvas) {
            const pre = await preprocessImageToCanvas(pdfRes.canvas);
            rawText = await runTesseractOnCanvas(pre, { signal, onProgress });
        }
    } else {
        const canvas = await preprocessImageToCanvas(file);
        checkAborted(signal);
        if (typeof onProgress === 'function') onProgress(15);
        rawText = await runTesseractOnCanvas(canvas, { signal, onProgress });
    }

    return parseReceiptText(rawText);
}
