import { logError } from './security.js?v=202612261546';
import { isTelegramMiniApp } from './telegram-miniapp.js?v=202612261546';

async function saveBlobFile(blob, filename, notify, lang) {
    if (isTelegramMiniApp()) {
        try {
            const file = new File([blob], filename, { type: blob.type || 'text/calendar' });
            if (typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
                await navigator.share({ files: [file], title: filename });
                return true;
            }
        } catch (err) {
            if (err?.name === 'AbortError') return false;
        }
        notify(TMA_DOWNLOAD_HINTS[lang] || TMA_DOWNLOAD_HINTS.en, 'info');
        return false;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return true;
}

const SUMMARY_TEMPLATES = {
    en: 'Warranty expires: {name}',
    ru: 'Гарантия истекает: {name}',
    et: 'Garantii aegub: {name}',
    de: 'Garantie läuft ab: {name}',
    fr: 'Fin de garantie : {name}',
    es: 'La garantía vence: {name}'
};

const REMINDER_LABELS = {
    en: 'Warranty reminder',
    ru: 'Напоминание о гарантии',
    et: 'Garantii meeldetuletus',
    de: 'Garantieerinnerung',
    fr: 'Rappel de garantie',
    es: 'Recordatorio de garantía'
};

const STORE_LABELS = {
    en: 'Store',
    ru: 'Магазин',
    et: 'Pood',
    de: 'Geschäft',
    fr: 'Magasin',
    es: 'Tienda'
};

const SERIAL_LABELS = {
    en: 'Serial number',
    ru: 'Серийный номер',
    et: 'Seerianumber',
    de: 'Seriennummer',
    fr: 'Numéro de série',
    es: 'Número de serie'
};

const ITEM_FALLBACK_LABELS = {
    en: 'Item',
    ru: 'Товар',
    et: 'Toode',
    de: 'Artikel',
    fr: 'Article',
    es: 'Artículo'
};

const TMA_DOWNLOAD_HINTS = {
    en: 'Open Valuon in your browser to download the calendar file',
    ru: 'Откройте Valuon в браузере, чтобы скачать файл календаря',
    et: 'Kalendrifaili allalaadimiseks ava Valuon brauseris',
    de: 'Öffne Valuon im Browser, um die Kalenderdatei herunterzuladen',
    fr: 'Ouvrez Valuon dans votre navigateur pour télécharger le fichier calendrier',
    es: 'Abre Valuon en tu navegador para descargar el archivo de calendario'
};

function currentLang() {
    return (window.getValuonLang ? window.getValuonLang() : 'en');
}

function currentT() {
    const lang = currentLang();
    return window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
}

function parseDateOnly(dateStr) {
    if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(dateStr)) return null;
    const [year, month, day] = dateStr.slice(0, 10).split('-').map(Number);
    if (!year || !month || !day) return null;
    const dt = new Date(year, month - 1, day);
    if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) return null;
    return dt;
}

function icsEscape(text) {
    return String(text == null ? '' : text)
        .replace(/\\/g, '\\\\')
        .replace(/;/g, '\\;')
        .replace(/,/g, '\\,')
        .replace(/\r\n|\r|\n/g, '\\n')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

function formatDateValue(date) {
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    return `${date.getFullYear()}${mm}${dd}`;
}

function formatDateTimeStamp(date) {
    return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function foldICSLine(line) {
    const encoder = new TextEncoder();
    const segments = [];
    let buffer = '';
    let octets = 0;

    for (const ch of line) {
        const size = encoder.encode(ch).length;
        if (buffer && octets + size > 75) {
            segments.push(buffer);
            buffer = ' ';
            octets = 1;
        }
        buffer += ch;
        octets += size;
    }

    if (buffer) segments.push(buffer);
    return segments.join('\r\n');
}

function slugify(text) {
    return String(text || '')
        .replace(/[^\p{L}\p{N}\s-]/gu, '')
        .trim()
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .slice(0, 40)
        .replace(/^-+|-+$/g, '');
}

function buildVEventLines(item, lang) {
    const endDate = parseDateOnly(item?.warranty_end_date);
    if (!endDate) return null;

    const name = String(item.name || item.item_name || '').trim() || (ITEM_FALLBACK_LABELS[lang] || ITEM_FALLBACK_LABELS.en);
    const store = String(item.store_name || item.shop_name || '').trim();
    const serial = String(item.serial_number || '').trim();

    const summary = (SUMMARY_TEMPLATES[lang] || SUMMARY_TEMPLATES.en).replace('{name}', () => name);

    const descParts = [];
    if (store) descParts.push(`${STORE_LABELS[lang] || STORE_LABELS.en}: ${store}`);
    if (serial) descParts.push(`${SERIAL_LABELS[lang] || SERIAL_LABELS.en}: ${serial}`);
    const description = descParts.map(icsEscape).join('\\n');

    const endPlusOne = new Date(endDate.getTime());
    endPlusOne.setDate(endPlusOne.getDate() + 1);

    const safeUidBase = item.id
        ? String(item.id).replace(/[^A-Za-z0-9._-]/g, '')
        : `${formatDateValue(endDate)}-${slugify(item.name || item.item_name || 'item') || 'warranty'}`;

    const today = new Date();
    const daysUntilEnd = Math.round(
        (Date.UTC(endDate.getFullYear(), endDate.getMonth(), endDate.getDate()) -
         Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000
    );
    let alarmTrigger;
    if (daysUntilEnd >= 7) {
        alarmTrigger = '-P7D';
    } else if (daysUntilEnd > 0 || today.getHours() < 9) {
        alarmTrigger = 'PT9H';
    } else {
        const nextHour = Math.min(23, today.getHours() + 1);
        const nextMin = today.getHours() >= 23 ? Math.min(59, today.getMinutes() + 5) : 0;
        alarmTrigger = nextMin > 0 ? `PT${nextHour}H${nextMin}M` : `PT${nextHour}H`;
    }

    const lines = [
        'BEGIN:VEVENT',
        `UID:${safeUidBase}@valuon.online`,
        `DTSTAMP:${formatDateTimeStamp(new Date())}`,
        `DTSTART;VALUE=DATE:${formatDateValue(endDate)}`,
        `DTEND;VALUE=DATE:${formatDateValue(endPlusOne)}`,
        `SUMMARY:${icsEscape(summary)}`
    ];
    if (description) lines.push(`DESCRIPTION:${description}`);
    lines.push(
        'BEGIN:VALARM',
        `TRIGGER:${alarmTrigger}`,
        'ACTION:DISPLAY',
        `DESCRIPTION:${icsEscape(REMINDER_LABELS[lang] || REMINDER_LABELS.en)}`,
        'END:VALARM',
        'END:VEVENT'
    );
    return lines;
}

export function buildICS(item) {
    const lang = currentLang();
    const eventLines = buildVEventLines(item, lang);
    if (!eventLines) return null;

    const lines = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        `PRODID:-//Valuon//Valuon Warranty Reminder//${lang.toUpperCase()}`,
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        ...eventLines,
        'END:VCALENDAR'
    ];

    return lines.map(foldICSLine).join('\r\n') + '\r\n';
}

export function buildBatchICS(items) {
    const lang = currentLang();
    const allEventLines = [];
    let count = 0;

    for (const item of (items || [])) {
        const ev = buildVEventLines(item, lang);
        if (ev) {
            allEventLines.push(...ev);
            count++;
        }
    }
    if (count === 0) return null;

    const lines = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        `PRODID:-//Valuon//Valuon Warranty Reminders//${lang.toUpperCase()}`,
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        ...allEventLines,
        'END:VCALENDAR'
    ];

    return { content: lines.map(foldICSLine).join('\r\n') + '\r\n', count };
}

export function downloadAllICS(items) {
    const lang = currentLang();
    const t = currentT();
    const notify = (msg, type) => {
        if (typeof showToast === 'function') showToast(msg, type);
    };

    try {
        const result = buildBatchICS(items);
        if (!result || result.count === 0) {
            notify(t.calendar_all_empty || (lang === 'ru' ? 'Нет активных гарантий для экспорта' : 'No active warranties to export'), 'warning');
            return 0;
        }

        const blob = new Blob([result.content], { type: 'text/calendar;charset=utf-8' });
        const filename = `valuon-warranties-${formatDateValue(new Date())}.ics`;
        saveBlobFile(blob, filename, notify, lang).then((saved) => {
            if (!saved) return;
            const tpl = t.calendar_all_toast || (lang === 'ru'
                ? 'Экспортировано гарантий в календарь: {n}'
                : 'Exported {n} warranties to calendar');
            notify(tpl.replace('{n}', String(result.count)), 'success');
        });
        return result.count;
    } catch (err) {
        logError('calendar:exportAll', err);
        notify(t.msg_calendar_error || (lang === 'ru'
            ? 'Не удалось создать файл календаря'
            : 'Could not create calendar file'), 'error');
        return 0;
    }
}

export function downloadICS(item) {
    const t = currentT();
    const notify = (msg, type) => {
        if (typeof showToast === 'function') showToast(msg, type);
    };
    const noWarrantyMsg = t.msg_calendar_no_warranty || (currentLang() === 'ru'
        ? 'У этого товара нет гарантии'
        : 'This item has no warranty');

    try {
        const endDate = parseDateOnly(item?.warranty_end_date);
        if (!endDate) {
            notify(noWarrantyMsg, 'warning');
            return;
        }

        const ics = buildICS(item);
        if (!ics) {
            notify(noWarrantyMsg, 'warning');
            return;
        }

        const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
        const filename = ['valuon-warranty', formatDateValue(endDate), slugify(item.name || item.item_name || '')].filter(Boolean).join('-') + '.ics';
        const lang = currentLang();
        saveBlobFile(blob, filename, notify, lang).then((saved) => {
            if (!saved) return;
            notify(t.calendar_added_toast || (lang === 'ru'
                ? 'Событие добавлено в календарь'
                : 'Event added to your calendar'), 'success');
        });
    } catch (err) {
        logError('calendar:export', err);
        notify(t.msg_calendar_error || (currentLang() === 'ru'
            ? 'Не удалось создать событие календаря'
            : 'Could not create calendar event'), 'error');
    }
}