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
    const lang = opts.lang === 'ru' ? 'ru' : 'en';
    const snap = receipt?.seller_snapshot || receipt?.sellerSnapshot || null;
    const hasSnap = Boolean(snap && typeof snap === 'object' && !Array.isArray(snap));

    if (hasSnap) {
        const biz = snap.business || {};
        const loc = snap.location || {};
        const legal = snap.legal || {};

        const businessName = cleanStr(biz.name) || cleanStr(receipt.shop_name) || cleanStr(shop.shop_name) || cleanStr(shop.shopName) || '';
        const branchName = cleanStr(loc.name) || cleanStr(receipt.location_name) || cleanStr(receipt.locationName) || null;
        const showBranchName = Boolean(branchName && branchName.toLowerCase() !== businessName.toLowerCase());

        const address = cleanStr(loc.address) || cleanStr(receipt.address) || null;
        const country = cleanStr(loc.country) || cleanStr(biz.country) || cleanStr(receipt.country) || null;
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
            legacyTaxId: cleanStr(receipt.tax_id) || null,
            legalLines,
        };
    }

    // Legacy v1-v3 fallback (unchanged behavior)
    const businessName = cleanStr(receipt.shop_name) || cleanStr(shop.shop_name) || cleanStr(shop.shopName) || '';
    const branchName = cleanStr(receipt.location_name) || cleanStr(receipt.locationName) || null;
    const showBranchName = Boolean(branchName && branchName.toLowerCase() !== businessName.toLowerCase());
    const address = cleanStr(receipt.address) || cleanStr(shop.address) || null;
    const country = cleanStr(receipt.country) || cleanStr(shop.country) || null;
    const phone = cleanStr(receipt.location_phone) || cleanStr(receipt.locationPhone) || cleanStr(shop.contact_phone) || null;
    const email = cleanStr(receipt.location_email) || cleanStr(receipt.locationEmail) || cleanStr(shop.contact_email) || null;

    return {
        hasSnapshot: false,
        businessName,
        branchName,
        showBranchName,
        address,
        country,
        phone,
        email,
        website: cleanStr(shop.website) || null,
        legacyTaxId: cleanStr(receipt.tax_id) || cleanStr(shop.tax_id) || cleanStr(shop.taxId) || null,
        legalLines: [],
    };
}
