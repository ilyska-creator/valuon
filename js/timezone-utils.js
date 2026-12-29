// Shared IANA timezone list & CustomSelect helper for Business Registration, Settings, and Locations

export const COMMON_TIMEZONES = [
    'Europe/London',
    'Europe/Dublin',
    'Europe/Berlin',
    'Europe/Paris',
    'Europe/Madrid',
    'Europe/Rome',
    'Europe/Amsterdam',
    'Europe/Brussels',
    'Europe/Warsaw',
    'Europe/Tallinn',
    'Europe/Riga',
    'Europe/Vilnius',
    'Europe/Helsinki',
    'Europe/Bucharest',
    'Europe/Zurich',
    'Europe/Vienna',
    'Europe/Stockholm',
    'Europe/Oslo',
    'Europe/Copenhagen',
    'Europe/Prague',
    'Europe/Lisbon',
    'Europe/Athens',
    'Europe/Kyiv',
    'Europe/Istanbul',
    'America/New_York',
    'America/Chicago',
    'America/Denver',
    'America/Los_Angeles',
    'America/Toronto',
    'America/Vancouver',
    'America/Mexico_City',
    'America/Sao_Paulo',
    'Asia/Dubai',
    'Asia/Singapore',
    'Asia/Hong_Kong',
    'Asia/Tokyo',
    'Asia/Seoul',
    'Asia/Bangkok',
    'Asia/Almaty',
    'Australia/Sydney',
    'Australia/Melbourne',
    'Pacific/Auckland',
    'UTC',
];

let cachedAllTimezones = null;

export function getAllTimezones() {
    if (cachedAllTimezones) return cachedAllTimezones;
    const seen = new Set(COMMON_TIMEZONES);
    const list = [...COMMON_TIMEZONES];
    try {
        if (typeof Intl !== 'undefined' && typeof Intl.supportedValuesOf === 'function') {
            for (const tz of Intl.supportedValuesOf('timeZone')) {
                if (!seen.has(tz)) {
                    seen.add(tz);
                    list.push(tz);
                }
            }
        }
    } catch (_) {
        // Fallback to COMMON_TIMEZONES
    }
    cachedAllTimezones = list;
    return cachedAllTimezones;
}

function formatTimezoneLabel(tz) {
    if (!tz || tz === 'UTC') return 'UTC (UTC+0)';
    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: tz,
            timeZoneName: 'shortOffset',
        }).formatToParts(new Date());
        const offset = parts.find((p) => p.type === 'timeZoneName')?.value || '';
        const cleanOffset = offset.replace('GMT', 'UTC') || 'UTC';
        return `${tz.replace(/_/g, ' ')} (${cleanOffset})`;
    } catch (_) {
        return tz.replace(/_/g, ' ');
    }
}

export function populateTimezoneSelect(selectEl, { currentValue = '', emptyLabel = '', container = null } = {}) {
    if (!selectEl) return;
    const val = String(currentValue || '').trim();
    const zones = getAllTimezones();

    selectEl.innerHTML = '';
    const emptyOpt = document.createElement('option');
    emptyOpt.value = '';
    emptyOpt.textContent = emptyLabel || '—';
    selectEl.appendChild(emptyOpt);

    if (val && !zones.includes(val)) {
        const curOpt = document.createElement('option');
        curOpt.value = val;
        curOpt.textContent = formatTimezoneLabel(val);
        selectEl.appendChild(curOpt);
    }

    for (const tz of zones) {
        const opt = document.createElement('option');
        opt.value = tz;
        opt.textContent = formatTimezoneLabel(tz);
        selectEl.appendChild(opt);
    }

    selectEl.value = val;

    // Note: CustomSelect is a global lexical class (not on window.*), so check typeof CustomSelect directly.
    /* global CustomSelect */
    if (typeof CustomSelect !== 'undefined') {
        if (selectEl._cs) {
            selectEl._cs.refresh();
        } else {
            CustomSelect.init(container || selectEl.parentElement || document);
        }
    }
}
