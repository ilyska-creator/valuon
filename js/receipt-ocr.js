/**
 * Lightweight client-side Receipt OCR for Valuon
 * - Electronic PDFs: instant text-layer extraction via pdfjs-dist (lazy-loaded)
 * - Photos & scanned PDFs: canvas grayscale+contrast preprocessing + Tesseract.js v5 (locale-aware eng + rus/deu/fra/spa/est/pol, lazy-loaded)
 * - Zero backend cost, zero third-party data sharing (100% in-browser)
 */

const TESSERACT_CDN = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.esm.min.js';
const PDFJS_CDN = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';
const PDFJS_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';
const JSQR_CDN = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/+esm';

let tesseractModPromise = null;
let pdfjsModPromise = null;
let jsqrModPromise = null;
let sharedWorker = null;
let sharedWorkerInitPromise = null;
let sharedWorkerLangKey = '';
let sharedWorkerEpoch = 0;
let activeProgressCb = null;
let activeErrorCb = null;

const TESSERACT_LANG_MAP = {
    en: ['eng'],
    ru: ['eng', 'rus'],
    de: ['eng', 'deu'],
    fr: ['eng', 'fra'],
    es: ['eng', 'spa'],
    et: ['eng', 'est'],
    pl: ['eng', 'pol'],
};

function getOcrLanguages() {
    let raw = '';
    try {
        if (typeof window !== 'undefined' && typeof window.getValuonLang === 'function') {
            raw = window.getValuonLang();
        } else if (typeof document !== 'undefined') {
            raw = document.documentElement?.lang || '';
        }
    } catch (_) { /* ignore */ }
    const code = String(raw || '').toLowerCase().split(/[-_]/)[0];
    return TESSERACT_LANG_MAP[code] || ['eng'];
}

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

function loadJsQr() {
    if (!jsqrModPromise) {
        jsqrModPromise = import(JSQR_CDN).catch((err) => {
            jsqrModPromise = null;
            throw err;
        });
    }
    return jsqrModPromise;
}

/**
 * Terminate and release the reusable Tesseract worker (call when closing the upload modal).
 */
export async function disposeOcrWorker() {
    sharedWorkerEpoch++;
    const w = sharedWorker;
    sharedWorker = null;
    sharedWorkerInitPromise = null;
    sharedWorkerLangKey = '';
    activeProgressCb = null;
    activeErrorCb = null;
    if (w) {
        try { await w.terminate(); } catch (_) { /* ignore */ }
    }
}

function checkAborted(signal) {
    if (signal?.aborted) {
        const err = new Error('OCR aborted');
        err.name = 'AbortError';
        throw err;
    }
}

/**
 * Render source to a <= 1400px canvas AND produce a shadow-normalized grayscale+contrast
 * canvas for Tesseract (local background division removes paper folds & uneven shadows).
 */
async function prepareCanvases(source) {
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

        const rawCanvas = document.createElement('canvas');
        rawCanvas.width = w;
        rawCanvas.height = h;
        const rawCtx = rawCanvas.getContext('2d', { willReadFrequently: true });
        rawCtx.fillStyle = '#ffffff';
        rawCtx.fillRect(0, 0, w, h);
        rawCtx.drawImage(img, 0, 0, w, h);

        // Build fast 1/16th illumination map (hardware box-blur ~2ms) to flatten shadows/folds
        const bgW = Math.max(8, Math.round(w / 16));
        const bgH = Math.max(8, Math.round(h / 16));
        const smallCanvas = document.createElement('canvas');
        smallCanvas.width = bgW;
        smallCanvas.height = bgH;
        const smallCtx = smallCanvas.getContext('2d');
        smallCtx.imageSmoothingEnabled = true;
        smallCtx.drawImage(rawCanvas, 0, 0, bgW, bgH);

        const bgCanvas = document.createElement('canvas');
        bgCanvas.width = w;
        bgCanvas.height = h;
        const bgCtx = bgCanvas.getContext('2d', { willReadFrequently: true });
        bgCtx.imageSmoothingEnabled = true;
        bgCtx.drawImage(smallCanvas, 0, 0, w, h);

        const ocrCanvas = document.createElement('canvas');
        ocrCanvas.width = w;
        ocrCanvas.height = h;
        const ocrCtx = ocrCanvas.getContext('2d');

        const srcData = rawCtx.getImageData(0, 0, w, h);
        const bgData = bgCtx.getImageData(0, 0, w, h);
        const outData = ocrCtx.createImageData(w, h);
        const s = srcData.data;
        const b = bgData.data;
        const o = outData.data;

        const contrast = 1.4;
        const intercept = 140 * (1 - contrast);

        for (let i = 0; i < s.length; i += 4) {
            const gray = 0.299 * s[i] + 0.587 * s[i + 1] + 0.114 * s[i + 2];
            const bgGray = Math.max(40, 0.299 * b[i] + 0.587 * b[i + 1] + 0.114 * b[i + 2]);
            // Normalize against local paper brightness, then apply gentle contrast
            const normalized = Math.min(255, (gray / bgGray) * 242);
            const adj = Math.max(0, Math.min(255, normalized * contrast + intercept));
            o[i] = o[i + 1] = o[i + 2] = adj;
            o[i + 3] = 255;
        }
        ocrCtx.putImageData(outData, 0, 0);
        return { rawCanvas, ocrCanvas };
    } finally {
        if (revokeUrl) URL.revokeObjectURL(revokeUrl);
    }
}

async function detectQrOnCanvas(canvas, signal) {
    if (!canvas) return '';
    checkAborted(signal);

    // 1. Native BarcodeDetector (Chrome/Edge/Android — ~5ms, zero extra download)
    if (typeof window !== 'undefined' && typeof window.BarcodeDetector === 'function') {
        try {
            const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
            const codes = await detector.detect(canvas);
            const val = codes?.find((c) => c?.rawValue)?.rawValue;
            if (val) return String(val).trim();
        } catch (_) { /* fall back to jsQR */ }
    }

    // 2. Fallback: lazy jsQR for Safari/Firefox
    try {
        checkAborted(signal);
        const mod = await loadJsQr();
        const jsQR = mod.default || mod;
        if (typeof jsQR !== 'function') return '';
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return '';
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const decoded = jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts: 'attemptBoth' });
        return decoded?.data ? String(decoded.data).trim() : '';
    } catch (_) {
        return '';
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

async function getOrCreateWorker() {
    const langs = getOcrLanguages();
    const langKey = langs.join('+');
    if (sharedWorker && sharedWorkerLangKey === langKey) return sharedWorker;
    if (sharedWorkerInitPromise && sharedWorkerLangKey === langKey) return sharedWorkerInitPromise;
    if (sharedWorker || sharedWorkerInitPromise) {
        await disposeOcrWorker();
    }

    const myEpoch = ++sharedWorkerEpoch;
    sharedWorkerLangKey = langKey;
    sharedWorkerInitPromise = (async () => {
        const mod = await loadTesseract();
        const createWorker = mod.createWorker || mod.default?.createWorker;
        if (typeof createWorker !== 'function') {
            throw new Error('tesseract_load_failed');
        }
        const worker = await createWorker(langs, 1, {
            errorHandler: (err) => {
                const e = err instanceof Error ? err : new Error(String(err || 'ocr_worker_error'));
                if (activeErrorCb) activeErrorCb(e);
            },
            logger: (m) => {
                if (!activeProgressCb || !m) return;
                const p = typeof m.progress === 'number' ? m.progress : 0;
                const st = String(m.status || '');
                if (st === 'loading tesseract core') {
                    activeProgressCb(Math.round(10 + p * 10));
                } else if (st === 'initializing tesseract') {
                    activeProgressCb(Math.round(20 + p * 5));
                } else if (st === 'loading language traineddata') {
                    activeProgressCb(Math.round(25 + p * 15));
                } else if (st === 'initializing api') {
                    activeProgressCb(Math.round(40 + p * 5));
                } else if (st === 'recognizing text') {
                    activeProgressCb(Math.round(45 + p * 55));
                }
            },
        });
        if (myEpoch !== sharedWorkerEpoch) {
            try { await worker.terminate(); } catch (_) { /* ignore */ }
            throw new Error('ocr_worker_superseded');
        }
        sharedWorker = worker;
        return worker;
    })().catch((err) => {
        if (myEpoch === sharedWorkerEpoch) {
            sharedWorkerInitPromise = null;
            sharedWorkerLangKey = '';
        }
        throw err;
    });

    return sharedWorkerInitPromise;
}

async function runTesseractOnCanvas(canvas, { signal, onProgress } = {}) {
    checkAborted(signal);

    let rejectWorkerErr = null;
    const workerErrPromise = new Promise((_, reject) => {
        rejectWorkerErr = reject;
    });
    activeProgressCb = (pct) => {
        if (!signal?.aborted && typeof onProgress === 'function') onProgress(pct);
    };
    activeErrorCb = (err) => {
        if (rejectWorkerErr) rejectWorkerErr(err);
    };

    let timeoutId = null;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('ocr_timeout')), 40000);
    });

    let abortedOrFailed = false;
    const onAbort = () => {
        abortedOrFailed = true;
        disposeOcrWorker();
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    try {
        if (sharedWorker && typeof onProgress === 'function') onProgress(45);
        const worker = await Promise.race([getOrCreateWorker(), workerErrPromise, timeoutPromise]);
        checkAborted(signal);
        const { data } = await Promise.race([worker.recognize(canvas), workerErrPromise, timeoutPromise]);
        checkAborted(signal);
        const rawConf = typeof data?.confidence === 'number' && Number.isFinite(data.confidence)
            ? Math.max(0, Math.min(100, Math.round(data.confidence)))
            : null;
        return { text: String(data?.text || ''), confidence: rawConf };
    } catch (err) {
        abortedOrFailed = true;
        throw err;
    } finally {
        clearTimeout(timeoutId);
        activeProgressCb = null;
        activeErrorCb = null;
        if (signal) signal.removeEventListener('abort', onAbort);
        if (abortedOrFailed) {
            await disposeOcrWorker();
        }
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

function extractDate(text, currency = '') {
    const preferMonthFirst = String(currency || '').trim().toUpperCase() === 'USD';

    // 1. YYYY-MM-DD or YYYY.MM.DD or YYYY/MM/DD
    for (const m of text.matchAll(/\b(20\d{2})[-./](0?[1-9]|1[0-2])[-./](0?[1-9]|[12]\d|3[01])\b/g)) {
        const y = +m[1], mo = +m[2], d = +m[3];
        if (isValidPastDate(y, mo, d)) return toIsoDate(y, mo, d);
    }

    // 2. DD.MM.YYYY or DD/MM/YYYY or MM/DD/YYYY (prefer MM/DD/YYYY for USD receipts)
    for (const m of text.matchAll(/\b(0?[1-9]|[12]\d|3[01])([./-])(0?[1-9]|[12]\d|3[01])\2(20\d{2})\b/g)) {
        const a = +m[1], sep = m[2], b = +m[3], y = +m[4];
        if (preferMonthFirst && sep !== '.') {
            if (a <= 12 && b <= 31 && isValidPastDate(y, a, b)) return toIsoDate(y, a, b);
            if (a <= 31 && b <= 12 && isValidPastDate(y, b, a)) return toIsoDate(y, b, a);
        } else {
            if (a <= 31 && b <= 12 && isValidPastDate(y, b, a)) return toIsoDate(y, b, a);
            if (a <= 12 && b <= 31 && isValidPastDate(y, a, b)) return toIsoDate(y, a, b);
        }
    }

    // 3. DD.MM.YY or DD/MM/YY or MM/DD/YY
    for (const m of text.matchAll(/\b(0?[1-9]|[12]\d|3[01])([./-])(0?[1-9]|[12]\d|3[01])\2(\d{2})\b/g)) {
        const a = +m[1], sep = m[2], b = +m[3], y = 2000 + (+m[4]);
        if (preferMonthFirst && sep !== '.') {
            if (a <= 12 && b <= 31 && isValidPastDate(y, a, b)) return toIsoDate(y, a, b);
            if (a <= 31 && b <= 12 && isValidPastDate(y, b, a)) return toIsoDate(y, b, a);
        } else {
            if (a <= 31 && b <= 12 && isValidPastDate(y, b, a)) return toIsoDate(y, b, a);
            if (a <= 12 && b <= 31 && isValidPastDate(y, a, b)) return toIsoDate(y, a, b);
        }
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
    // Tier 1: Explicit currency symbols & ISO codes (specific $-prefixes checked before bare $)
    const explicitChecks = [
        ['EUR', /(?:€|\bEUR\b|\bEURO\b|\bEUROS\b)/i],
        ['CAD', /(?:\bCAD\b|CA\$|C\$)/i],
        ['AUD', /(?:\bAUD\b|AU\$|A\$)/i],
        ['NZD', /(?:\bNZD\b|NZ\$)/i],
        ['HKD', /(?:\bHKD\b|HK\$)/i],
        ['SGD', /(?:\bSGD\b|S\$)/i],
        ['TWD', /(?:\bTWD\b|NT\$)/i],
        ['MXN', /(?:\bMXN\b|MX\$)/i],
        ['BRL', /(?:\bBRL\b|R\$)/i],
        ['ARS', /(?:\bARS\b|AR\$)/i],
        ['CLP', /(?:\bCLP\b|CL\$)/i],
        ['COP', /(?:\bCOP\b|CO\$)/i],
        ['USD', /(?:\bUSD\b|US\$|\$)/i],
        ['GBP', /(?:£|\bGBP\b)/i],
        ['RUB', /(?:₽|\bRUB\b|\bRUR\b|(?<![\p{L}\p{N}_])руб\.?(?:\s|$))/iu],
        ['PLN', /(?:\bPLN\b|(?<![\p{L}\p{N}_])zł(?![\p{L}\p{N}_])|\bzl\b)/iu],
        ['CHF', /(?:\bCHF\b|\bFr\.?(?!\s*\d{1,2}[./-]\d{1,2}[./-]\d{2,4})(?=\s*\d))/i],
        ['UAH', /(?:₴|\bUAH\b|(?<![\p{L}\p{N}_])грн\.?)/iu],
        ['KZT', /(?:₸|\bKZT\b|(?<![\p{L}\p{N}_])тг\.?)/iu],
        ['BYN', /(?:\bBYN\b|(?<![\p{L}\p{N}_])бел\.?\s*руб)/iu],
        ['GEL', /(?:₾|\bGEL\b|(?<![\p{L}\p{N}_])ლარი)/iu],
        ['AMD', /(?:֏|\bAMD\b)/i],
        ['AZN', /(?:₼|\bAZN\b)/i],
        ['UZS', /(?:\bUZS\b|\bso['’`]?m\b|(?<![\p{L}\p{N}_])сум(?![\p{L}\p{N}_]))/iu],
        ['MDL', /(?:\bMDL\b|\bLEI\b(?=.*(?:MD|MOLDOVA|CHI[SŞ]IN[AĂ]U)))/iu],
        ['KGS', /(?:\bKGS\b|(?<![\p{L}\p{N}_])сом(?![\p{L}\p{N}_]))/iu],
        ['SEK', /\bSEK\b/i],
        ['NOK', /\bNOK\b/i],
        ['DKK', /\bDKK\b/i],
        ['ISK', /\bISK\b/i],
        ['CZK', /(?:\bCZK\b|(?<![\p{L}\p{N}_])Kč(?![\p{L}\p{N}_]))/iu],
        ['HUF', /(?:\bHUF\b|\bFt\b)/i],
        ['RON', /(?:\bRON\b|\bLEI\b)/i],
        ['BGN', /(?:\bBGN\b|(?<![\p{L}\p{N}_])лв\.?)/iu],
        ['RSD', /(?:\bRSD\b|(?<![\p{L}\p{N}_])дин\.?)/iu],
        ['TRY', /(?:₺|\bTRY\b|\bTL\b)/i],
        ['JPY', /(?:\bJPY\b|¥(?=.*(?:JPY|円|日本|TOKYO|OSAKA))|円)/i],
        ['CNY', /(?:\bCNY\b|\bRMB\b|元|¥)/i],
        ['KRW', /(?:₩|\bKRW\b|원)/i],
        ['INR', /(?:₹|\bINR\b|\bRs\.?(?=\s*\d))/i],
        ['THB', /(?:฿|\bTHB\b)/i],
        ['VND', /(?:₫|\bVND\b)/i],
        ['IDR', /(?:\bIDR\b|\bRp\.?(?=\s*\d))/i],
        ['MYR', /(?:\bMYR\b|\bRM(?=\s*\d))/i],
        ['PHP', /(?:₱|\bPHP\b)/i],
        ['PKR', /\bPKR\b/i],
        ['AED', /(?:\bAED\b|\bDHS\b|(?<![\p{L}\p{N}_])د\.إ)/iu],
        ['SAR', /(?:\bSAR\b|\bSR(?=\s*\d)|(?<![\p{L}\p{N}_])ر\.س)/iu],
        ['QAR', /(?:\bQAR\b|\bQR(?=\s*\d))/i],
        ['ILS', /(?:₪|\bILS\b|\bNIS\b)/i],
        ['EGP', /(?:\bEGP\b|\bE£)/i],
        ['ZAR', /(?:\bZAR\b)/i],
        ['PEN', /(?:\bPEN\b|S\/(?=\s*\d))/i],
    ];
    for (const [code, re] of explicitChecks) {
        if (re.test(text)) return code;
    }

    // Tier 2: Regional tax/fiscal/country markers when OCR drops or mangles the currency symbol
    const regionalChecks = [
        ['EUR', /(?<![\p{L}\p{N}_])(?:TVA|TTC|SIRET|SIREN|FRANCE|MWST|UST-?ID|DEUTSCHLAND|ÖSTERREICH|KMKR|EESTI|TALLINN|ALV|SUOMI|BTW|NEDERLAND|BELGIQUE|ESPAÑA|ITALIA|PORTUGAL|IRELAND|KASSENBON|JUSTIFICATIF|TICKET\s+DE\s+CAISSE|LATVIJA|LIETUVA)(?![\p{L}\p{N}_])/iu],
        ['RUB', /(?<![\p{L}\p{N}_])(?:ИНН|КПП|ОГРН|ФН|ФД|ФПД|ОФД|КАССОВЫЙ\s+ЧЕК|РОССИЯ)(?![\p{L}\p{N}_])/iu],
        ['GBP', /(?<![\p{L}\p{N}_])(?:UNITED\s+KINGDOM|VAT\s*(?:NO|REG)\.?\s*GB)(?![\p{L}\p{N}_])/iu],
        ['PLN', /(?<![\p{L}\p{N}_])(?:PARAGON\s+FISKALNY|NIP|POLSKA)(?![\p{L}\p{N}_])/iu],
        ['UAH', /(?<![\p{L}\p{N}_])(?:ЄДРПОУ|ФІСКАЛЬНИЙ\s+ЧЕК|УКРАЇНА)(?![\p{L}\p{N}_])/iu],
        ['CHF', /(?<![\p{L}\p{N}_])(?:SCHWEIZ|SUISSE|SVIZZERA|MWST-?NR\.?\s*CHE)(?![\p{L}\p{N}_])/iu],
        ['SEK', /(?<![\p{L}\p{N}_])(?:MOMS|SVERIGE|STOCKHOLM)(?![\p{L}\p{N}_])/iu],
        ['NOK', /(?<![\p{L}\p{N}_])(?:MVA|NORGE|OSLO)(?![\p{L}\p{N}_])/iu],
        ['DKK', /(?<![\p{L}\p{N}_])(?:CVR|DANMARK|KØBENHAVN)(?![\p{L}\p{N}_])/iu],
        ['CZK', /(?<![\p{L}\p{N}_])(?:DIČ|IČO|ČESKÁ|PRAHA)(?![\p{L}\p{N}_])/iu],
        ['HUF', /(?<![\p{L}\p{N}_])(?:ÁFA|MAGYARORSZÁG|BUDAPEST)(?![\p{L}\p{N}_])/iu],
        ['RON', /(?<![\p{L}\p{N}_])(?:BON\s+FISCAL|ROMÂNIA|BUCUREȘTI)(?![\p{L}\p{N}_])/iu],
        ['TRY', /(?<![\p{L}\p{N}_])(?:KDV|TÜRKİYE|ISTANBUL)(?![\p{L}\p{N}_])/iu],
        ['AED', /(?<![\p{L}\p{N}_])(?:DUBAI|ABU\s+DHABI|U\.?A\.?E\.?|TRN\s*\d{15})(?![\p{L}\p{N}_])/iu],
        ['CAD', /(?<![\p{L}\p{N}_])(?:GST\/HST|TPS\/TVQ|CANADA|TORONTO|VANCOUVER|MONTRÉAL)(?![\p{L}\p{N}_])/iu],
        ['AUD', /(?<![\p{L}\p{N}_])(?:ABN\s*\d{2}\s*\d{3}|AUSTRALIA|SYDNEY|MELBOURNE)(?![\p{L}\p{N}_])/iu],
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

const ZERO_DECIMAL_CURRENCIES = new Set(['JPY', 'KRW', 'HUF', 'ISK', 'VND', 'CLP', 'COP', 'IDR', 'KZT', 'UZS', 'AMD', 'KGS']);

function extractAmountsFromLine(line, allowInteger = false) {
    const results = [];
    // Matches 123.45, 1 234,50, 1,234.56
    const re = /(?<![\d.,])(\d{1,3}(?:[\s\u00A0.,']\d{3})*[.,]\d{2}|\d+[.,]\d{2})(?!\d)/g;
    for (const m of line.matchAll(re)) {
        const val = parseAmountToken(m[1]);
        if (val !== null) results.push(val);
    }
    if (allowInteger && results.length === 0) {
        // Matches zero-decimal amounts like 12,800 / 15 900 / 5000 (excluding dates/years like 2026)
        const intRe = /(?<![\d.,:/-])(\d{1,3}(?:[\s\u00A0,']\d{3})+|\d{2,7})(?![\d.,:/-])/g;
        for (const m of line.matchAll(intRe)) {
            const digits = m[1].replace(/[\s\u00A0,']/g, '');
            const val = parseInt(digits, 10);
            if (Number.isFinite(val) && val >= 10 && val < 10000000 && !(val >= 1990 && val <= 2099 && !/[\s\u00A0,']/.test(m[1]))) {
                results.push(val);
            }
        }
    }
    return results;
}

function extractAmountDetailed(lines, currency = '') {
    const allowInteger = ZERO_DECIMAL_CURRENCIES.has(String(currency || '').toUpperCase());
    const totalStrongRe = /(?<![\p{L}\p{N}_])(?:grand\s*total|total\s*ttc|montant\s*ttc|net\s*[aà]\s*payer|[aà]\s*payer|total\s*[aà]\s*payer|total\s*due|amount\s*due|balance\s*due|total|totale|totaal|importe\s*total|итого|итог|к\s*оплате|всего|сумма\s*к\s*оплате|kokku|tasuda|summa|gesamt|summe|zu\s*zahlen|montant\s*total|合計|총액|összesen)(?![\p{L}\p{N}_])/iu;
    const excludeRe = /(?<![\p{L}\p{N}_])(?:subtotal|sub\s*total|total\s*ht|montant\s*ht|hors\s*taxe|ht|vat|tva|tax|mwst|ндс|налог|скидка|discount|change|сдача|rendu|кэшбэк|cashback|bonus|бонус|km\s*\d|net\s*total|net\s*amount)(?![\p{L}\p{N}_])/iu;

    const strongCandidates = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!totalStrongRe.test(line) || excludeRe.test(line)) continue;
        const onLine = extractAmountsFromLine(line, true);
        if (onLine.length) {
            strongCandidates.push(onLine[onLine.length - 1]);
        } else if (i + 1 < lines.length) {
            const nextLine = extractAmountsFromLine(lines[i + 1], true);
            if (nextLine.length) strongCandidates.push(nextLine[nextLine.length - 1]);
        }
    }
    if (strongCandidates.length) {
        return { value: Math.max(...strongCandidates), strong: true };
    }

    // Fallback: largest plausible amount in the receipt
    const allAmounts = [];
    for (const line of lines) {
        if (excludeRe.test(line)) continue;
        allAmounts.push(...extractAmountsFromLine(line, allowInteger));
    }
    return { value: allAmounts.length ? Math.max(...allAmounts) : null, strong: false };
}

function scoreStoreCandidate(line, index) {
    // Reject OCR border/separator garbage like "e-====s ..." or "---"
    if (/[=_~*]{2,}|-{3,}/.test(line)) return -100;
    // Reject address lines (e.g. "Test city, Test street, 67, France")
    if (/,\s*\d{1,5}\b/.test(line) || /\b(?:street|st\.|str\.|avenue|ave\.|road|rd\.|blvd|city|france|germany|estonia|spain|italy|poland|netherlands|united\s+kingdom|улица|ул\.|пр-?т|дом|д\.)\b/i.test(line)) {
        return -100;
    }

    const words = line.split(/\s+/).filter(Boolean);
    if (words.length === 0 || words.length > 7) return -100;

    // Reject OCR gibberish like "eS Ra ERR CRIS SR" (many 1-2 char fragments or random mid-word case flips)
    let shortFragments = 0;
    let mixedCaseNoise = 0;
    let symbolGarbageWords = 0;
    let cleanWords = 0;
    let vowelWords = 0;
    const vowelRe = /[aeiouyаеёиоуыэюяäöüõéèêëàâîïôùû]/i;

    for (const w of words) {
        if (/[=—–]{2,}|[^a-zA-Zа-яА-ЯёЁäöüõéèêëàâîïôùûçÄÖÜÕÉÈÊËÀÂÎÏÔÙÛÇ0-9.&'’\-+/]/.test(w)) {
            symbolGarbageWords++;
        }
        const alpha = w.replace(/[^a-zA-Zа-яА-ЯёЁäöüõéèêëàâîïôùûçÄÖÜÕÉÈÊËÀÂÎÏÔÙÛÇ]/g, '');
        if (alpha.length === 0) continue;
        if (alpha.length <= 2) shortFragments++;
        if (alpha.length <= 3 && /[a-zа-яё][A-ZА-ЯЁ]/.test(alpha)) mixedCaseNoise++;
        if (alpha.length >= 3) {
            const isTitle = /^[A-ZА-ЯЁÄÖÜÕ][a-zа-яёäöüõéèêëàâîïôùûç-]+$/.test(alpha);
            const isAllCaps = alpha.length >= 4 && /^[A-ZА-ЯЁÄÖÜÕ]+$/.test(alpha);
            const isLower = /^[a-zа-яёäöüõéèêëàâîïôùûç]+$/.test(alpha);
            if (isTitle || isAllCaps || isLower) cleanWords++;
            if (vowelRe.test(alpha)) vowelWords++;
        }
    }

    if (mixedCaseNoise > 0 || symbolGarbageWords > 0) return -100;
    if (words.length >= 3 && shortFragments / words.length >= 0.45) return -100;
    if (cleanWords === 0 || vowelWords === 0) return -100;

    let score = 20 - index * 2;
    score += cleanWords * 12;
    score -= shortFragments * 10;
    // Slight bonus for Title Case store names ("My Test Store", "Apple Store")
    if (words.some((w) => /^[A-ZА-ЯЁ][a-zа-яё]{2,}$/.test(w))) score += 10;
    return score;
}

function extractStoreName(lines) {
    const skipRe = /^(?:receipt|invoice|tax\s*invoice|cash\s*receipt|fiscal|digital\s*receipt|valuon|justificatif|non\s*valable.*|ticket\s*de\s*caisse|facture|duplicata|kassenbon|quittung|beleg|kviitung|arve|paragon.*|кассовый\s*чек|чек|товарный\s*чек|квитанция|сч[её]т|добро\s*пожаловать|welcome|bonjour|merci|thank\s*you|спасибо|date|дата|time|время|tel|phone|тел|инн|кпп|огрн|vat|tva|siret|siren|kmkr|reg\.?\s*nr|www\.|https?:|order|заказ|#|\d+[\d\s./:-]*)$/i;

    let bestLine = '';
    let bestScore = 15; // minimum quality threshold to avoid filling OCR gibberish

    for (let i = 0; i < Math.min(lines.length, 10); i++) {
        let line = lines[i].replace(/\s+/g, ' ').trim();
        if (line.length < 3 || line.length > 60) continue;
        if (skipRe.test(line)) continue;
        // Skip lines that are mostly digits/punctuation (phones, IDs, dates)
        const letters = (line.match(/[a-zA-Zа-яА-ЯёЁäöüõéèêëàâîïôùûçÄÖÜÕÉÈÊËÀÂÎÏÔÙÛÇ]/g) || []).length;
        if (letters < 3 || letters / line.length < 0.5) continue;
        if (/^(?:инн|кпп|огрн|тел|tel|fax|vat|tva|siret|siren|reg\.?\s*no|kmkr|e-?mail|www\.|http|rcp-|tax\s*id|customer|payment|item|qty|price|total|subtotal|net\s*amount)/i.test(line)) continue;
        // Clean stray leading/trailing non-word punctuation
        line = line.replace(/^[^a-zA-Zа-яА-ЯёЁ0-9]+|[^a-zA-Zа-яА-ЯёЁ0-9.+&)]+$/g, '').trim();
        if (line.length < 3) continue;

        const score = scoreStoreCandidate(line, i);
        if (score > bestScore) {
            bestScore = score;
            bestLine = line;
        }
    }
    return bestLine;
}

export function parseReceiptText(rawText) {
    const text = String(rawText || '');
    const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

    const store_name = extractStoreName(lines);
    const currency = extractCurrency(text);
    const amountInfo = extractAmountDetailed(lines, currency);
    const amount = amountInfo.value;
    const purchase_date = extractDate(text, currency);
    const receipt_name = store_name || '';

    return {
        store_name,
        amount,
        amount_strong: amountInfo.strong,
        purchase_date,
        currency,
        receipt_name,
        raw_text: text,
    };
}

function domainToStoreHint(hostname) {
    const clean = String(hostname || '').toLowerCase().replace(/^www\./, '');
    const parts = clean.split('.').filter(Boolean);
    if (parts.length < 2) return '';
    // Skip generic shorteners / cloud / social / receipt-portal hosts
    const skipHosts = new Set([
        'valuon', 'bit', 'tinyurl', 'goo', 't', 'youtu', 'youtube', 'instagram', 'facebook',
        'fb', 'linktr', 'qrco', 'qr', 'gov', 'tax', 'nalog', 'efaktura', 'google', 'apple',
    ]);
    const main = parts[parts.length - 2];
    if (!main || main.length < 3 || skipHosts.has(main)) return '';
    return main.charAt(0).toUpperCase() + main.slice(1);
}

/**
 * Universal local QR payload parser (skips Valuon own receipts and Russian FNS QR).
 * Supports EU ATCUDE (Portugal), JSON payloads, structured URL/query params, and domain store hint.
 */
export function parseQrPayload(qrRaw) {
    const text = String(qrRaw || '').trim();
    const out = { store_name: '', store_hint: '', amount: null, purchase_date: '', currency: '' };
    if (!text) return out;

    // Skip Valuon's own verify QR codes
    if (/(?:valuon\.online|\/verify\b).*(?:sig|signature|hash)=/i.test(text)) return out;
    // Skip Russian FNS QR format (t=...&s=...&fn=...&i=...&fp=...)
    if (/(?:^|[?&])t=\d{8}T\d{4,6}&s=[\d.]+&fn=\d+/i.test(text)) return out;

    // 1. Portugal / EU ATCUDE format: A:...|F:YYYYMMDD|...|O:29.50|...
    if (/(?:^|\*)A:\d+/.test(text) && /(?:^|\*)F:\d{8}/.test(text) && /(?:^|\*)O:\d/.test(text)) {
        const fMatch = /(?:^|\*)F:(\d{4})(\d{2})(\d{2})(?:\*|$)/.exec(text);
        if (fMatch) {
            const y = +fMatch[1], mo = +fMatch[2], d = +fMatch[3];
            if (isValidPastDate(y, mo, d)) out.purchase_date = toIsoDate(y, mo, d);
        }
        const oMatch = /(?:^|\*)O:([\d.,]+)(?:\*|$)/.exec(text);
        if (oMatch) out.amount = parseAmountToken(oMatch[1]);
        out.currency = 'EUR';
        return out;
    }

    // 2. JSON payload
    if (text.startsWith('{') && text.endsWith('}')) {
        try {
            const obj = JSON.parse(text);
            if (obj && typeof obj === 'object') {
                const rawStore = obj.store || obj.store_name || obj.merchant || obj.shop || obj.seller;
                if (typeof rawStore === 'string' && rawStore.trim().length >= 2) out.store_name = rawStore.trim();
                const rawAmt = obj.total ?? obj.gross_total ?? obj.amount ?? obj.sum;
                if (rawAmt !== undefined && rawAmt !== null) out.amount = parseAmountToken(String(rawAmt));
                const rawDate = obj.date || obj.purchase_date || obj.timestamp;
                if (typeof rawDate === 'string') out.purchase_date = extractDate(rawDate);
                const rawCur = obj.currency || obj.curr;
                if (typeof rawCur === 'string') out.currency = extractCurrency(rawCur);
                return out;
            }
        } catch (_) { /* not valid JSON */ }
    }

    // 3. URL with optional structured query params + domain hint
    if (/^https?:\/\//i.test(text)) {
        try {
            const u = new URL(text);
            const p = u.searchParams;
            const rawAmt = p.get('amount') || p.get('total') || p.get('sum') || p.get('gross');
            if (rawAmt) out.amount = parseAmountToken(rawAmt);
            const rawDate = p.get('date') || p.get('purchase_date') || p.get('dt');
            if (rawDate) out.purchase_date = extractDate(rawDate);
            const rawCur = p.get('currency') || p.get('curr') || p.get('ccy');
            if (rawCur) out.currency = extractCurrency(rawCur);
            const rawStore = p.get('store') || p.get('merchant') || p.get('shop');
            if (rawStore && rawStore.trim().length >= 2) out.store_name = rawStore.trim();
            out.store_hint = domainToStoreHint(u.hostname);
            return out;
        } catch (_) { /* ignore malformed URL */ }
    }

    // 4. Generic key=value or key:value lines (e.g. Swiss/AT/DE structured QR)
    const dt = extractDate(text);
    if (dt) out.purchase_date = dt;
    const cur = extractCurrency(text);
    if (cur) out.currency = cur;
    const amtMatch = /\b(?:total|amount|sum|ttc|betrag|montant)\s*[:=]\s*([\d.,]+)/i.exec(text);
    if (amtMatch) out.amount = parseAmountToken(amtMatch[1]);
    return out;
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
    let isElectronicPdf = false;
    let ocrConfidence = null;
    let qrParsed = { store_name: '', store_hint: '', amount: null, purchase_date: '', currency: '' };

    if (isPdf) {
        const pdfRes = await extractPdfTextOrCanvas(file, signal);
        if (pdfRes.text) {
            if (typeof onProgress === 'function') onProgress(100);
            rawText = pdfRes.text;
            isElectronicPdf = true;
        } else if (pdfRes.canvas) {
            const { rawCanvas, ocrCanvas } = await prepareCanvases(pdfRes.canvas);
            checkAborted(signal);
            const qrRaw = await detectQrOnCanvas(rawCanvas, signal);
            if (qrRaw) qrParsed = parseQrPayload(qrRaw);
            const qrComplete = Boolean(qrParsed.store_name && qrParsed.amount && qrParsed.purchase_date && qrParsed.currency);
            if (!qrComplete) {
                const ocrRes = await runTesseractOnCanvas(ocrCanvas, { signal, onProgress });
                rawText = ocrRes.text;
                ocrConfidence = ocrRes.confidence;
            } else if (typeof onProgress === 'function') {
                onProgress(100);
            }
        }
    } else {
        const { rawCanvas, ocrCanvas } = await prepareCanvases(file);
        checkAborted(signal);
        if (typeof onProgress === 'function') onProgress(12);
        const qrRaw = await detectQrOnCanvas(rawCanvas, signal);
        if (qrRaw) qrParsed = parseQrPayload(qrRaw);
        const qrComplete = Boolean(qrParsed.store_name && qrParsed.amount && qrParsed.purchase_date && qrParsed.currency);
        if (!qrComplete) {
            const ocrRes = await runTesseractOnCanvas(ocrCanvas, { signal, onProgress });
            rawText = ocrRes.text;
            ocrConfidence = ocrRes.confidence;
        } else if (typeof onProgress === 'function') {
            onProgress(100);
        }
    }

    const ocrParsed = parseReceiptText(rawText);
    const store_name = ocrParsed.store_name || qrParsed.store_name || qrParsed.store_hint || '';
    const amount = qrParsed.amount ?? ocrParsed.amount ?? null;
    const purchase_date = qrParsed.purchase_date || ocrParsed.purchase_date || '';
    const currency = qrParsed.currency || ocrParsed.currency || '';
    const receipt_name = store_name || ocrParsed.receipt_name || '';

    const confNum = typeof ocrConfidence === 'number' ? ocrConfidence : 65;
    const confidence = {
        store_name: !store_name ? null
            : qrParsed.store_name ? 'high'
            : (!ocrParsed.store_name && qrParsed.store_hint) ? 'medium'
            : isElectronicPdf ? 'high'
            : confNum >= 80 ? 'high'
            : confNum >= 55 ? 'medium' : 'low',
        amount: !(amount > 0) ? null
            : qrParsed.amount != null ? 'high'
            : isElectronicPdf ? (ocrParsed.amount_strong ? 'high' : 'medium')
            : (ocrParsed.amount_strong && confNum >= 72) ? 'high'
            : (ocrParsed.amount_strong || confNum >= 60) ? 'medium' : 'low',
        purchase_date: !purchase_date ? null
            : qrParsed.purchase_date ? 'high'
            : isElectronicPdf ? 'high'
            : confNum >= 72 ? 'high'
            : confNum >= 50 ? 'medium' : 'low',
        currency: !currency ? null
            : qrParsed.currency ? 'high'
            : isElectronicPdf ? 'high'
            : confNum >= 70 ? 'high' : 'medium',
        receipt_name: !receipt_name ? null
            : qrParsed.store_name ? 'high'
            : (!ocrParsed.store_name && qrParsed.store_hint) ? 'medium'
            : isElectronicPdf ? 'high'
            : confNum >= 80 ? 'high'
            : confNum >= 55 ? 'medium' : 'low',
    };

    return {
        store_name,
        amount,
        purchase_date,
        currency,
        receipt_name,
        confidence,
        ocr_confidence: ocrConfidence,
        raw_text: rawText,
    };
}
