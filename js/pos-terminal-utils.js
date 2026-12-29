// Shared POS register storage key and selection algorithm used by both
// regular cashier (business-panel.js), Quick POS (business-quick-pos.js),
// and automated regression tests (tests/quick-pos-terminal.mjs).

export const POS_STORAGE_PREFIX = 'valuon-biz-pos:';
export const POS_EXPLICIT_NONE = '__none__';

export function buildPosStorageKey({ userId, shopId, locationId }) {
    if (!shopId) return '';
    const uid = userId ? `${userId}:` : '';
    return `${POS_STORAGE_PREFIX}${uid}${shopId}:${locationId || 'default'}`;
}

export function getVisibleTerminalsForLocation(terminals, locationId) {
    const list = Array.isArray(terminals) ? terminals : [];
    return list.filter((t) => {
        if (!t || t.is_active === false) return false;
        if (!locationId) return true;
        return !t.location_id || String(t.location_id) === String(locationId);
    });
}

/**
 * Resolves the effective POS terminal ID for a location:
 * - Explicit '' (No register) or POS_EXPLICIT_NONE -> ''
 * - Active selectedTerminalId matching this location -> selectedTerminalId
 * - Saved terminal ID matching an active register in this location -> savedRaw
 * - Saved terminal ID that is no longer available -> '' (do not silently pick another)
 * - No prior choice: auto-select only when exactly 1 active register exists; otherwise ''
 */
export function resolveEffectiveTerminalId({ terminals, locationId, selectedTerminalId, savedRaw }) {
    const active = getVisibleTerminalsForLocation(terminals, locationId);
    if (active.length === 0) return '';
    if (selectedTerminalId === '') return '';
    if (selectedTerminalId && active.some((t) => String(t.id) === String(selectedTerminalId))) {
        return String(selectedTerminalId);
    }
    if (savedRaw === POS_EXPLICIT_NONE) {
        return '';
    }
    if (savedRaw) {
        return active.some((t) => String(t.id) === String(savedRaw)) ? String(savedRaw) : '';
    }
    return active.length === 1 ? String(active[0].id) : '';
}
