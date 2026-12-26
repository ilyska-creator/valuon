import { drawQR } from './pass-qr.js'

const el = id => document.getElementById(id)
const duration = 300000
const products = [
    {name:'Наушники Studio Pro', price:219, quantity:1},
    {name:'Защитный чехол', price:30, quantity:1}
]
const money = value => value.toLocaleString('ru-RU', {minimumFractionDigits:2}) + ' €'
const total = () => money(products.reduce((sum, item) => sum + item.price * item.quantity, 0))
const lines = () => products.filter(item => item.quantity).map(item =>
    `<div class="row line"><span>${item.name} × ${item.quantity}</span><b>${money(item.price * item.quantity)}</b></div>`).join('')
function renderProducts() {
    el('total').textContent = total()
    el('ready').disabled = products.every(item => !item.quantity)
    if (state !== 'draft') {
        el('products').innerHTML = lines()
        return
    }
    el('products').innerHTML = products.map((item, index) =>
        `<div class="row line"><span>${item.name}<small>${money(item.price)} за шт.</small></span>
        <div class="step"><button aria-label="Уменьшить: ${item.name}" data-index="${index}" data-change="-1" ${item.quantity ? '' : 'disabled'}>−</button>
        <b>${item.quantity}</b>
        <button aria-label="Увеличить: ${item.name}" data-index="${index}" data-change="1" ${item.quantity < 99 ? '' : 'disabled'}>+</button></div></div>`).join('')
}
el('products').onclick = event => {
    const button = event.target.closest('button[data-change]')
    if (!button || state !== 'draft') return
    const {index, change} = button.dataset
    products[index].quantity += Number(change)
    renderProducts()
    el('products').querySelector(`[data-index="${index}"][data-change="${change}"]`).focus()
}
let receiptNumber = 2048
let pass
let state
let scanTimer
let receiptTime

function showError(message) {
    el('error').textContent = message
    el('error').hidden = !message
}

function render() {
    const active = state === 'active' || state === 'scanning'
    const linked = state === 'review'
    const complete = state === 'received' || state === 'receipt'
    const draft = state === 'draft'
    const ready = state === 'ready'
    renderProducts()
    el('draft').hidden = !draft
    el('customer').hidden = draft || complete
    el('reviewNote').hidden = !linked
    el('edit').hidden = draft || complete || state === 'scanning'
    el('issue').hidden = !linked && !complete
    el('active').hidden = !active
    el('result').hidden = active
    el('refresh').hidden = !active
    el('cancel').hidden = !linked
    el('newPass').hidden = !complete
    el('connect').hidden = !active && !ready
    el('linked').hidden = !linked
    el('issue').disabled = !linked
    el('issue').textContent = complete ? '✓ Чек отправлен' : 'Выпустить чек'
    el('scan').disabled = !active || state === 'scanning'
    el('entry').disabled = !active || state === 'scanning'
    el('manual').querySelector('button').disabled = !active || state === 'scanning'
    el('scan').innerHTML = state === 'scanning' ? 'Сканирование…' :
        '<i class="fa-solid fa-qrcode"></i>Сканировать QR'
    el('qr').classList.toggle('scanning', state === 'scanning')
    el('number').textContent = complete ? 'Чек № ' + receiptNumber : 'Черновик'
    if (draft || ready) {
        el('result').innerHTML = `<div class="wait enter">
            <div class="badge"><i class="fa-solid fa-qrcode"></i></div>
            <h2>${ready ? 'Чек собран' : 'Подготовка покупки'}</h2>
            <p>${ready ? 'Покажите пропуск кассиру' : 'Откройте пропуск, когда кассир закончит собирать чек.'}</p>
            <button id="openPass" class="primary" ${draft ? 'disabled' : ''}>Открыть Valuon Pass</button></div>`
        el('openPass').onclick = () => renew()
    } else if (linked) {
        el('result').innerHTML = `<div class="wait enter">
            <div class="badge"><i class="fa-solid fa-store"></i></div>
            <h2>Audio Studio</h2><p>Касса № 1 · ${total()}</p>
            <b>Ожидаем чек</b><small id="remaining"></small></div>`
    } else if (state === 'received') {
        el('result').innerHTML = `<div class="received">
            <div class="badge"><i class="fa-solid fa-check"></i></div>
            <h2>Чек получен</h2><div class="price">${total()}</div>
            <p>Audio Studio · № ${receiptNumber}</p>
            <button id="open" class="primary">Открыть чек</button></div>`
        el('open').onclick = () => {
            state = 'receipt'
            render()
        }
    } else if (state === 'receipt') {
        el('result').innerHTML = `<div class="receipt enter">
            <h2>Audio Studio</h2><small>№ ${receiptNumber} · ${receiptTime}</small>
            ${lines()}<div class="row total">Итого <b>${total()}</b></div>
            <button id="back">Назад</button></div>`
        el('back').onclick = () => {
            state = 'received'
            render()
        }
    }
}

function renew(message = '') {
    clearTimeout(scanTimer)
    const token = 'valuon:u:' + crypto.randomUUID().replaceAll('-', '')
    let code
    do {
        code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0')
    } while (code === pass?.code)
    pass = {token, code, expires: Date.now() + duration}
    state = 'active'
    drawQR(document.querySelector('canvas'), token)
    el('code').textContent = code.slice(0, 3) + ' ' + code.slice(3)
    el('entry').value = ''
    showError(message)
    render()
    tick()
    el('active').animate([{opacity:0.35},{opacity:1}], {
        duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 240
    })
}

function tick() {
    if (!pass) return
    const left = pass.expires - Date.now()
    if (left <= 0) {
        if (state === 'review') {
            prepare('ready')
            showError('Срок истёк. Товары сохранены. Откройте новый пропуск.')
        } else {
            renew('Срок действия истёк. Используйте новый пропуск.')
        }
        return
    }
    const seconds = Math.ceil(left / 1000)
    const time = String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0')
    el('timer').textContent = time
    el('bar').style.width = left / duration * 100 + '%'
    if (state === 'review') el('remaining').textContent = 'Привязка действует ещё ' + time
}

function connect(value) {
    if (!pass || Date.now() >= pass.expires) return tick()
    if (value !== pass.token && value !== pass.code) {
        showError('Код неверный или устарел. Проверьте цифры на экране покупателя.')
        return
    }
    state = 'review'
    showError('')
    render()
    tick()
}

el('scan').onclick = () => {
    const token = pass.token
    state = 'scanning'
    showError('')
    render()
    scanTimer = setTimeout(() => connect(token), 850)
}
el('entry').oninput = () => {
    const digits = el('entry').value.replace(/\D/g,'').slice(0,6)
    el('entry').value = digits.length > 3 ? digits.slice(0,3) + ' ' + digits.slice(3) : digits
    showError('')
}
el('manual').onsubmit = event => {
    event.preventDefault()
    if (state === 'active') connect(el('entry').value.replace(' ', ''))
}
el('issue').onclick = () => {
    if (state !== 'review') return
    if (Date.now() >= pass.expires) return tick()
    pass = null
    receiptTime = new Date().toLocaleString('ru-RU', {dateStyle:'short',timeStyle:'short'})
    state = 'received'
    render()
}
function prepare(next) {
    clearTimeout(scanTimer)
    pass = null
    state = next
    el('entry').value = ''
    showError('')
    render()
}
el('ready').onclick = () => prepare('ready')
el('edit').onclick = () => prepare('draft')
el('refresh').onclick = () => renew()
el('cancel').onclick = el('unlink').onclick = () => prepare('ready')
el('newPass').onclick = () => {
    receiptNumber++
    prepare('draft')
}
el('reset').onclick = () => {
    receiptNumber = 2048
    products.forEach(item => item.quantity = 1)
    prepare('draft')
}
prepare('draft')
setInterval(tick, 250)
document.addEventListener('visibilitychange', tick)
