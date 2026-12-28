// Unified seller identity & contact display helper for PDF, /verify, Buyer Dashboard, and Business Inspector.
// Rules:
// - When receipt has seller_snapshot (v4+), NEVER fall back to live shop contacts or live shop tax_id.
// - Respect hidden contacts (null stays null).
// - Never duplicate identical business & branch names or identical physical & registered addresses.
// - Legacy receipts without seller_snapshot preserve 100% existing display behavior.

function cleanStr(val) {
    if (typeof val !== 'string') return null;
    const t = val.trim();
    return t || null;
}

export function resolveReceiptSellerDisplay(receipt = {}, shop = {}, opts = {}) {
    const rec = receipt && typeof receipt === 'object' ? receipt : {};
    const sh = shop && typeof shop === 'object' ? shop : {};
    const lang = opts?.lang === 'ru' ? 'ru' : 'en';
    const snap = rec.seller_snapshot || rec.sellerSnapshot || null;
    const hasSnap = Boolean(snap && typeof snap === 'object' && !Array.isArray(snap));

    if (hasSnap) {
        const biz = snap.business || {};
        const loc = snap.location || {};
        const legal = snap.legal || {};

        const businessName = cleanStr(biz.name) || cleanStr(rec.shop_name) || cleanStr(sh.shop_name) || cleanStr(sh.shopName) || '';
        const branchName = cleanStr(loc.name) || cleanStr(rec.location_name) || cleanStr(rec.locationName) || null;
        const showBranchName = Boolean(branchName && branchName.toLowerCase() !== businessName.toLowerCase());

        const address = cleanStr(loc.address) || cleanStr(rec.address) || null;
        const country = cleanStr(loc.country) || cleanStr(biz.country) || cleanStr(rec.country) || null;
        const phone = loc.phone_mode === 'hidden' ? null : cleanStr(loc.phone);
        const email = loc.email_mode === 'hidden' ? null : cleanStr(loc.email);
        const website = cleanStr(biz.website) || null;

        const legalName = cleanStr(legal.name);
        const regNo = cleanStr(legal.registration_number);
        const vatNo = cleanStr(legal.vat_number);
        const legalTaxId = cleanStr(legal.tax_id);
        const regAddr = cleanStr(legal.registered_address);

        const legalParts = [];
        if (legalName) {
            legalParts.push(lang === 'ru' ? `Продавец: ${legalName}` : `Sold by ${legalName}`);
        }
        if (regNo) {
            legalParts.push(lang === 'ru' ? `Рег. № ${regNo}` : `Company No. ${regNo}`);
        }
        if (vatNo) {
            legalParts.push(`VAT ${vatNo}`);
        }
        if (legalTaxId) {
            legalParts.push(lang === 'ru' ? `Налог. ID ${legalTaxId}` : `Tax ID ${legalTaxId}`);
        }

        const addrSameAsStore = Boolean(regAddr && address && regAddr.toLowerCase() === address.toLowerCase());
        const nameSameAsBiz = Boolean(legalName && businessName && legalName.toLowerCase() === businessName.toLowerCase());
        const showRegAddress = Boolean(regAddr && (!addrSameAsStore || !nameSameAsBiz || regNo || vatNo));

        const legalLines = [];
        if (legalParts.length) legalLines.push(legalParts.join(' · '));
        if (showRegAddress) {
            legalLines.push(lang === 'ru' ? `Юр. адрес: ${regAddr}` : `Registered office: ${regAddr}`);
        }

        return {
            hasSnapshot: true,
            businessName,
            branchName,
            showBranchName,
            address,
            country,
            phone,
            email,
            website,
            legacyTaxId: null,
            legalLines,
        };
    }

    // Legacy v1-v3 fallback (unchanged behavior; safe when shop is null/undefined during slow load)
    const businessName = cleanStr(rec.shop_name) || cleanStr(sh.shop_name) || cleanStr(sh.shopName) || '';
    const branchName = cleanStr(rec.location_name) || cleanStr(rec.locationName) || null;
    const showBranchName = Boolean(branchName && branchName.toLowerCase() !== businessName.toLowerCase());
    const address = cleanStr(rec.address) || cleanStr(sh.address) || null;
    const country = cleanStr(rec.country) || cleanStr(sh.country) || null;
    const phone = cleanStr(rec.location_phone) || cleanStr(rec.locationPhone) || cleanStr(sh.contact_phone) || null;
    const email = cleanStr(rec.location_email) || cleanStr(rec.locationEmail) || cleanStr(sh.contact_email) || null;

    return {
        hasSnapshot: false,
        businessName,
        branchName,
        showBranchName,
        address,
        country,
        phone,
        email,
        website: cleanStr(sh.website) || null,
        legacyTaxId: cleanStr(rec.tax_id) || cleanStr(sh.tax_id) || cleanStr(sh.taxId) || null,
        legalLines: [],
    };
}
