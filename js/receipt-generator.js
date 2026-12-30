import { SUPABASE_URL } from './supabase-client.js?v=202612301534';
import { logError } from './security.js?v=202612301534';
import { buildReceiptCard, ensureReceiptFontsLoaded } from './receipt-template.js?v=202612301534';

let pdfLibsPromise = null;
let qrLibPromise = null;

function loadScriptOnce(src, checkFn, integrity) {
    if (checkFn()) return Promise.resolve();
    return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        if (integrity) {
            s.integrity = integrity;
            s.crossOrigin = 'anonymous';
        }
        s.onload = resolve;
        s.onerror = (err) => {
            s.remove();
            reject(err);
        };
        document.head.appendChild(s);
    });
}

export function ensureQrLibLoaded() {
    if (typeof qrcode !== 'undefined') return Promise.resolve();
    if (!qrLibPromise) {
        qrLibPromise = loadScriptOnce(
            'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js',
            () => typeof qrcode !== 'undefined',
            'sha384-lQXOAyZwHXE55JFyrOMB7nY2Wv+m5ZWNtJcHrd1rceRQXAYNLak8ukN5TjBTcIwz'
        ).catch((err) => {
            qrLibPromise = null;
            throw err;
        });
    }
    return qrLibPromise;
}

export function ensurePdfLibsLoaded() {
    if (!pdfLibsPromise) {
        pdfLibsPromise = Promise.all([
            loadScriptOnce(
                'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
                () => typeof window.jspdf !== 'undefined',
                'sha384-JcnsjUPPylna1s1fvi1u12X5qjY5OL56iySh75FdtrwhO/SWXgMjoVqcKyIIWOLk'
            ),
            ensureQrLibLoaded(),
            loadScriptOnce(
                'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js',
                () => typeof window.html2canvas !== 'undefined',
                'sha384-ZZ1pncU3bQe8y31yfZdMFdSpttDoPmOZg2wguVK9almUodir1PghgT0eY7Mrty8H'
            )
        ]).catch((err) => {
            pdfLibsPromise = null;
            throw err;
        });
    }
    return pdfLibsPromise;
}

const qrDataUrlCache = new Map();

export function generateQRDataURL(text, size = 80) {
    if (typeof qrcode === 'undefined') {
        console.error('qrcode-generator library is not loaded');
        return null;
    }
    const cacheKey = `${size}:${text}`;
    const cached = qrDataUrlCache.get(cacheKey);
    if (cached) return cached;

    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();

    const moduleCount = qr.getModuleCount();
    const quietModules = 4;
    const totalModules = moduleCount + quietModules * 2;
    const cellSize = Math.max(1, Math.floor(size / totalModules));
    const quietPx = cellSize * quietModules;
    const canvasSize = cellSize * totalModules;

    const canvas = document.createElement('canvas');
    canvas.width = canvasSize;
    canvas.height = canvasSize;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#e5e7eb';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, canvas.width - 1, canvas.height - 1);

    ctx.fillStyle = '#000000';
    for (let row = 0; row < moduleCount; row++) {
        for (let col = 0; col < moduleCount; col++) {
            if (qr.isDark(row, col)) {
                ctx.fillRect(col * cellSize + quietPx, row * cellSize + quietPx, cellSize, cellSize);
            }
        }
    }
    const dataUrl = canvas.toDataURL('image/png');
    if (qrDataUrlCache.size >= 40) {
        const firstKey = qrDataUrlCache.keys().next().value;
        if (firstKey !== undefined) qrDataUrlCache.delete(firstKey);
    }
    qrDataUrlCache.set(cacheKey, dataUrl);
    return dataUrl;
}

function renderCrispLogoPng(img, targetSize = 320, borderRadiusRatio = 12 / 50) {
    // Center-crop to square (object-fit: cover) with progressive high-quality downscaling
    // so large logos don't get jaggy when shrunk into a 50px PDF badge.
    const sw = img.naturalWidth || img.width || targetSize;
    const sh = img.naturalHeight || img.height || targetSize;
    const cropSize = Math.min(sw, sh);
    const sx = (sw - cropSize) / 2;
    const sy = (sh - cropSize) / 2;

    let srcCanvas = document.createElement('canvas');
    let curSize = Math.max(targetSize, Math.min(cropSize, targetSize * 4));
    srcCanvas.width = curSize;
    srcCanvas.height = curSize;
    let sctx = srcCanvas.getContext('2d');
    sctx.imageSmoothingEnabled = true;
    sctx.imageSmoothingQuality = 'high';
    sctx.fillStyle = '#FFFFFF';
    sctx.fillRect(0, 0, curSize, curSize);
    sctx.drawImage(img, sx, sy, cropSize, cropSize, 0, 0, curSize, curSize);

    while (curSize > targetSize * 1.6) {
        const nextSize = Math.max(targetSize, Math.round(curSize / 2));
        const step = document.createElement('canvas');
        step.width = nextSize;
        step.height = nextSize;
        const stx = step.getContext('2d');
        stx.imageSmoothingEnabled = true;
        stx.imageSmoothingQuality = 'high';
        stx.drawImage(srcCanvas, 0, 0, curSize, curSize, 0, 0, nextSize, nextSize);
        srcCanvas = step;
        curSize = nextSize;
    }

    const out = document.createElement('canvas');
    out.width = targetSize;
    out.height = targetSize;
    const ctx = out.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const r = Math.round(targetSize * borderRadiusRatio);
    const drawRoundedPath = (inset) => {
        const x = inset;
        const y = inset;
        const w = targetSize - inset * 2;
        const h = targetSize - inset * 2;
        const rad = Math.max(0, r - inset);
        ctx.beginPath();
        ctx.moveTo(x + rad, y);
        ctx.arcTo(x + w, y, x + w, y + h, rad);
        ctx.arcTo(x + w, y + h, x, y + h, rad);
        ctx.arcTo(x, y + h, x, y, rad);
        ctx.arcTo(x, y, x + w, y, rad);
        ctx.closePath();
    };

    ctx.save();
    drawRoundedPath(0);
    ctx.clip();
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetSize, targetSize);
    ctx.drawImage(srcCanvas, 0, 0, curSize, curSize, 0, 0, targetSize, targetSize);
    ctx.restore();

    // Subtle 1px-equivalent hairline border matching the receipt card
    ctx.save();
    drawRoundedPath(2);
    ctx.strokeStyle = '#E5E7EB';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();

    return out.toDataURL('image/png');
}

async function fetchLogoDataUrl(shop) {
    if (!shop?.logo_path || typeof shop.logo_path !== 'string') return null;
    try {
        const safePath = shop.logo_path
            .split('/')
            .filter((s) => s && s !== '.' && s !== '..')
            .map(encodeURIComponent)
            .join('/');
        if (!safePath) return null;
        const logoUrl = `${SUPABASE_URL}/storage/v1/object/public/shop-logos/${safePath}`;
        const resp = await fetch(logoUrl);
        if (!resp.ok) return null;
        const blob = await resp.blob();
        const rawDataUrl = await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(blob);
        });
        if (!rawDataUrl) return null;
        try {
            const img = new Image();
            img.src = rawDataUrl;
            if (typeof img.decode === 'function') {
                await img.decode();
            } else {
                await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
            }
            return renderCrispLogoPng(img, 320, 12 / 50);
        } catch (_) {
            return rawDataUrl;
        }
    } catch (e) {
        return null;
    }
}

export function getVerifyBaseUrl() {
    if (typeof window !== 'undefined' && window.location?.origin) {
        const origin = window.location.origin;
        if (origin && !origin.startsWith('file:') && origin !== 'null' && !origin.includes('localhost') && !origin.includes('127.0.0.1')) {
            return origin;
        }
    }
    return 'https://valuon.online';
}

export function buildQrPayload(receipt) {
    const purchaseDate = new Date(receipt.purchase_date);
    const qrDate = Number.isNaN(purchaseDate.getTime()) ? '' : purchaseDate.toISOString();
    const receiptSerial = receipt.receipt_number
        ? `RCP-${receipt.receipt_number}`
        : `RCP-${String(receipt.id || '').slice(0, 8).toUpperCase()}`;
    const vatAmount = Number(receipt.vat_amount) || 0;
    const grossTotal = Number(receipt.gross_total) || 0;

    const esc = (v) => encodeURIComponent(String(v ?? ''));

    // If the receipt has a cryptographic fiscal hash, encode a direct web URL
    // so standard mobile cameras (iOS Camera, Google Lens) recognize a clickable
    // link that opens the receipt verification page directly.
    let qrData = '';
    if (receipt.short_code) {
        const baseUrl = getVerifyBaseUrl();
        const isLocal = typeof window !== 'undefined' && (window.location?.hostname === 'localhost' || window.location?.hostname === '127.0.0.1');
        const hasClaimToken = Boolean(receipt.claim_token && !receipt.customer_user_id);
        const claimSuffix = hasClaimToken ? `#c=${encodeURIComponent(receipt.claim_token)}` : '';
        qrData = isLocal
            ? `${baseUrl}/verify.html?r=${encodeURIComponent(receipt.short_code)}${claimSuffix}`
            : `${baseUrl}/r/${encodeURIComponent(receipt.short_code)}${claimSuffix}`;
    } else if (receipt.fiscal_hash) {
        const baseUrl = getVerifyBaseUrl();
        const hasClaimToken = Boolean(receipt.claim_token && !receipt.customer_user_id);
        const claimSuffix = hasClaimToken ? `&claim=${encodeURIComponent(receipt.claim_token)}` : '';
        qrData = `${baseUrl}/verify.html#sig=${encodeURIComponent(receipt.fiscal_hash)}${claimSuffix}`;
    } else {
        qrData = `RECEIPT:${esc(receiptSerial)}|DATE:${esc(qrDate)}|TAX:${esc(vatAmount.toFixed(2))}|TOTAL:${esc(grossTotal.toFixed(2))}|SELLER:${esc(receipt.tax_id)}|SHOP_ID:${esc(receipt.shop_id)}`;
    }

    return {
        receiptSerial,
        data: qrData,
    };
}

// Finds elements marked data-page-atomic and returns their [top, bottom]
// bounds (in css px, relative to `root`), sorted by position. A PDF page
// break is never allowed to land strictly inside one of these ranges —
// that's what stops a table row (or the totals box, etc.) from being cut
// in half across two pages.
function findAtomicRanges(root) {
    const rootTop = root.getBoundingClientRect().top;
    return [...root.querySelectorAll('[data-page-atomic]')]
        .map((node) => {
            const r = node.getBoundingClientRect();
            return [r.top - rootTop, r.bottom - rootTop];
        })
        .sort((a, b) => a[0] - b[0]);
}

function nextSafeCut(atomicRanges, candidateY, maxY) {
    for (const [start, end] of atomicRanges) {
        if (candidateY > start && candidateY < end) return start;
    }
    return Math.min(candidateY, maxY);
}

// Splits the card into pages, each described as { top, bottom, repeatHeader }.
// `repeatHeader` is true for a continuation page (not the first) that opens
// mid-table — i.e. its top falls after the real header row but before the
// last item row ends — so the caller knows to prepend a cropped copy of the
// header band there. Such pages get a smaller height budget (pageHeight
// minus the header band) so the composited page still fits one physical
// A4 sheet once the repeated header is glued on top of it.
function computePages(totalHeight, pageHeight, atomicRanges, headerRange) {
    const pages = [];
    let cur = 0;
    let index = 0;
    while (cur < totalHeight - 0.5) {
        const repeatHeader = index > 0 && headerRange
            && cur >= headerRange[1] - 0.5 && cur < headerRange[2] - 0.5;
        const budget = repeatHeader ? Math.max(pageHeight - (headerRange[1] - headerRange[0]), 1) : pageHeight;

        let next = nextSafeCut(atomicRanges, cur + budget, totalHeight);
        if (next <= cur + 0.5) {
            // A single atomic block is taller than one page — fall back to a
            // hard cut rather than looping forever; content is still
            // complete, just split mid-block in this rare case.
            next = Math.min(cur + budget, totalHeight);
        }
        pages.push({ top: cur, bottom: next, repeatHeader });
        cur = next;
        index++;
    }
    return pages;
}

// JPEG rather than PNG: the card is a photograph-free UI (flat fills, text,
// a faint full-bleed watermark) but PNG's lossless run-length-ish encoding
// compresses that watermark's dithering badly — a 3-item receipt at scale 2
// came out to ~13MB as PNG. JPEG's DCT coding handles that texture far
// better; quality 0.92 keeps text crisp while landing in the hundreds of KB.
function sliceCanvas(sourceCanvas, sy, sh) {
    const slice = document.createElement('canvas');
    slice.width = sourceCanvas.width;
    slice.height = Math.max(1, Math.round(sh));
    const ctx = slice.getContext('2d');
    ctx.drawImage(sourceCanvas, 0, sy, sourceCanvas.width, slice.height, 0, 0, sourceCanvas.width, slice.height);
    return slice.toDataURL('image/jpeg', 0.95);
}

// Same as sliceCanvas, but with a copy of the table's header band (cropped
// from headerSy/headerSh, always the same source region) glued above the
// body slice — used for continuation pages that open mid-table.
function sliceCanvasWithHeader(sourceCanvas, headerSy, headerSh, bodySy, bodySh) {
    const headerH = Math.max(1, Math.round(headerSh));
    const bodyH = Math.max(1, Math.round(bodySh));
    const composite = document.createElement('canvas');
    composite.width = sourceCanvas.width;
    composite.height = headerH + bodyH;
    const ctx = composite.getContext('2d');
    ctx.drawImage(sourceCanvas, 0, headerSy, sourceCanvas.width, headerH, 0, 0, sourceCanvas.width, headerH);
    ctx.drawImage(sourceCanvas, 0, bodySy, sourceCanvas.width, bodyH, 0, headerH, sourceCanvas.width, bodyH);
    return composite.toDataURL('image/jpeg', 0.95);
}

export async function downloadReceiptPDF(receipt, shop) {
    const toastError = (msg) => {
        if (typeof window.showToast === 'function') window.showToast(msg, 'error');
    };

    const hasLineItems = Array.isArray(receipt?.receipt_items) && receipt.receipt_items.length > 0;
    if (!hasLineItems && receipt?.items_unloaded === true) {
        if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
            const translated = typeof window.t === 'function' ? window.t('pdf_items_temporarily_unavailable') : '';
            const msg = (translated && translated !== 'pdf_items_temporarily_unavailable')
                ? translated
                : 'Receipt was created, but its items could not be loaded right now. Please try downloading again.';
            window.showToast(msg, 'warning');
        }
        return;
    }

    const island = typeof window !== 'undefined' ? window.ValuonIsland : null;
    island?.start('pdf', {
        text: window.t('pdf_generating'),
        icon: 'fa-solid fa-file-pdf',
        progress: 18,
        priority: 25,
    });

    if (typeof window.jspdf === 'undefined' || typeof window.html2canvas === 'undefined' || typeof qrcode === 'undefined') {
        try {
            await ensurePdfLibsLoaded();
        } catch (loadErr) {
            logError('receipt:ensurePdfLibsLoaded', loadErr);
        }
    }

    if (typeof window.jspdf === 'undefined' || typeof window.html2canvas === 'undefined' || typeof qrcode === 'undefined') {
        console.error('PDF or QR library unavailable');
        island?.error('pdf', window.t('pdf_failed'));
        toastError(window.t('pdf_unavailable'));
        return;
    }

    let card = null;
    try {
        island?.update('pdf', { progress: 48 });
        const { jsPDF } = window.jspdf;
        const { receiptSerial, data: qrData } = buildQrPayload({ ...receipt, tax_id: shop?.tax_id, shop_id: receipt.shop_id });

        const [logoDataUrl] = await Promise.all([
            fetchLogoDataUrl(shop),
            ensureReceiptFontsLoaded(),
        ]);
        const qrDataUrl = generateQRDataURL(qrData, 220);

        card = buildReceiptCard(receipt, shop, { logoDataUrl, qrDataUrl });

        // Layout must settle (webfonts swapped in, images sized) before we
        // measure atomic-block boundaries — otherwise the page-break math
        // below would be computed against stale positions. rAF normally
        // fires within a frame, but browsers can suspend it indefinitely
        // for a backgrounded/inactive tab, so race it against a timeout
        // rather than risk hanging the download forever.
        await Promise.race([
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
            new Promise((resolve) => setTimeout(resolve, 400)),
        ]);

        const cardWidthCss = card.offsetWidth;
        const cardHeightCss = card.offsetHeight;
        const cardRect = card.getBoundingClientRect();
        const atomicRanges = findAtomicRanges(card);
        const logoEl = logoDataUrl ? card.querySelector('img[data-receipt-logo]') : null;
        const logoBoxCss = logoEl ? (() => {
            const r = logoEl.getBoundingClientRect();
            return {
                x: r.left - cardRect.left,
                y: r.top - cardRect.top,
                w: r.width,
                h: r.height,
            };
        })() : null;

        const isMobileViewport = typeof window !== 'undefined' && window.innerWidth <= 768;
        const canvas = await window.html2canvas(card, {
            scale: isMobileViewport ? 2 : 2.5,
            backgroundColor: '#FFFFFF',
            useCORS: true,
            logging: false,
        });
        const scaleFactor = canvas.width / cardWidthCss;

        // Full-bleed: the card's crisp white background fills the page edge-to-edge.
        const PDF_WIDTH_MM = 210;
        const pxPerMm = cardWidthCss / PDF_WIDTH_MM;
        const cardHeightMm = cardHeightCss / pxPerMm;

        const overlayCrispLogo = (pdfDoc) => {
            if (!logoDataUrl || !logoBoxCss || !logoDataUrl.startsWith('data:image/png')) return;
            try {
                pdfDoc.addImage(
                    logoDataUrl,
                    'PNG',
                    logoBoxCss.x / pxPerMm,
                    logoBoxCss.y / pxPerMm,
                    logoBoxCss.w / pxPerMm,
                    logoBoxCss.h / pxPerMm,
                    undefined,
                    'FAST',
                );
            } catch (_) { /* keep rasterized fallback */ }
        };

        // Anything within standard A4 height (297mm) fits cleanly on one page;
        // longer receipts fall through to multi-page A4 pagination below.
        const SINGLE_PAGE_CAP_MM = 297;
        let doc;
        if (cardHeightMm <= SINGLE_PAGE_CAP_MM) {
            doc = new jsPDF({ unit: 'mm', format: [PDF_WIDTH_MM, cardHeightMm] });
            const sliceDataUrl = sliceCanvas(canvas, 0, canvas.height);
            doc.addImage(sliceDataUrl, 'JPEG', 0, 0, PDF_WIDTH_MM, cardHeightMm);
            overlayCrispLogo(doc);
        } else {
            doc = new jsPDF({ unit: 'mm', format: 'a4' });
            const pageHeightCss = 297 * pxPerMm;

            const theadEl = card.querySelector('table thead');
            const tbodyRows = [...card.querySelectorAll('table tbody tr')];
            let headerRange = null;
            if (theadEl && tbodyRows.length) {
                const cardTop = cardRect.top;
                const theadRect = theadEl.getBoundingClientRect();
                const lastRowRect = tbodyRows[tbodyRows.length - 1].getBoundingClientRect();
                headerRange = [theadRect.top - cardTop, theadRect.bottom - cardTop, lastRowRect.bottom - cardTop];
            }

            const pages = computePages(cardHeightCss, pageHeightCss, atomicRanges, headerRange);

            pages.forEach((page, i) => {
                const bodyHeightCss = page.bottom - page.top;
                if (bodyHeightCss <= 0) return;

                let sliceDataUrl;
                let totalHeightCss;
                if (page.repeatHeader) {
                    const headerHeightCss = headerRange[1] - headerRange[0];
                    sliceDataUrl = sliceCanvasWithHeader(
                        canvas,
                        headerRange[0] * scaleFactor, headerHeightCss * scaleFactor,
                        page.top * scaleFactor, bodyHeightCss * scaleFactor,
                    );
                    totalHeightCss = headerHeightCss + bodyHeightCss;
                } else {
                    sliceDataUrl = sliceCanvas(canvas, page.top * scaleFactor, bodyHeightCss * scaleFactor);
                    totalHeightCss = bodyHeightCss;
                }
                const imgHeightMm = totalHeightCss / pxPerMm;

                if (i > 0) doc.addPage();
                doc.addImage(sliceDataUrl, 'JPEG', 0, 0, PDF_WIDTH_MM, imgHeightMm);
                if (i === 0) overlayCrispLogo(doc);
            });
        }

        doc.setProperties({
            title: `Receipt ${receiptSerial}`,
            subject: 'Valuon Digital Receipt',
            author: shop?.shop_name || 'Valuon',
            creator: 'Valuon',
        });

        island?.update('pdf', { progress: 86 });
        doc.save(`${receiptSerial}_receipt.pdf`);
        island?.done('pdf', window.t('pdf_ready'));
    } catch (e) {
        logError('receiptGen:pdf', e);
        island?.error('pdf', window.t('pdf_failed'));
        toastError(window.t('pdf_failed'));
    } finally {
        if (card) card.remove();
    }
}
