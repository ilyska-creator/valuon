import { logError } from './security.js?v=202701020450';
import { buildBuyerReceiptOrFilter, fetchCurrentUserPhone } from './phone-utils.js?v=202701020450';

export function createPanel({
    currentClient, currentUserId, currentUserEmail, state, verifiedReceiptPdfCache,
}) {
    async function openLinkedPersonalReceipt(itemId, btn, { isCurrent } = {}) {
        const stillCurrent = () => (typeof isCurrent === 'function' ? isCurrent() : true);
        if (!stillCurrent()) return;
        let receipt = state.links.get(String(itemId));
        if (!receipt || !currentClient) return;
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};

        const iconSlot = btn?.querySelector('.sig-act-circle') || btn;
        const originalHTML = iconSlot.innerHTML;
        btn.disabled = true;
        iconSlot.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i>';

        try {
            // List queries only need the link. Resolve attachments once on demand.
            if (receipt.detailsPending) {
                const link = receipt;
                const { data, error } = await currentClient.from('receipts')
                    .select('id, item_id, revision, file_url, file_path, file_type, receipt_name, attachments, created_at')
                    .eq('id', link.id).single();
                if (error || !data) throw error || new Error('Missing receipt');
                if (state.links.get(String(itemId)) !== link) return;
                receipt = data;
                state.links.set(String(itemId), data);
                if (!stillCurrent()) return;
            }
            const { openPersonalReceiptViewer } = await import('./receipts.js?v=202701020450');
            if (!stillCurrent()) return;
            await openPersonalReceiptViewer(receipt, currentClient);
        } catch (e) {
            if (!stillCurrent()) return;
            logError('items:openLinkedReceipt', e);
            showToast(t.receipt_open_error || (lang === 'ru' ? 'Не удалось открыть файл чека' : 'Failed to open receipt file'), 'error');
        } finally {
            if (iconSlot?.isConnected) iconSlot.innerHTML = originalHTML;
            if (btn?.isConnected) btn.disabled = false;
        }
    }

    async function downloadVerifiedReceiptPDF(receiptId, btn) {
        if (!receiptId || !currentClient || (!currentUserId && !currentUserEmail)) return;
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const iconSlot = btn?.querySelector('.sig-act-circle') || btn;
        const originalHTML = iconSlot.innerHTML;
        btn.disabled = true;
        iconSlot.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i>';

        try {
            const { ensurePdfLibsLoaded, downloadReceiptPDF } = await import('./receipt-generator.js?v=202701020450');
            await ensurePdfLibsLoaded();
            let receipt = verifiedReceiptPdfCache.get(String(receiptId));

            if (!receipt) {
                const userPhone = await fetchCurrentUserPhone(currentClient, currentUserId);
                const buyerOrFilter = buildBuyerReceiptOrFilter({ userId: currentUserId, email: currentUserEmail, phone: userPhone });

                let pdfRes = buyerOrFilter
                    ? await currentClient
                        .from('business_receipts')
                        .select('id, shop_id, receipt_number, sig_version, warranty_terms, short_code, status, lifecycle_status, status_changed_at, refunded_amount, refund_pass_verified, purchase_date, customer_email, customer_phone, customer_user_id, claimed_at, gross_total, net_total, vat_amount, currency, fiscal_hash, created_at, shop_name, tax_id, address, logo_path, country, payment_method, pos_terminal_id, pos_serial, delivery_channel, location_id, location_name, location_phone, location_email, location_receipt_code, seller_snapshot, receipt_items(*)')
                        .eq('id', receiptId)
                        .or(buyerOrFilter)
                        .order('sort_order', { referencedTable: 'receipt_items', ascending: true })
                        .single()
                    : { data: null, error: new Error('Receipt not found') };

                if (pdfRes.error && pdfRes.error.code === '42703' && currentUserEmail) {
                    pdfRes = await currentClient
                        .from('business_receipts')
                        .select('id, shop_id, receipt_number, sig_version, warranty_terms, short_code, status, lifecycle_status, status_changed_at, refunded_amount, refund_pass_verified, purchase_date, customer_email, customer_phone, customer_user_id, claimed_at, gross_total, net_total, vat_amount, currency, fiscal_hash, created_at, shop_name, tax_id, address, logo_path, country, payment_method, pos_terminal_id, pos_serial, delivery_channel, location_id, location_name, location_phone, location_email, location_receipt_code, seller_snapshot, receipt_items(*)')
                        .eq('id', receiptId)
                        .eq('customer_email', currentUserEmail)
                        .order('sort_order', { referencedTable: 'receipt_items', ascending: true })
                        .single();
                }

                const { data, error } = pdfRes;
                if (error || !data) throw error || new Error('Receipt not found');
                receipt = data;

                if (!Array.isArray(receipt.receipt_items) || receipt.receipt_items.length === 0) {
                    const { data: items } = await currentClient
                        .from('receipt_items')
                        .select('*')
                        .eq('receipt_id', receipt.id)
                        .order('sort_order');
                    if (items?.length) receipt.receipt_items = items;
                }
                verifiedReceiptPdfCache.set(String(receiptId), receipt);
            }

            let shopMeta = {};
            if (receipt.shop_id) {
                try {
                    const { data: sData } = await currentClient
                        .rpc('get_shop_public_info', { p_shop_id: receipt.shop_id });
                    const row = Array.isArray(sData) ? sData[0] : sData;
                    if (row) shopMeta = row;
                } catch (_) { }
            }

            const mockShop = {
                shop_name: receipt.shop_name || shopMeta.shop_name || 'Partner Store',
                address: receipt.address || shopMeta.address || '',
                country: receipt.country || shopMeta.country || null,
                currency: receipt.currency || 'EUR',
                tax_id: receipt.tax_id || shopMeta.tax_id || '',
                logo_path: receipt.logo_path || shopMeta.logo_path || null,
                contact_email: shopMeta.contact_email || '',
                contact_phone: shopMeta.contact_phone || '',
                warranty_terms: Number(receipt.sig_version ?? 1) >= 3
                    ? (receipt.warranty_terms || '')
                    : (receipt.warranty_terms ?? shopMeta.warranty_terms ?? '')
            };
            await downloadReceiptPDF(receipt, mockShop);
        } catch (e) {
            logError('items:downloadVerifiedReceipt', e);
            showToast(
                window.t('ui_pdf_generator_is_not_available_yet'),
                'error'
            );
        } finally {
            iconSlot.innerHTML = originalHTML;
            btn.disabled = false;
        }
    }

    return { openLinkedPersonalReceipt, downloadVerifiedReceiptPDF };
}
