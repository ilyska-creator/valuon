const byId = id => document.getElementById(id)
const motion = matchMedia('(prefers-reduced-motion: reduce)')
const money = value => value.toLocaleString('ru-RU') + ' €'
const today = new Date()
today.setHours(12, 0, 0, 0)
const shift = (date, days) => {
    const result = new Date(date)
    result.setDate(result.getDate() + days)
    return result
}
const iso = date => [date.getFullYear(), date.getMonth()+1, date.getDate()]
    .map(n => String(n).padStart(2,'0')).join('-')
const format = date => date.toLocaleDateString('ru-RU',{day:'numeric',month:'long',year:'numeric'})
const items = [
    {name:'MacBook Air', store:'Tech Store', price:1199, serial:'MBA-4862-XL', icon:'laptop', ink:'#5751ce', tint:'#eeedff', end:shift(today,312)},
    {name:'Pixel 9', store:'Digital Market', price:699, serial:'PX9-2814-KQ', icon:'mobile-screen-button', ink:'#117c69', tint:'#e0f7ef', end:shift(today,146)},
    {name:'Fujifilm X-T5', store:'Photo Lab', price:1490, serial:'FXT5-3901', icon:'camera', ink:'#b46b0b', tint:'#fff1d9', end:shift(today,38)}
]
let toastTimer
function notify(message) {
    clearTimeout(toastTimer)
    byId('toast').textContent = message
    byId('toast').hidden = false
    toastTimer = setTimeout(() => byId('toast').hidden = true, 2500)
}
function navigate(cash) {
    byId('cabinet').hidden = cash
    byId('checkout').hidden = !cash
    byId('purchases').setAttribute('aria-pressed', !cash)
    byId('cashier').setAttribute('aria-pressed', cash)
    const page = byId(cash ? 'checkout' : 'cabinet')
    page.classList.remove('enter')
    void page.offsetWidth
    page.classList.add('enter')
}
byId('cashier').onclick = () => navigate(true)
byId('purchases').onclick = () => navigate(false)
document.querySelectorAll('.close').forEach(button => button.onclick = () => button.closest('dialog').close())
let copyTimer
function details(item, card) {
    const info = byId('info')
    info.replaceChildren(...Array.from(card.children, node => node.cloneNode(true)))
    const expiry = document.createElement('p')
    expiry.className = 'line'
    expiry.textContent = 'Гарантия до ' + format(item.end)
    info.append(expiry)
    byId('serial').textContent = item.serial || 'Не указан'
    const copy = byId('copy')
    clearTimeout(copyTimer)
    copy.classList.remove('success')
    copy.textContent = 'Копировать'
    copy.hidden = !item.serial
    copy.onclick = async () => {
        try {
            await navigator.clipboard.writeText(item.serial)
            copy.classList.add('success')
            copy.textContent = '✓ Скопировано'
            clearTimeout(copyTimer)
            copyTimer = setTimeout(() => {
                copy.classList.remove('success')
                copy.textContent = 'Копировать'
            }, 1600)
        } catch {
            notify('Выделите номер и скопируйте вручную')
            getSelection().selectAllChildren(byId('serial'))
        }
    }
    byId('detail').showModal()
}
const cards = byId('cards')
function addCard(item) {
    const card = document.createElement('button')
    card.className = 'card'
    card.style.setProperty('--ink',item.ink)
    card.style.setProperty('--tint',item.tint)
    const days = Math.round((item.end - today)/86400000)
    const remaining = days > 0 ? days + ' дн.' : days === 0 ? 'Сегодня' : 'Истекла'
    card.innerHTML = `<div class="row"><span class="icon"><i class="fa-solid fa-${item.icon}"></i></span><span></span></div>
        <div><h3></h3><small></small></div>
        <div class="warranty"><div class="row"><span>Гарантия</span><b>${remaining}</b></div>
        <div class="rail"><div style="width:${Math.max(0,Math.min(100,days/730*100))}%"></div></div></div>`
    card.querySelector('.row span:last-child').textContent = money(item.price)
    card.querySelector('h3').textContent = item.name
    card.querySelector('small').textContent = item.store
    card.onclick = () => details(item,card)
    cards.prepend(card)
    return card
}
items.slice().reverse().forEach(addCard)
function layout(list) {
    if (cards.classList.contains('list') === list) return
    const nodes = [...cards.children].flatMap(card => [card,...card.children])
    const before = nodes.map(node => node.getBoundingClientRect())
    cards.classList.toggle('list',list)
    byId('grid').setAttribute('aria-pressed',!list)
    byId('list').setAttribute('aria-pressed',list)
    if (motion.matches) return
    const after = nodes.map(node => node.getBoundingClientRect())
    nodes.forEach((node,index) => {
        const start = before[index]
        const end = after[index]
        const parent = node.closest('.card')
        const offset = before[nodes.indexOf(parent)]
        const target = after[nodes.indexOf(parent)]
        const dx = start.left-end.left-(node===parent?0:offset.left-target.left)
        const dy = start.top-end.top-(node===parent?0:offset.top-target.top)
        node.animate([{transform:'translate('+dx+'px,'+dy+'px)'},{transform:'none'}],
            {duration:290,easing:'cubic-bezier(.2,.8,.2,1)'})
    })
}
byId('grid').onclick = () => layout(false)
byId('list').onclick = () => layout(true)

const expiry = items[2].end
byId('noticeText').textContent = items[2].name + ' · ' + format(expiry)
byId('calendar').onclick = () => {
    const panel = byId('reminders')
    panel.hidden = !panel.hidden
    byId('calendar').setAttribute('aria-expanded',!panel.hidden)
    panel.classList.add('enter')
}
const when = byId('when')
when.min = iso(today)
when.max = iso(expiry)
function updateDate() {
    byId('download').disabled = !when.value || !when.validity.valid
    byId('dateText').textContent = byId('download').disabled ? 'Выберите дату до окончания гарантии' :
        'Напоминание · ' + format(new Date(when.value+'T12:00:00'))
    byId('download').textContent = 'Скачать ICS'
}
function selectDate(id,days) {
    for(const key of ['week','month','custom']) byId(key).setAttribute('aria-pressed',key===id)
    when.hidden = id!=='custom'
    if (when.hidden) when.value = iso(shift(expiry,-days))
    else when.focus()
    updateDate()
}
byId('week').onclick = () => selectDate('week',7)
byId('month').onclick = () => selectDate('month',30)
byId('custom').onclick = () => selectDate('custom',0)
when.oninput = updateDate
selectDate('week',7)
byId('download').onclick = () => {
    const day = when.value.replaceAll('-','')
    const stamp = new Date().toISOString().replace(/[-:]/g,'').split('.')[0]+'Z'
    const ics = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Valuon//Demo//RU','BEGIN:VEVENT',
        'UID:fuji-'+day+'@valuon.online','DTSTAMP:'+stamp,'DTSTART;VALUE=DATE:'+day,
        'SUMMARY:Гарантия Fujifilm X-T5 до '+format(expiry),'END:VEVENT','END:VCALENDAR',''].join('\r\n')
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([ics],{type:'text/calendar;charset=utf-8'}))
    link.download = 'valuon-warranty.ics'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href),30000)
    byId('download').textContent = '✓ Файл календаря скачан'
}

const upload = byId('upload')
let controller, photoUrl, saveTimer
byId('add').onclick = () => {
    byId('source').hidden = false
    byId('scan').hidden = true
    byId('fields').hidden = true
    byId('save').disabled = false
    byId('save').textContent = 'Сохранить покупку'
    byId('file').value = ''
    upload.showModal()
}
upload.onclose = () => {
    controller?.abort()
    clearTimeout(saveTimer)
    if(photoUrl) URL.revokeObjectURL(photoUrl)
}
function samplePhoto() {
    const canvas = document.createElement('canvas')
    canvas.width = 400
    canvas.height = 520
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#d9d4cd'
    ctx.fillRect(0,0,400,520)
    ctx.translate(200,260)
    ctx.rotate(-.05)
    ctx.shadowBlur = 14
    ctx.shadowColor = '#0003'
    ctx.fillStyle = '#fffefa'
    ctx.fillRect(-160,-224,320,448)
    ctx.shadowBlur = 0
    ctx.textAlign = 'center'
    ctx.fillStyle = '#373938'
    ctx.font = 'bold 28px monospace'
    ctx.fillText('AUDIO STUDIO',0,-165)
    ctx.font = '18px monospace'
    const lines = ['ЧЕК № 2048',iso(today),'-----------------------','Studio Pro      60.00 €','USB-C x2        30.00 €','Чехол           30.00 €','ИТОГО          120.00 €','Спасибо за покупку!']
    lines.forEach((line,i) => ctx.fillText(line,0,-108+i*38))
    return canvas.toDataURL()
}
function progress(value) {
    byId('phase').textContent = (value<45?'Подготовка фото':'Распознавание текста')+' · '+value+'%'
    byId('bar').style.width = value+'%'
}
async function scan(file) {
    controller = new AbortController()
    const signal = controller.signal
    byId('source').hidden = true
    byId('scan').hidden = false
    byId('progress').hidden = false
    byId('scanNote').textContent = ''
    photoUrl = file ? URL.createObjectURL(file) : ''
    byId('photo').src = photoUrl || samplePhoto()
    progress(0)
    let result
    try {
        if(file) {
            const {scanReceiptFile} = await import('../js/receipt-ocr.js')
            result = await scanReceiptFile(file,{signal,onProgress:progress})
        } else {
            for(const step of [15,35,48,62,81,100]) {
                await new Promise(resolve => setTimeout(resolve,220))
                if(signal.aborted) return
                progress(step)
            }
            result = {store_name:'Audio Studio',amount:120,purchase_date:iso(shift(today,-1))}
        }
    } catch {
        if(signal.aborted) return
        byId('scanNote').textContent = 'Не удалось распознать фото. Заполните данные вручную.'
        result = {}
    }
    if(signal.aborted) return
    byId('progress').hidden = true
    byId('itemName').value = file?'':'Studio Pro · комплект'
    byId('store').value = result.store_name || ''
    byId('price').value = result.amount || ''
    byId('date').value = result.purchase_date || ''
    byId('date').max = iso(today)
    const uncertain = result.confidence?.purchase_date !== 'high'
    byId('date').parentElement.classList.toggle('warn',uncertain)
    byId('dateHint').textContent = uncertain ? 'Проверьте дату по фото' : ''
    byId('fields').hidden = false
    const missing = [...byId('fields').querySelectorAll('input')].find(input => !input.validity.valid)
    const target = missing || byId('date')
    target.focus()
}
byId('sample').onclick = () => scan()
byId('choose').onclick = () => byId('file').click()
byId('file').onchange = () => {
    const file = byId('file').files[0]
    if(file) scan(file)
}
byId('date').oninput = () => {
    byId('date').parentElement.classList.remove('warn')
    byId('dateHint').textContent = ''
}
byId('fields').onsubmit = event => {
    event.preventDefault()
    const end = new Date(byId('date').value+'T12:00:00')
    end.setFullYear(end.getFullYear()+2)
    const item = {name:byId('itemName').value,store:byId('store').value,price:Number(byId('price').value),
        end,icon:'receipt',ink:'#5751ce',tint:'#eeedff'}
    byId('save').disabled = true
    byId('save').textContent = '✓ Сохранено'
    saveTimer = setTimeout(() => {
        upload.close()
        const card = addCard(item)
        card.focus({preventScroll:true})
        card.scrollIntoView({behavior:motion.matches?'instant':'smooth',block:'center'})
        card.classList.add('flash')
    },550)
}

const goods = [
    {name:'Studio Pro',unit:60,left:1,selected:0},
    {name:'Кабель USB-C',unit:15,left:2,selected:0},
    {name:'Чехол',unit:30,left:1,selected:0}
]
let returned = 0
let total = 0
function calculate() {
    total = goods.reduce((sum,item) => sum + item.unit*item.selected,0)
    const remaining = 120-returned-total
    byId('kind').textContent = total && !remaining ? 'Полный возврат' : 'К возврату'
    byId('amount').textContent = money(total)
    byId('balance').textContent = money(remaining)
    byId('split').style.width = total/Math.max(1,120-returned)*100+'%'
    byId('refund').disabled = !total
    byId('refund').textContent = returned===120?'Чек возвращён':'Подтвердить возврат'
    goods.forEach(item => {
        item.count.textContent = item.selected
        item.minus.disabled = item.selected===0
        item.plus.disabled = item.selected===item.left
        item.note.textContent = money(item.unit)+' · '+item.left+' шт. доступно'
    })
}
for(const item of goods) {
    const row = document.createElement('div')
    row.className = 'row line'
    row.innerHTML = `<div><b>${item.name}</b><small></small></div><div class="step">
        <button aria-label="Уменьшить: ${item.name}">−</button><b>0</b>
        <button aria-label="Увеличить: ${item.name}">+</button></div>`
    item.note = row.querySelector('small')
    item.count = row.querySelector('.step b')
    item.minus = row.querySelector('button:first-child')
    item.plus = row.querySelector('button:last-child')
    item.minus.onclick = () => { item.selected--; calculate() }
    item.plus.onclick = () => { item.selected++; calculate() }
    byId('products').append(row)
}
byId('refund').onclick = () => {
    const entry = document.createElement('p')
    entry.className = 'line enter'
    entry.textContent = '✓ Возврат · '+money(total)+' · '+new Date().toLocaleTimeString('ru-RU')
    byId('history').prepend(entry)
    returned += total
    goods.forEach(item => {
        item.left -= item.selected
        item.selected = 0
    })
    calculate()
    notify('Возврат добавлен в историю')
}
calculate()
