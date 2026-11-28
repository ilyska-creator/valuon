const DEVICE_TYPES = [
    { value: 'laptop', icon: 'fa-laptop', emoji: '💻', ru: 'Ноутбук', en: 'Laptop' },
    { value: 'phone', icon: 'fa-mobile-screen-button', emoji: '📱', ru: 'Смартфон', en: 'Phone' },
    { value: 'tablet', icon: 'fa-tablet-screen-button', emoji: '📟', ru: 'Планшет', en: 'Tablet' },
    { value: 'watch', icon: 'fa-stopwatch', emoji: '⌚', ru: 'Часы', en: 'Watch' },
    { value: 'headphones', icon: 'fa-headphones-simple', emoji: '🎧', ru: 'Наушники', en: 'Headphones' },
    { value: 'camera', icon: 'fa-camera', emoji: '📷', ru: 'Камера', en: 'Camera' },
    { value: 'console', icon: 'fa-gamepad', emoji: '🎮', ru: 'Консоль', en: 'Console' },
    { value: 'tv', icon: 'fa-tv', emoji: '📺', ru: 'Телевизор', en: 'TV' },
    { value: 'monitor', icon: 'fa-display', emoji: '🖥️', ru: 'Монитор', en: 'Monitor' },
    { value: 'speaker', icon: 'fa-volume-high', emoji: '🔊', ru: 'Колонка', en: 'Speaker' },
    { value: 'printer', icon: 'fa-print', emoji: '🖨️', ru: 'Принтер', en: 'Printer' },
    { value: 'appliance', icon: 'fa-blender', emoji: '🏠', ru: 'Бытовая техника', en: 'Appliance' },
    { value: 'furniture', icon: 'fa-couch', emoji: '🛋️', ru: 'Мебель', en: 'Furniture' },
    { value: 'clothing', icon: 'fa-shirt', emoji: '👕', ru: 'Одежда', en: 'Clothing' },
    { value: 'shoes', icon: 'fa-shoe-prints', emoji: '👟', ru: 'Обувь', en: 'Shoes' },
    { value: 'bag', icon: 'fa-bag-shopping', emoji: '🎒', ru: 'Сумка', en: 'Bag' },
    { value: 'jewelry', icon: 'fa-gem', emoji: '💍', ru: 'Украшения', en: 'Jewelry' },
    { value: 'bicycle', icon: 'fa-bicycle', emoji: '🚲', ru: 'Велосипед', en: 'Bicycle' },
    { value: 'car', icon: 'fa-car', emoji: '🚗', ru: 'Автомобиль', en: 'Car' },
    { value: 'sport', icon: 'fa-dumbbell', emoji: '🏋️', ru: 'Спортинвентарь', en: 'Sports gear' },
    { value: 'instrument', icon: 'fa-music', emoji: '🎸', ru: 'Муз. инструмент', en: 'Instrument' },
    { value: 'tool', icon: 'fa-screwdriver-wrench', emoji: '🔧', ru: 'Инструменты', en: 'Tools' },
    { value: 'toy', icon: 'fa-puzzle-piece', emoji: '🧸', ru: 'Игрушка', en: 'Toy' },
    { value: 'other', icon: 'fa-box-open', emoji: '📦', ru: 'Другое', en: 'Other' }
];

const SERVICE_TYPES = [
    { value: 'svc_repair', icon: 'fa-screwdriver-wrench', emoji: '🔧', ru: 'Ремонт техники', en: 'Tech Repair' },
    { value: 'svc_auto', icon: 'fa-car-burst', emoji: '🚗', ru: 'Авто / мотосервис', en: 'Auto Service' },
    { value: 'svc_install', icon: 'fa-plug-circle-check', emoji: '⚡', ru: 'Установка и монтаж', en: 'Installation' },
    { value: 'svc_home', icon: 'fa-house-chimney-crack', emoji: '🏠', ru: 'Ремонт дома', en: 'Home Repair' },
    { value: 'svc_medical', icon: 'fa-stethoscope', emoji: '🩺', ru: 'Медицина и стоматология', en: 'Medical & Dental' },
    { value: 'svc_beauty', icon: 'fa-scissors', emoji: '✂️', ru: 'Красота и уход', en: 'Beauty & Care' },
    { value: 'svc_cleaning', icon: 'fa-broom', emoji: '🧹', ru: 'Клининг и химчистка', en: 'Cleaning & Laundry' },
    { value: 'svc_delivery', icon: 'fa-truck-fast', emoji: '🚚', ru: 'Доставка', en: 'Delivery' },
    { value: 'svc_consulting', icon: 'fa-headset', emoji: '💬', ru: 'Консультация / IT', en: 'Consulting / IT' },
    { value: 'svc_other', icon: 'fa-briefcase', emoji: '🛠️', ru: 'Другая услуга', en: 'Other Service' }
];

const ALL_ITEM_TYPES = [...DEVICE_TYPES, ...SERVICE_TYPES];

window.DEVICE_ICONS = ALL_ITEM_TYPES.reduce((map, t) => {
    map[t.value] = t.icon;
    return map;
}, {});

function deviceTypeList(lang, listOptions) {
    const key = lang === 'en' ? 'en' : 'ru';
    const locale = key === 'en' ? 'en' : 'ru';
    const opts = listOptions || {};
    const withEmoji = !opts.noEmoji;
    const kind = opts.kind || 'product';
    if (kind === 'all') {
        return ALL_ITEM_TYPES.map((t) => ({ value: t.value, label: withEmoji ? `${t.emoji} ${t[key]}` : t[key] }));
    }
    const source = kind === 'service' ? SERVICE_TYPES : DEVICE_TYPES;
    const otherVal = kind === 'service' ? 'svc_other' : 'other';
    const real = source.filter((t) => t.value !== otherVal);
    real.sort((a, b) => a[key].localeCompare(b[key], locale));
    const other = source.find((t) => t.value === otherVal);
    return [...real, other].filter(Boolean).map((t) => ({ value: t.value, label: withEmoji ? `${t.emoji} ${t[key]}` : t[key] }));
}

function renderDeviceTypeOptions(select, lang, options) {
    if (!select) return;
    const opts = options || {};
    const kind = opts.kind || 'product';
    const source = kind === 'service' ? SERVICE_TYPES : DEVICE_TYPES;
    const current = select.value;
    select.innerHTML = '';
    if (opts.blankLabel) {
        const blank = document.createElement('option');
        blank.value = '';
        blank.textContent = opts.blankLabel;
        select.appendChild(blank);
    }
    // Иконка через data-icon (fa-иконка) и эмодзи в тексте опции — это два
    // разных способа показать одно и то же. Если явно просят FA-иконку
    // (withIcons), эмодзи из текста убираем, чтобы не дублировать иконку.
    deviceTypeList(lang, { noEmoji: opts.withIcons, kind }).forEach(({ value, label }) => {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        if (opts.withIcons) opt.setAttribute('data-icon', deviceIconMarkup(value));
        select.appendChild(opt);
    });
    if (current && source.some((t) => t.value === current)) {
        select.value = current;
    }
}

function deviceIconMarkup(type) {
    const icon = (type && Object.prototype.hasOwnProperty.call(window.DEVICE_ICONS, type))
        ? window.DEVICE_ICONS[type]
        : window.DEVICE_ICONS.other;
    return '<i class="fa-solid ' + icon + '"></i>';
}

function getDeviceTypeLabel(code, lang) {
    if (!code) return '';
    const item = ALL_ITEM_TYPES.find((t) => t.value === code);
    if (!item) return code;
    return item[lang === 'en' ? 'en' : 'ru'] || code;
}

window.deviceTypeList = deviceTypeList;
window.renderDeviceTypeOptions = renderDeviceTypeOptions;
window.deviceIconMarkup = deviceIconMarkup;
window.getDeviceTypeLabel = getDeviceTypeLabel;
