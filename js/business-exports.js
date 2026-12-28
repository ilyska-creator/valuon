import { logError } from './security.js?v=202612282144';
import { formatPhoneDisplay } from './phone-utils.js?v=202612282144';

export function createPanel({
    panelState, formatPaymentMethodLabel, getLifecycleStatus, getNetReceiptRevenue,
    updateExportMenuState, setExportMenuOpen, fetchReceiptsPage, currentReceiptPageFilters,
    hasCurrentReceiptPage, toSafeIsoDate, loadXlsxExport,
}) {
    function sanitizeCsvCell(value) {
        let str = value == null ? '' : String(value);
        const isSafeNumber = /^\s*-\d+(\.\d+)?\s*$/.test(str);
        const isSafePhone = /^\s*\+\d[\d\s]+\s*$/.test(str);
        if (/^[\s\u0000-\u0020]*[=+\-@|]/.test(str) && !isSafeNumber && !isSafePhone) {
            str = `'${str}`;
        }
        if (/[",\r\n;]/.test(str)) {
            return `"${str.replace(/"/g, '""')}"`;
        }
        return str;
    }

    function triggerBlobDownload(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }, 250);
    }

    function getExportContext(rowsOverride) {
        const currentLang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
        const bt = window.businessTranslations || {};
        const t = bt[currentLang] || bt.en || {};
        const payMethodMap = {
            card: formatPaymentMethodLabel('card', t, currentLang),
            cash: formatPaymentMethodLabel('cash', t, currentLang),
            bank_transfer: formatPaymentMethodLabel('bank_transfer', t, currentLang),
            transfer: formatPaymentMethodLabel('transfer', t, currentLang),
            online: formatPaymentMethodLabel('online', t, currentLang),
            other: formatPaymentMethodLabel('other', t, currentLang),
        };
        const filtered = Array.isArray(rowsOverride) ? rowsOverride : (panelState.currentReceiptsList || []);
        const lcLabelMap = {
            active: t.lifecycle_active || (currentLang !== 'ru' ? 'Active' : 'Активен'),
            partially_refunded: t.lifecycle_partially_refunded || (currentLang !== 'ru' ? 'Partial Refund' : 'Частичный возврат'),
            refunded: t.lifecycle_refunded || (currentLang !== 'ru' ? 'Refunded' : 'Возврат'),
            voided: t.lifecycle_voided || (currentLang !== 'ru' ? 'Voided' : 'Аннулирован'),
        };
        return { currentLang, t, payMethodMap, filtered, lcLabelMap };
    }

    async function loadExportRows() {
        const currentLang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
        const bt = window.businessTranslations || {};
        const t = bt[currentLang] || bt.en || {};
        if (panelState.receiptsTotalMatched > panelState.currentReceiptsList.length) {
            const tpl = t.exporting_progress || (currentLang !== 'ru' ? 'Preparing export… ({n})' : 'Подготовка экспорта… ({n})');
            window.showToast(
                tpl.replace('{n}', String(panelState.receiptsTotalMatched)),
                'info'
            );
        }
        return await fetchAllReceiptsForExport();
    }

    async function exportFilteredReceiptsXlsx() {
        setExportMenuOpen(false);
        if (!panelState.isManagerOrOwner) return;
        if (panelState.isExportingReceipts || !hasCurrentReceiptPage()) return;
        panelState.isExportingReceipts = true;
        updateExportMenuState();
        try {
            const allRows = await loadExportRows();
            const { currentLang, t, payMethodMap, filtered, lcLabelMap } = getExportContext(allRows);
            if (filtered.length === 0) {
                window.showToast(t.export_csv_empty || (currentLang !== 'ru' ? 'No receipts to export' : 'Нет чеков для экспорта'), 'warning');
                return;
            }

            const receiptRows = [];
            const itemRows = [];

            for (const r of filtered) {
                const lc = getLifecycleStatus(r);
                const receiptNum = r.receipt_number ? `#RCP-${r.receipt_number}` : `#${String(r.id).slice(0, 8).toUpperCase()}`;
                const dateIso = toSafeIsoDate(r.purchase_date);
                const binding = r.delivery_channel === 'buyer_pass' ? 'Valuon Pass' : r.status === 'verified'
                    ? (t.status_verified_short || 'Linked')
                    : (t.status_pending_short || 'Pending');
                const payRaw = (r.payment_method || '').toLowerCase();
                const payLabel = payMethodMap[payRaw] || r.payment_method || '';
                const lineItems = Array.isArray(r.receipt_items) ? r.receipt_items : [];
                const currency = r.currency || panelState.currentShop?.currency || 'EUR';
                const grossVal = Math.round((parseFloat(r.gross_total) || 0) * 100) / 100;
                const vatVal = Math.round((parseFloat(r.vat_amount) || 0) * 100) / 100;
                const netVal = r.net_total != null && Number.isFinite(parseFloat(r.net_total))
                    ? Math.round(parseFloat(r.net_total) * 100) / 100
                    : Math.max(0, Math.round((grossVal - vatVal) * 100) / 100);
                const refundedVal = Math.round((parseFloat(r.refunded_amount) || 0) * 100) / 100;
                const netRevenueVal = Math.round(getNetReceiptRevenue(r) * 100) / 100;
                const totalUnits = lineItems.reduce((sum, it) => sum + Math.max(1, parseInt(it.qty, 10) || 1), 0);

                const phoneExport = r.customer_phone ? formatPhoneDisplay(r.customer_phone) : '';
                const emailExport = (r.customer_email && !/@telegram\.valuon\.local$/i.test(String(r.customer_email).trim()))
                    ? String(r.customer_email).trim()
                    : '';
                receiptRows.push([
                    receiptNum,
                    r.location_receipt_code || '',
                    r.location_name || '',
                    r.issued_by_name || '',
                    r.issued_by_role || '',
                    dateIso,
                    emailExport,
                    phoneExport,
                    binding,
                    lcLabelMap[lc] || lc,
                    payLabel,
                    r.pos_serial || '',
                    totalUnits,
                    netVal,
                    vatVal,
                    grossVal,
                    refundedVal,
                    netRevenueVal,
                    currency,
                    r.status_reason || '',
                ]);

                for (const it of lineItems) {
                    const qty = Math.max(1, parseInt(it.qty, 10) || 1);
                    const refQty = Math.max(0, parseInt(it.refunded_qty, 10) || 0);
                    const lineGross = Math.round((parseFloat(it.gross_total) || 0) * 100) / 100;
                    const lineVat = Math.round((parseFloat(it.vat_amount) || 0) * 100) / 100;
                    const lineNet = it.net_total != null && Number.isFinite(parseFloat(it.net_total))
                        ? Math.round(parseFloat(it.net_total) * 100) / 100
                        : Math.max(0, Math.round((lineGross - lineVat) * 100) / 100);
                    const unitPrice = it.unit_price != null && Number.isFinite(parseFloat(it.unit_price))
                        ? parseFloat(it.unit_price)
                        : lineGross / qty;
                    const vatRate = it.vat_rate != null && Number.isFinite(parseFloat(it.vat_rate))
                        ? parseFloat(it.vat_rate)
                        : 0;
                    const discountRate = it.discount_rate != null && Number.isFinite(parseFloat(it.discount_rate))
                        ? parseFloat(it.discount_rate)
                        : 0;
                    const itemKindLabel = it.item_kind === 'service'
                        ? (t.kind_service || (currentLang !== 'ru' ? 'Service' : 'Услуга'))
                        : (t.kind_product || (currentLang !== 'ru' ? 'Product' : 'Товар'));
                    const categoryVal = it.category || '';
                    const warrantyMonths = Math.max(0, parseInt(it.warranty_months, 10) || 0);
                    const warrantyDays = Math.max(0, parseInt(it.warranty_days, 10) || 0);

                    itemRows.push([
                        receiptNum,
                        r.location_receipt_code || '',
                        r.location_name || '',
                        r.issued_by_name || '',
                        r.issued_by_role || '',
                        dateIso,
                        emailExport,
                        phoneExport,
                        it.item_name || '',
                        itemKindLabel,
                        categoryVal,
                        qty,
                        refQty,
                        unitPrice,
                        discountRate,
                        vatRate,
                        lineNet,
                        lineVat,
                        lineGross,
                        warrantyMonths,
                        warrantyDays,
                        currency,
                        lcLabelMap[lc] || lc,
                    ]);
                }
            }

            const { buildXlsxBlob } = await loadXlsxExport();
            const blob = buildXlsxBlob([
                {
                    name: t.export_sheet_receipts || (currentLang !== 'ru' ? 'Receipts' : 'Чеки'),
                    columns: [
                        { header: t.csv_col_number || 'Receipt #', minWidth: 16 },
                        { header: t.csv_col_location_code || (currentLang !== 'ru' ? 'Location Code' : 'Код точки'), minWidth: 14 },
                        { header: t.csv_col_location || (currentLang !== 'ru' ? 'Location' : 'Точка'), minWidth: 18 },
                        { header: t.csv_col_issued_by || (currentLang !== 'ru' ? 'Issued By' : 'Выписал'), minWidth: 18 },
                        { header: t.csv_col_issued_by_role || (currentLang !== 'ru' ? 'Role' : 'Роль'), minWidth: 12 },
                        { header: t.csv_col_date || 'Date', minWidth: 13 },
                        { header: t.csv_col_email || 'Customer Email', minWidth: 24 },
                        { header: t.csv_col_phone || 'Customer Phone', minWidth: 18 },
                        { header: t.csv_col_binding || 'Binding', minWidth: 14 },
                        { header: t.csv_col_lifecycle || 'Receipt Status', minWidth: 18 },
                        { header: t.csv_col_payment || 'Payment', minWidth: 12 },
                        { header: t.csv_col_register || 'Register', minWidth: 14 },
                        { header: t.csv_col_items_count || 'Items Qty', type: 'int', minWidth: 13 },
                        { header: t.csv_col_net || 'Net', type: 'money', minWidth: 13 },
                        { header: t.csv_col_vat || 'VAT', type: 'money', minWidth: 12 },
                        { header: t.csv_col_gross || 'Gross Total', type: 'money', minWidth: 14 },
                        { header: t.csv_col_refunded || 'Refunded', type: 'money', minWidth: 13 },
                        { header: t.csv_col_net_revenue || 'Net Revenue', type: 'money', minWidth: 14 },
                        { header: t.csv_col_currency || 'Currency', minWidth: 10 },
                        { header: t.csv_col_reason || 'Reason', minWidth: 22 },
                    ],
                    rows: receiptRows,
                },
                {
                    name: t.export_sheet_items || (currentLang !== 'ru' ? 'Line Items' : 'Позиции'),
                    columns: [
                        { header: t.csv_col_number || 'Receipt #', minWidth: 16 },
                        { header: t.csv_col_location_code || (currentLang !== 'ru' ? 'Location Code' : 'Код точки'), minWidth: 14 },
                        { header: t.csv_col_location || (currentLang !== 'ru' ? 'Location' : 'Точка'), minWidth: 18 },
                        { header: t.csv_col_issued_by || (currentLang !== 'ru' ? 'Issued By' : 'Выписал'), minWidth: 18 },
                        { header: t.csv_col_issued_by_role || (currentLang !== 'ru' ? 'Role' : 'Роль'), minWidth: 12 },
                        { header: t.csv_col_date || 'Date', minWidth: 13 },
                        { header: t.csv_col_email || 'Customer Email', minWidth: 24 },
                        { header: t.csv_col_phone || 'Customer Phone', minWidth: 18 },
                        { header: t.xlsx_item_col_name || (currentLang !== 'ru' ? 'Item' : 'Позиция'), minWidth: 26 },
                        { header: t.xlsx_item_col_type || (currentLang !== 'ru' ? 'Type' : 'Тип'), minWidth: 12 },
                        { header: t.xlsx_item_col_category || (currentLang !== 'ru' ? 'Category' : 'Категория'), minWidth: 16 },
                        { header: t.xlsx_item_col_qty || 'Qty', type: 'int', minWidth: 10 },
                        { header: t.xlsx_item_col_refunded_qty || 'Refunded Qty', type: 'int', minWidth: 14 },
                        { header: t.xlsx_item_col_unit_price || 'Unit Price', type: 'number', minWidth: 13 },
                        { header: t.xlsx_item_col_discount_rate || (currentLang !== 'ru' ? 'Discount %' : 'Скидка %'), type: 'number', minWidth: 12 },
                        { header: t.xlsx_item_col_vat_rate || 'VAT %', type: 'number', minWidth: 10 },
                        { header: t.csv_col_net || 'Net', type: 'money', minWidth: 13 },
                        { header: t.csv_col_vat || 'VAT', type: 'money', minWidth: 12 },
                        { header: t.csv_col_gross || 'Gross Total', type: 'money', minWidth: 14 },
                        { header: t.xlsx_item_col_warranty || 'Warranty (mo.)', type: 'int', minWidth: 15 },
                        { header: t.xlsx_item_col_warranty_days || (currentLang !== 'ru' ? 'Warranty (days)' : 'Гарантия (дн.)'), type: 'int', minWidth: 15 },
                        { header: t.csv_col_currency || 'Currency', minWidth: 10 },
                        { header: t.csv_col_lifecycle || 'Receipt Status', minWidth: 18 },
                    ],
                    rows: itemRows,
                },
            ]);

            const todayStr = new Date().toISOString().slice(0, 10);
            triggerBlobDownload(blob, `valuon-receipts-${todayStr}.xlsx`);
            const doneTpl = t.export_xlsx_done || (currentLang !== 'ru' ? 'Excel downloaded ({n} receipts)' : 'Excel-файл скачан (чеков: {n})');
            window.showToast(doneTpl.replace('{n}', String(filtered.length)), 'success');
        } catch (err) {
            logError('biz:exportXlsx', err);
            const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
            window.showToast(window.t('toast_export_failed'), 'error');
        } finally {
            panelState.isExportingReceipts = false;
            updateExportMenuState();
        }
    }

    async function exportFilteredReceiptsCsv() {
        setExportMenuOpen(false);
        if (!panelState.isManagerOrOwner) return;
        if (panelState.isExportingReceipts || !hasCurrentReceiptPage()) return;
        panelState.isExportingReceipts = true;
        updateExportMenuState();
        try {
            const allRows = await loadExportRows();
            const { currentLang, t, payMethodMap, filtered, lcLabelMap } = getExportContext(allRows);
            if (filtered.length === 0) {
                window.showToast(t.export_csv_empty || (currentLang !== 'ru' ? 'No receipts to export' : 'Нет чеков для экспорта'), 'warning');
                return;
            }

            const headers = [
                t.csv_col_number || 'Receipt #',
                t.csv_col_location_code || (currentLang !== 'ru' ? 'Location Code' : 'Код точки'),
                t.csv_col_location || (currentLang !== 'ru' ? 'Location' : 'Точка'),
                t.csv_col_issued_by || (currentLang !== 'ru' ? 'Issued By' : 'Выписал'),
                t.csv_col_issued_by_role || (currentLang !== 'ru' ? 'Role' : 'Роль'),
                t.csv_col_date || 'Date',
                t.csv_col_email || 'Customer Email',
                t.csv_col_phone || 'Customer Phone',
                t.csv_col_binding || 'Binding',
                t.csv_col_lifecycle || 'Receipt Status',
                t.csv_col_payment || 'Payment',
                t.csv_col_register || 'Register',
                t.csv_col_items || 'Items',
                t.csv_col_currency || 'Currency',
                t.csv_col_net || 'Net',
                t.csv_col_vat || 'VAT',
                t.csv_col_gross || 'Gross Total',
                t.csv_col_refunded || 'Refunded',
                t.csv_col_net_revenue || 'Net Revenue',
                t.csv_col_reason || 'Reason',
            ];

            // Use semicolon (;) delimiter for European/Russian Excel compatibility,
            // and join line items with " | " so no internal delimiter splits columns.
            const DELIM = ';';
            const rows = filtered.map(r => {
                const lc = getLifecycleStatus(r);
                const receiptNum = r.receipt_number ? `#RCP-${r.receipt_number}` : `#${String(r.id).slice(0, 8).toUpperCase()}`;
                const dateIso = toSafeIsoDate(r.purchase_date);
                const binding = r.delivery_channel === 'buyer_pass' ? 'Valuon Pass' : r.status === 'verified'
                    ? (t.status_verified_short || 'Linked')
                    : (t.status_pending_short || 'Pending');
                const payRaw = (r.payment_method || '').toLowerCase();
                const payLabel = payMethodMap[payRaw] || r.payment_method || '';
                const itemsSummary = Array.isArray(r.receipt_items)
                    ? r.receipt_items
                        .map(it => {
                            const base = `${String(it.item_name || '').replace(/[;|\r\n]+/g, ' ').trim()} x${Math.max(1, parseInt(it.qty, 10) || 1)}`;
                            const disc = parseFloat(it.discount_rate) || 0;
                            const cat = it.category ? ` [${String(it.category).replace(/[;|\r\n]+/g, ' ').trim()}]` : '';
                            return `${base}${disc > 0 ? ` (-${disc}%)` : ''}${cat}`;
                        })
                        .join(' | ')
                    : '';
                const grossNum = parseFloat(r.gross_total) || 0;
                const vatNum = parseFloat(r.vat_amount) || 0;
                const netNum = r.net_total != null && Number.isFinite(parseFloat(r.net_total))
                    ? parseFloat(r.net_total)
                    : Math.max(0, grossNum - vatNum);
                const refundedNum = parseFloat(r.refunded_amount) || 0;
                const netRevenueNum = getNetReceiptRevenue(r);
                const phoneExport = r.customer_phone ? formatPhoneDisplay(r.customer_phone) : '';
                const emailExport = (r.customer_email && !/@telegram\.valuon\.local$/i.test(String(r.customer_email).trim()))
                    ? String(r.customer_email).trim()
                    : '';

                return [
                    receiptNum,
                    r.location_receipt_code || '',
                    r.location_name || '',
                    r.issued_by_name || '',
                    r.issued_by_role || '',
                    dateIso,
                    emailExport,
                    phoneExport,
                    binding,
                    lcLabelMap[lc] || lc,
                    payLabel,
                    r.pos_serial || '',
                    itemsSummary,
                    r.currency || panelState.currentShop?.currency || 'EUR',
                    netNum.toFixed(2),
                    vatNum.toFixed(2),
                    grossNum.toFixed(2),
                    refundedNum.toFixed(2),
                    netRevenueNum.toFixed(2),
                    r.status_reason || '',
                ].map(sanitizeCsvCell).join(DELIM);
            });

            const csvContent = '\uFEFF' + [headers.map(sanitizeCsvCell).join(DELIM), ...rows].join('\r\n');
            const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
            const todayStr = new Date().toISOString().slice(0, 10);
            triggerBlobDownload(blob, `valuon-receipts-${todayStr}.csv`);

            const doneTpl = t.export_csv_done || (currentLang !== 'ru' ? 'Exported {n} receipts' : 'Экспортировано чеков: {n}');
            window.showToast(doneTpl.replace('{n}', String(filtered.length)), 'success');
        } catch (err) {
            logError('biz:exportCsv', err);
            const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
            window.showToast(window.t('toast_export_failed'), 'error');
        } finally {
            panelState.isExportingReceipts = false;
            updateExportMenuState();
        }
    }

    async function fetchAllReceiptsForExport() {
        const { currentClient, currentShop, currentReceiptsList, receiptsTotalMatched } = panelState;
        if (!currentClient || !currentShop?.id) return [];
        const shopId = currentShop.id;
        const filters = currentReceiptPageFilters();
        if (hasCurrentReceiptPage() && currentReceiptsList.length >= receiptsTotalMatched) {
            return currentReceiptsList.slice();
        }
        const BATCH = 100;
        const MAX_ROWS = 50000;
        const all = [];
        for (let offset = 0; offset < MAX_ROWS; offset += BATCH) {
            const { rows, total } = await fetchReceiptsPage(currentClient, shopId, { ...filters, offset, limit: BATCH });
            all.push(...rows);
            if (rows.length < BATCH || offset + rows.length >= total) break;
        }
        return all;
    }

    return { xlsx: exportFilteredReceiptsXlsx, csv: exportFilteredReceiptsCsv };
}
