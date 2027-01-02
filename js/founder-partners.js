// Loaded exclusively by the authenticated founder workspace.
const desk = window.frameElement.desk
const $=id=>document.getElementById(id), esc=s=>String(s??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]))
// The private directory only reaches this document after founder MFA.
const { items, request, showBusiness, reloadDirectory } = desk
const data = items.map(r => r.profile), checks = items.map(r => r.evidence)
const records = new Map(items.map(r => [r.profile.id, r]))
const dbInitial = Object.fromEntries(items.filter(r => r.progress.updated).map(r => [r.profile.id, r.progress]))
const original = new Map(items.map(r => [r.profile.id, JSON.stringify(r.progress)]))
const conflicts = new Map()
let saveTimer, pending, dirty = false
function changesForSave(includeConflicts = false) {
  const changes = []
  for (const [id, progress] of Object.entries(db)) {
    const row = records.get(id)
    if (!row || (!includeConflicts && conflicts.has(id))) continue
    if (original.get(id) === JSON.stringify(progress) && !row.linkChanged) continue
    if(![5,6].includes(progress.status) || !row.shop_id)row.enroll=false
    changes.push({id, revision:row.revision, progress:structuredClone(progress), shop_id:row.shop_id,
      enroll:!!row.enroll, resume:!!row.resume})
  }
  return changes
}
window.partnerDraft = () => changesForSave(true).map(c=>({...c,shop_name:records.get(c.id).shop_name}))
function save() {
  dirty = true
  clearTimeout(saveTimer)
  $('saved').dataset.state='busy'
  $('saved').textContent='Сохраняем…'
  saveTimer = setTimeout(flushDesk,450)
}
function syncStatus(failed=false) {
  const n=conflicts.size
  $('syncError').hidden = !failed && !n
  $('retrySave').hidden = !failed
  $('resolveConflict').hidden = !n
  $('syncText').textContent = n ? 'Конфликт версий · '+n+' · '+records.get(conflicts.keys().next().value).profile.name : 'Нет подтверждения сохранения. Повтори или скачай JSON.'
  desk.warning?.(failed || n>0)
  $('saved').dataset.state = failed || n ? 'failed' : 'ok'
  $('saved').textContent = failed || n ? 'Не всё сохранено' : 'Сохранено · '+new Date().toLocaleTimeString('ru-RU')
}
function resolveConflict() {
  const [id,remote]=conflicts.entries().next().value
  const row=records.get(id)
  openModal('Конфликт · '+row.profile.name, zone=>{
    const describe=(progress,name)=>esc(JSON.stringify({business:name,...progress},null,2))
    zone.innerHTML='<h3>В Supabase</h3><pre>'+describe(remote.progress,remote.shop_name)+'</pre>'+
      '<h3>В этой вкладке</h3><pre>'+describe(db[id],row.shop_name)+'</pre>'+
      '<button id="takeRemote">Загрузить с сервера</button><button id="takeLocal">Сохранить мою версию</button>'
    function resolve(local) {
      if(!confirm(local?'Заменить серверную версию этой карточки?':'Отменить местные изменения этой карточки?'))return
      conflicts.delete(id)
      original.set(id,JSON.stringify(remote.progress))
      row.revision=remote.revision
      if(!local){
        Object.assign(row,remote,{linkChanged:false,resume:false,enroll:false})
        if(remote.progress.updated)db[id]=remote.progress
        else delete db[id]
      }else row.linkChanged=true
      $('modal').close()
      reset(0);pick(row.profile.i);save();flushDesk()
    }
    $('takeRemote').onclick=()=>resolve(false)
    $('takeLocal').disabled=remote.progress.status===8 && db[id].status!==8
    $('takeLocal').onclick=()=>resolve(true)
  })
}
$('resolveConflict').onclick=resolveConflict
function flushDesk() {
  if(pending)return pending
  if(!dirty)return Promise.resolve(!conflicts.size)
  clearTimeout(saveTimer)
  pending = (async()=>{
    try {
      while(dirty){
        dirty=false
        const changes=changesForSave()
        if(!changes.length)break
        try {
          await request({action:'save_prospects',changes})
        } catch(err) {
          if(err.status!==409)throw err
          // The rejected transaction wrote nothing. Retry only unaffected rows.
          const latest=new Map((await request({action:'prospects'})).items.map(r=>[r.profile.id,r]))
          let isolated=false
          for(const c of changes){
            const remote=latest.get(c.id)
            if(!remote)throw err
            if(remote.revision!==c.revision || remote.progress.status===8 && c.progress.status!==8 && !c.resume){
              conflicts.set(c.id,remote)
              isolated=true
            }
          }
          if(!isolated)throw err
          dirty=true
          continue
        }
        for(const c of changes){
          const row=records.get(c.id)
          row.revision++
          original.set(c.id,JSON.stringify(c.progress))
          if(row.shop_id===c.shop_id){
            if(c.enroll){row.is_pilot=true;row.enroll=false}
            row.linkChanged=!!row.enroll
          }
          if(c.resume)row.resume=false
        }
        channel?.postMessage('saved')
      }
      syncStatus()
      return !conflicts.size
    }catch{
      dirty=true
      syncStatus(true)
      return false
    }
  })().finally(()=>{pending=null})
  return pending
}
// Notify other open founder tabs without putting contact data in browser storage.
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('valuon-founder-prospects') : null
if(channel) channel.onmessage=()=>{
  if (!window.isDirty()) {
    $('saved').textContent='Есть обновления ↻'
    $('saved').dataset.state='busy'
  }
}
window.flushDesk = flushDesk
window.isDirty = () => dirty || !!pending || conflicts.size>0
$('retrySave').onclick = flushDesk
$('reloadDesk').onclick = () => {
  if (!window.isDirty() || confirm('Загрузить данные сервера? Несохранённые изменения пропадут.')) reloadDirectory()
}
$('saved').onclick = () => { if(!window.isDirty())reloadDirectory() }
$('exportDesk').onclick = () => $('backup').click()
document.addEventListener('visibilitychange', () => { if (document.hidden) flushDesk() })

function openBusinessLink(enroll=false) {
  const b = cur, row = records.get(b.id)
  openModal(enroll?'Добавить в пилоты':'Бизнес в Valuon', zone => {
    zone.innerHTML = (enroll?'<p>Выбери зарегистрированный бизнес. Он появится в пилотах и аналитике. Настройки и заявки сохранятся.</p>':'<p>Привязка сохраняет переписку отдельно от входящих заявок. Отвязка не завершает пилот.</p>')+
      (row.shop_id ? '<div class="row"><button id="linkedBusiness" class="primary">Открыть '+esc(row.shop_name)+'</button><button id="unlinkBusiness">Отвязать</button></div>' :
      '<form class="row" id="findBusiness"><input class="grow" id="businessName" placeholder="Название или email"><button>Найти</button></form><div id="businessResults"></div>')
    async function setLink(shop) {
      if(enroll){
        if(!confirm('Добавить «'+shop.shop_name+'» в пилоты и связать с '+b.name+'?'))return
        row.enroll=true
      }
      if(row.shop_id!==shop?.id){row.is_pilot=false;row.enroll=enroll}
      row.shop_id = shop?.id ?? null
      row.shop_name = shop?.shop_name ?? null
      row.linkChanged = true
      if(enroll){
        if(st(b)!==5) Object.assign(db[b.id]??={}, {status:5,next:after(7),reviewSent:'',request:''})
        lastMove=null
        $('undoBar').hidden=true
        log('Пилот начался · '+row.shop_name)
      }else log(shop ? 'Привязан бизнес · '+row.shop_name : 'Бизнес отвязан')
      $('modal').close()
      reset(0);pick(b.i)
      await flushDesk()
      if(enroll && row.is_pilot && cur===b){card();toast('Бизнес добавлен в пилоты')}
    }
    if (row.shop_id) {
      if(enroll){
        $('unlinkBusiness').remove()
        $('linkedBusiness').textContent='Добавить · '+row.shop_name
        $('linkedBusiness').onclick=()=>setLink({id:row.shop_id,shop_name:row.shop_name})
        return
      }
      $('linkedBusiness').onclick = () => { $('modal').close(); showBusiness(row.shop_id) }
      $('unlinkBusiness').onclick = () => { if(confirm('Отвязать бизнес от контакта?')) setLink(null) }
      return
    }
    const results = $('businessResults')
    let sequence=0
    $('findBusiness').onsubmit = async e => {
      e.preventDefault()
      const current=++sequence
      results.textContent = 'Поиск…'
      try {
        const res = await request({ action:'search_shops', query:$('businessName').value, limit:20 })
        if(current!==sequence)return
        results.textContent = res.items.length ? '' : 'Нет совпадений'
        for(const shop of res.items) {
          const btn = document.createElement('button')
          btn.className='match-business'
          btn.textContent = [shop.shop_name, shop.contact_email, shop.id].filter(Boolean).join(' · ')
          btn.onclick = () => { if(enroll||confirm('Привязать '+shop.shop_name+'?')) setLink(shop) }
          results.append(btn)
        }
      } catch { if(current===sequence)results.textContent = 'Ошибка поиска. Попробуй ещё раз.' }
    }
    $('findBusiness').requestSubmit()
  })
}
const stages=['Новая','Избранное','Написал','Ответили','Демо отправлено','Пилот','Клиент','Отказ','Не писать','Нет ответа'],tabs=['Письмо','Instagram','Демо-чек','Переговоры','История','Что делать']
let db=dbInitial,cur=data[0],view=[],mode=6,tab=5,timer
function toast(s){
 const notice=$('toast')
 const container=document.querySelector('dialog[open]')||document.body
 if(notice.parentNode!==container)container.append(notice)
 notice.textContent=s
 notice.hidden=false
 clearTimeout(timer)
 timer=setTimeout(()=>notice.hidden=true,3200)
}
const londonDateFmt=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'})
const state=b=>db[b.id]||{},st=b=>state(b).status||0,date=(d=new Date())=>{const p=Object.fromEntries(londonDateFmt.formatToParts(d).map(x=>[x.type,x.value]));return p.year+'-'+p.month+'-'+p.day},due=b=>state(b).next&&state(b).next<=date()&&st(b)<7
function change(k,v){let a=db[cur.id]??={};a[k]=v;a.updated=Date.now();save()}
function log(s){change('history',[{time:Date.now(),s},...(state(cur).history||[])])}
function download(name,blob){let a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000)}
const copyTimers=new WeakMap(),copyLabels=new WeakMap()
function markCopied(btn){
 if(!btn||btn.nodeType!==1)return
 if(!copyLabels.has(btn))copyLabels.set(btn,btn.textContent)
 clearTimeout(copyTimers.get(btn))
 btn.textContent='✓ Скопировано'
 btn.classList.add('is-copied')
 copyTimers.set(btn,setTimeout(()=>{btn.textContent=copyLabels.get(btn);btn.classList.remove('is-copied')},1500))
}
function copy(s,btn){
 const done=()=>{toast('Скопировано');markCopied(btn)}
 navigator.clipboard?.writeText(s).then(done).catch(()=>{if(fallback(s))markCopied(btn)})||(fallback(s)&&markCopied(btn))
}
function fallback(s){let a=document.createElement('textarea');document.body.append(a);a.value=s;a.select();let ok=document.execCommand('copy');a.remove();toast(ok?'Скопировано':'Выдели текст и скопируй вручную');return ok}
const options=(a,n)=>a.map((s,i)=>'<option value="'+i+'" '+(n===i?'selected':'')+'>'+esc(s)+'</option>').join('')
$('stage').innerHTML='<option value="">Все статусы</option>'+options(stages)
$('city').innerHTML='<option value="">Все города</option>'+[...new Set(data.map(b=>b.city))].sort().map(c=>'<option>'+esc(c)+'</option>').join('')
const channels=['Авто','Email','Instagram','Телефон','Сайт','WhatsApp']
const first=b=>st(b)<2, stopped=b=>st(b)>=7
const labels={ready:'Можно писать',review:'Нужно проверить',consent:'Есть согласие',sole:'Требуется согласие',stop:'Не беспокоить',archive:'Нет ответа'}
function needsChannel(b){return checks[b.i].type==='corp'&&bucket(b)==='review'}
const registry='https://find-and-update.company-information.service.gov.uk/'
const lookup=b=>registry+'search/companies?q='+encodeURIComponent(b.name)
function basis(b){
 const a=state(b),r=checks[b.i]
 if(conflicts.get(b.id)?.progress.status===8)return 'stop'
 if(stopped(b))return st(b)===9?'archive':'stop'
 if(a.permission==='hold'||[3,4].includes(a.via))return 'review'
 if(a.permission==='sole')return 'sole'
 if(a.proof&&a.permission==='consent')return 'consent'
 if(a.proof&&a.permission==='corp'&&r.type!=='sole')return 'ready'
 if(r.type==='sole')return 'sole'
 return r.ok?'ready':'review'
}
function allowed(b,v){
 const k=basis(b),a=state(b)
 if(!['ready','consent'].includes(k))return false
 return v===(a.proof&&['consent','corp'].includes(a.permission)?Number(a.approved):1)&&!!({1:b.email,2:b.ig,5:b.phone})[v]
}
function via(b){return ([1,2,5].includes(state(b).via)?state(b).via:0)||Number(state(b).approved)|| (b.email?1:b.ig?2:0)}
function eligible(b){return allowed(b,via(b))}
function bucket(b){const k=basis(b);return ['ready','consent'].includes(k)&&!eligible(b)?'review':k}
function priority(b){return ({consent:0,ready:1,review:checks[b.i].type==='corp'?2:3,sole:4,archive:5,stop:6})[bucket(b)]}
function openModal(title,renderFn,{wide=false}={}){
 const m=$('modal'),body=$('modalBody')
 $('modalTitle').textContent=title
 m.classList.toggle('is-wide',!!wide)
 body.innerHTML=''
 renderFn(body)
 body.scrollTop=0
 if(!m.open){desk.dialog(true);m.showModal()}
}
function proofBar(b){
 const r=checks[b.i],k=bucket(b),v=via(b)
 const title=r.type==='sole'?'Sole trader':r.type==='corp'?r.name:r.name?'Кандидат · '+r.name:'Юрлицо не подтверждено'
 return `<div class="proof-bar ${eligible(b)?'pass':''}"><div class="proof-bar-text"><strong>${labels[k]}${eligible(b)?' · '+channels[v]:''}</strong> <span>· ${esc(title)}</span></div><button type="button" id="openProofBtn">${eligible(b)?'Подробнее':'Проверить'}</button></div>`
}
function openProofModal(){
 const b=cur,r=checks[b.i],a=state(b),k=bucket(b),v=via(b)
 const urls=[[lookup(b),'Поиск в реестре'],[r.source,'Реквизиты'],[r.evidence,'Название'],[r.zip,'Индекс'],[r.email,'Email'],[r.ig,'Instagram']]
 if(r.filing)urls.push([r.filing,'Ликвидация'])
 const refs=urls.filter(([u],i)=>u&&urls.findIndex(x=>x[0]===u)===i).map(([u,t])=>link(u,t+' ↗')).join(' ')
 const title=r.type==='sole'?'Sole trader':r.type==='corp'?r.name:r.name?'Кандидат · '+r.name:'Юрлицо не подтверждено'
 const hint=stopped(b)?'Контакт на паузе.':eligible(b)?(k==='consent'?'Только в рамках записанного согласия.':a.permission==='corp'?'Канал проверен вручную.':'Общий email на домене мастерской найден на сайте.'):k==='sole'?'Дождись согласия на выбранный канал.':allowed(b,1)?'Для этой записи подходит Email. Смени канал.':r.type==='corp'?'Проверь, что аккаунт принадлежит компании.':'Сопоставь юрлицо и контакт с реквизитами сайта.'
 openModal('Проверка компании · '+b.name,body=>{
  body.innerHTML=`<div class="proof">
   <div class="proof-status ${eligible(b)?'pass':''}"><strong>${labels[k]}${eligible(b)?' · '+channels[v]:''}</strong><p style="margin:4px 0 0">${esc(hint)}</p></div>
   <b>${esc(title)}</b> ${r.num?link(registry+'company/'+r.num,'№ '+r.num+' ↗'):''}
   <small>${esc([r.status,r.kind,r.checked,r.indexed?'Статус по поисковой копии реестра':''].filter(Boolean).join(' · '))}</small>
   <p style="margin-top:8px">${esc(r.reason)} ${!Number.isInteger(r.hits)||r.hits<0?'':r.hits===0?'По бренду нет результатов.':'Результатов поиска по бренду (до 10) · '+r.hits}</p>
   <div class="refs">${refs}</div>
   <p>Email · ${r.ok?'общий адрес на домене':r.email?'есть на сайте, проверь владельца':'не подтверждён'}<br>Instagram · ${r.ig?'ссылка на сайте, проверь владельца':'не подтверждён'}</p>
   <form id="verify"><label>Решение по контакту<select id="decision">${Object.entries({auto:'По результатам проверки',hold:'Нужно проверить',sole:'Требуется согласие',corp:'Проверил компанию и её канал',consent:'Получено согласие на канал'}).filter(([x])=>x!=='corp'||r.type!=='sole').map(([x,t])=>'<option value="'+x+'" '+(a.permission===x?'selected':'')+'>'+t+'</option>').join('')}</select></label>
   <label>Канал подтверждения<select id="approved">${[1,2,5].filter(x=>x===1?b.email:x===2?b.ig:b.phone).map(x=>'<option value="'+x+'" '+(Number(a.approved||v)===x?'selected':'')+'>'+channels[x]+'</option>').join('')}</select></label>
   <label>Основание<textarea id="evidence" rows="2" placeholder="Ссылки на реестр и контакт компании или дата, источник и объём согласия">${esc(a.proof||'')}</textarea></label>
   <div class="row"><button class="primary">Сохранить проверку</button>${stopped(b)?'':'<button type="button" id="stopContact">Не беспокоить</button>'}</div></form>
   <small>Проверка по открытым данным. Уточни актуальность перед отправкой. ${link('https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/business-to-business-marketing/','Правила ICO ↗')}</small></div>`
  $('verify').onsubmit=verify
  $('verify').insertAdjacentHTML('beforeend','<p id="proofError" role="alert"></p>')
  $('evidence').oninput=e=>{
   if(r.type!=='sole'&&/https:\/\/find-and-update\.company-information\.service\.gov\.uk\/company\/[A-Z0-9]{8}\b/i.test(e.target.value)&&$('decision').value!=='corp'){
    $('decision').value='corp'
   }
  }
  bindHold($('stopContact'),()=>{$('modal').close();statusChange(8)},'danger',1300)
 })
}
function openScriptsModal(){
 openModal('Скрипты переговоров · 10 минут',body=>{
  body.innerHTML='<p class="muted">Сначала узнай, как прошёл последний возврат. Затем покажи один пример выдачи и договорись о проверке на десяти ремонтах.</p>'+scripts.map(([t,s],i)=>'<details><summary>'+esc(t)+'</summary><p class="text">'+esc(s)+'</p><button type="button" onclick="copy(scripts['+i+'][1],this)">Копировать ответ</button></details>').join('')
 })
}
function openDemoModal(){
 openModal('Демо-чек · '+cur.name,body=>{
  let p=info(cur),a=state(cur)
  body.innerHTML='<div class="demo-grid"><div class="demo-side">'+[['device','Устройство',p.device],['service','Услуга',p.service],['price','Пример цены, GBP','129.00'],['term','Пример срока',p.period]].map(([k,l,v])=>'<label>'+l+'<input maxlength="'+(k==='price'?10:31)+'" id="'+k+'" value="'+esc(a[k]||v)+'"></label>').join('')+'<small>Данные вымышлены. Уточни условия мастерской перед отправкой. Макет без подписи. QR ведёт на страницу Valuon для мастерских.</small><div class="demo-actions"><button type="button" class="primary" id="download">Скачать демо-чек · PDF</button><button type="button" id="downloadPng">PNG для Direct</button></div></div><div class="receipt" style="max-width:none;margin:0" id="sample"></div></div>'
  for(let k of ['device','service','price','term'])$(k).oninput=e=>{change(k,e.target.value);preview()}
  $('download').onclick=()=>exportDemo('pdf')
  $('downloadPng').onclick=png
  preview()
 },{wide:true})
}
function openManualModal(){
 const b=cur,a=state(b),p=info(b)
 openModal('Контакты и ручная настройка · '+b.name,body=>{
  body.innerHTML='<div class="manual-section"><h3>Контакты</h3><div class="row contact">'+link(b.url,'Сайт ↗')+(b.extra?link(b.extra,'Ещё источник ↗'):'')+(b.ig?link('https://www.instagram.com/'+b.ig+'/','@'+b.ig+' ↗'):'')+(b.email?'<button type="button" id="addr">'+esc(b.email)+' ⧉</button>':'')+(b.phone?link('tel:+44'+b.phone.replace(/\D/g,'').slice(-10),b.phone):'')+'</div></div>'+
  '<div class="manual-section"><h3>О мастерской</h3><div class="note" style="margin:0"><p>'+esc(p.note)+'</p>'+(b.why?'<small>'+esc(b.why)+'</small>':'')+'</div></div>'+
  '<div class="manual-section"><h3>Ручная правка этапа</h3><div class="fields"><label>Статус<select id="status">'+options(stages,st(b))+'</select></label><label>Канал<select id="via">'+options(channels,via(b))+'</select></label><label>Следующий контакт<input id="next" type="date" value="'+esc(a.next||'')+'"></label></div></div>'
  if(b.email)$('addr').onclick=e=>copy(b.email,e.currentTarget)
  for(const opt of [...$('via').options]){
    if(![0,1,2,5].includes(+opt.value) || (+opt.value && !({1:b.email,2:b.ig,5:b.phone})[opt.value]))opt.remove()
  }
  $('status').onchange=e=>{const n=+e.target.value;$('modal').close();statusChange(n)}
  $('next').onchange=e=>{change('next',e.target.value);work()}
  $('via').onchange=e=>{change('via',+e.target.value);work()}
 })
}
async function verify(e){
 e.preventDefault()
 if(records.get(cur.id).resume){toast("Сначала сохрани возобновление контакта");return}
 const invalid=message=>{$("proofError").textContent=message}
 let permission=$('decision').value,approved=$('approved').value,proof=$('evidence').value.trim()
 if(['consent','corp'].includes(permission)){
  if(!approved||!proof)return invalid('Укажи канал и основание')
  if(permission==='corp'&&(approved==='5'||! /https:\/\/find-and-update\.company-information\.service\.gov\.uk\/company\/[A-Z0-9]{8}\b/i.test(proof)))return invalid('Для компании добавь ссылку на карточку Companies House. WhatsApp — только по согласию.')
  change('via',Number(approved))
 }else approved=''
 change('approved',approved);change('proof',proof);change('permission',permission)
 log('Проверка · '+$('decision').selectedOptions[0].text+' '+(channels[approved]||'')+' '+proof)
 $('modal').close()
 work();if(await flushDesk())toast('Проверка сохранена')
}
function blocked(el,b){
 el.innerHTML='<section class="task"><h2>'+labels[bucket(b)]+'</h2><p>Отправка по этому каналу не рекомендована. Открой проверку компании и уточни основание для связи.</p><button type="button" onclick="openProofModal()">Открыть проверку</button></section>'
}

const pretty=v=>v?new Date(v+'T12:00:00').toLocaleDateString('ru-RU',{day:'numeric',month:'short'}):''
function after(n){const [y,m,day]=date().split('-').map(Number);return new Date(Date.UTC(y,m-1,day+n)).toISOString().slice(0,10)}
function action(b){
 let s=st(b),a=state(b)
 if(stopped(b))return stages[s]
 if(a.next>date())return pretty(a.next)
 return first(b)?(via(b)===2?'В Direct':via(b)===5?'WhatsApp':'Письмо'):['','','Проверить ответ',a.request?'Сделать чек':'Ответить','Обсудить демо','Итоги пилота','Поддержка'][s]
}
let today=[],done=0,limit=5
function updateToday(){
 done=data.filter(b=>state(b).firstSent===date()).length
 let waiting=data.filter(b=>eligible(b)&&!stopped(b)&&(due(b)||(!state(b).next&&[2,3,4,5].includes(st(b))))).sort((a,b)=>(state(a).next||'').localeCompare(state(b).next||''))
 let fresh=data.filter(b=>eligible(b)&&first(b)&&!state(b).next).sort((a,b)=>priority(a)-priority(b)||st(b)-st(a)||a.i-b.i)
 today=waiting.concat(fresh.slice(0,Math.max(0,limit-done)))
 $('plan').innerHTML='<div class="grow plan-text"><b>'+ (waiting.length?'Сначала проверь переписки':'Новые контакты на сегодня')+'</b><small>'+pretty(date())+' · '+done+' из '+limit+' · вернуться: '+waiting.length+'</small></div><progress value="'+Math.min(done,limit)+'" max="'+limit+'"></progress><button class="primary" onclick="startDay()">'+(today.length?'Открыть задачи →':'Показать всю базу')+'</button>'
}
function startDay(){reset(today.length?6:0);if(view.length)pick(view[0].i)}
function redraw(){list();card();$('list').querySelector('.on')?.scrollIntoView({block:'nearest'})}
function work(){tab=5;redraw();if(innerWidth<=850)scrollTo(0,0)}
let lastMove
function complete(label,changes){
 const b=cur,prev={...state(b)},order=view.slice(view.indexOf(b)+1)
 db[b.id]={...prev,...changes}
 log(label+' · '+channels[via(b)])
 lastMove={b,prev,post:{...state(b)},mode}
 const next=state(b).next
 $('notice').textContent=b.name+' · '+label+(next?' · вернуться '+pretty(next):'')
 $('undoBar').hidden=false
 tab=5
 list()
 if(mode===6&&!view.includes(b)){
  if(!view.length){finishDay();return}
  pick((order.find(x=>view.includes(x))||view[0]).i)
 }else{
  card()
  if(innerWidth<=850)scrollTo(0,0)
 }
}
function undoMove(){
 if(!lastMove)return
 const {b,prev,post,mode:oldMode}=lastMove
 const a=state(b)
 if(a.status===8 || prev.status===8){toast('Сними запрет вручную в настройках контакта');return}
 if(a.history!==post.history||['status','via','permission','next'].some(k=>a[k]!==post[k])){
  toast('Запись уже изменилась. Проверь историю.');return
 }
 const restored={...a}
 for(const k of Object.keys(post)){
  if(post[k]===prev[k]||a[k]!==post[k])continue
  if(k in prev)restored[k]=prev[k];else delete restored[k]
 }
 restored.updated=Date.now();db[b.id]=restored;save()
 $('undoBar').hidden=true;lastMove=null
 reset(oldMode)
 if(!view.includes(b))reset(0)
 pick(b.i);toast('Этап восстановлен')
}
function finishDay(){
 const next=data.filter(b=>eligible(b)&&state(b).next>date()).map(b=>state(b).next).sort()[0]
 $('card').innerHTML='<section class="task finish"><h2>На сегодня всё</h2><p>Первых сообщений за день · '+done+'. '+(next?'Ближайшее возвращение в очередь — '+pretty(next)+'.':'')+'</p><div class="row"><button onclick="reset(7)">Жду ответа</button><button onclick="reset(0)">Вся база</button></div></section>'
 $('list').innerHTML='<p class="note">Задачи дня выполнены</p>'
 document.body.classList.remove('detail')
 if(innerWidth<=850)scrollTo(0,0)
}
function bindMsgMeta(defaultDraft,field,isIG){
 const ta=$('msg'),meta=$('msgMeta'),rst=$('resetDraft')
 if(!ta||!meta||!rst)return
 const refresh=()=>{
  const len=ta.value.length
  meta.textContent=len+' симв.'+(isIG&&len>500?' · длинновато для Direct':'')
  meta.classList.toggle('is-long',isIG&&len>500)
  rst.hidden=ta.value===defaultDraft
 }
 ta.addEventListener('input',refresh)
 rst.onclick=()=>{ta.value=defaultDraft;change(field,defaultDraft);refresh();toast('Шаблон восстановлен')}
 refresh()
}

function updateStep(s,label,days,extra={}){
 complete(label,{via:via(cur),status:s,next:days===null?'':after(days),request:'',...extra})
}
function nextMonday(){
 const [y,m,day]=date().split('-').map(Number)
 const wd=new Date(Date.UTC(y,m-1,day)).getUTCDay()
 return after((8-wd)%7||7)
}
function postpone(days=1,label=''){
 const target=days==='mon'?nextMonday():after(days)
 complete('Отложено'+(label?' · '+label:''),{next:target})
}
const demoKey='valuon-founder-demo',posKey='valuon-founder-pos'
let demoDone={}
try{demoDone=JSON.parse(sessionStorage.getItem(demoKey)||'{}')}catch(_){}
function markDemoStep(id,step){
 demoDone[id]={...(demoDone[id]||{}),[step]:true}
 try{sessionStorage.setItem(demoKey,JSON.stringify(demoDone))}catch(_){}
}
function bindHold(btn,fn,tone='primary',ms){
 if(!btn)return
 const dur=ms??(tone==='primary'?1000:1300)
 btn.classList.add('hold-btn','hold-'+tone)
 btn.style.setProperty('--hold-ms',dur+'ms')
 btn.title='Удерживай '+(dur/1000).toFixed(1)+' сек для подтверждения'
 let t=null,done=false
 const start=e=>{
  if(e.type==='pointerdown'&&e.button!==0)return
  if(t)return
  done=false
  btn.classList.add('is-holding')
  t=setTimeout(()=>{t=null;done=true;btn.classList.remove('is-holding');fn()},dur)
 }
 const cancel=showHint=>{
  if(!t)return
  clearTimeout(t);t=null
  btn.classList.remove('is-holding')
  if(showHint&&!done)toast('Удерживай кнопку ~1 сек для подтверждения')
 }
 btn.onpointerdown=start
 btn.onpointerup=()=>cancel(true)
 btn.onpointerleave=()=>cancel(false)
 btn.onpointercancel=()=>cancel(false)
 btn.onkeydown=e=>{if((e.key==='Enter'||e.key===' ')&&!e.repeat){e.preventDefault();start(e)}}
 btn.onkeyup=e=>{if(e.key==='Enter'||e.key===' ')cancel(true)}
 btn.onclick=e=>e.preventDefault()
}
function savePos(){
 try{sessionStorage.setItem(posKey,JSON.stringify({mode,id:cur?.id||'',tab}))}catch(_){}
}
function statusChange(n){
 if(n===st(cur))return
 if(records.get(cur.id).resume && n!==8){toast('Дождись сохранения перед сменой этапа');return}
 if(st(cur)===8 && n!==0 && n!==1){toast('Для возобновления выбери «Новая» и заново проверь канал');return}
 if(n===5&&eligible(cur))return openBusinessLink(true)
 if(n>=2&&n<=6&&!eligible(cur)){toast('Сначала проверь контакт и канал');card();return}
 if(stopped(cur)&&n<7){if(!confirm('Возобновить только после проверки основания для связи?')){card();return}
 records.get(cur.id).resume=st(cur)===8
 return complete('Возобновить после проверки',{permission:'hold',approved:'',proof:'',status:n,next:'',request:''})}

 updateStep(n,stages[n],({2:5,4:3,5:7})[n]??null,n===2?{firstSent:state(cur).firstSent||date(),reminded:''}:n<2?{reminded:'',asked:'',firstSent:''}:n===3?{asked:''}:{})
}
function marked(){
 let v=tab===1?2:tab===0?1:via(cur)
 if(!first(cur))return work()
 updateStep(2,'Первое сообщение отправлено',5,{via:v,firstSent:date(),next:state(cur).next>date()?state(cur).next:after(5)})
}
function focusTask(){
 let b=cur,a=state(b),s=st(b),v=via(b),p=info(b),ig=v===2,email=v===1,el=$('content')
 let sent=stopped(b),step=first(b)?0:s===2||s===3&&!a.request?1:s===3?2:s===4?3:s===5?4:5
 const flow=['Контакт','Ответ','Пример','Обсуждение','Пилот','Клиент']
 let title='',desc='',draft='',field='',actions=[],secondary=[],tools=[],demoFirst=false
 const add=(t,f,h)=>actions.push([t,f,h]),opt=(t,f,h)=>secondary.push([t,f,h]),nav=(t,n)=>tools.push([t,()=>pane(n)])
 const sentAction=add
 const reply=()=>updateStep(3,'Получен ответ',null,{asked:''})
 const yes=()=>updateStep(3,'Запросили пример',null,{request:'yes'})
 const conversation=()=>openScriptsModal()
 if(sent){
  title='Переписка остановлена';desc='Убрано из задач. История и заметки доступны в карточке.'
 }else if(first(b)){
  title=ig?'Первое сообщение в Direct':email?'Первое письмо':'Первое сообщение'
  desc=ig?'Открой профиль, сверь город и услуги по свежим публикациям. Исправь вопрос, если нужно. Вставь текст в Direct без ссылки и вложений.':'Сверь адрес и текст. Демо отправь, когда попросят.'
  if(v===5)desc='Пиши в WhatsApp только по просьбе мастерской. Проверь номер и используй текст ниже в согласованном чате.'
  if(v===3)title='Уточни, кто отвечает за гарантии';if(v===3)desc='Позвони, если это уместно. Представься и задай вопрос ниже. Запиши результат разговора в заметки.'
  if((ig&&!b.ig)||(email&&!b.email)||((v===3||v===5)&&!b.phone)){desc='Нет подтверждённого контакта для этого канала. Выбери другой канал в карточке или проверь сайт.';title='Уточни контакт'}
  else{
   field=ig?'direct':email?'body':'opening';draft=ig?p.dm:email?p.body:p.shortDM
   if(ig)tools.push(['Только вопрос',()=>replaceDraft(p.shortDM)],['С предложением демо',()=>replaceDraft(p.dm)])
   if(v===3)add('Поговорили',reply)
   else sentAction('Я отправил · ждать 5 дней',marked)
  }
 }else if(s===2){
  if(a.reminded){title='Напоминание уже отправлено';desc=a.next>date()?'Проверь ответ '+pretty(a.next)+'. Повторно писать не нужно.':'Если ответа нет, отправь переписку в архив.'}
  else if(!due(b)&&a.next){title='Жди ответа до '+pretty(a.next);desc='Если ответят раньше, отметь результат здесь. Иначе карточка вернётся в задачи в указанную дату.'}
  else{title='Проверь, ответила ли мастерская';desc='Открой исходный чат. Если ответа нет, можно один раз напомнить о себе или закончить переписку.'
   field='reminder';draft='Hi '+b.name+' team, would a sample digital repair receipt be useful? Happy to send one over. If not, I’ll leave it here.'
   add('Напомнил · ждать 5 дней',()=>updateStep(2,'Напоминание отправлено',5,{reminded:'yes'}))
  }
  add('Получил ответ',reply);add('Попросили демо',yes)
  if(due(b)||!a.next)opt('Нет ответа · в архив',()=>updateStep(9,'Нет ответа',null),'danger')
 }else if(s===3&&!a.request){
  title='Уточни, как сейчас выдают гарантию';desc='Сохрани ответ ниже. Выбери подходящую реплику или переходи к чеку, если уже попросили пример.'
  let responses=[['Рассказали о процессе','Thanks for explaining! Would you like to see a sample receipt with '+b.name+' on it?'],['Бумажный чек','What happens if someone loses the slip? Happy to send a sample digital version if you’d like.'],['SumUp или Square','Do you already put the IMEI and warranty period on the payment receipt? Valuon runs separately. Would a quick example help?'],['RepairDesk','Does it cover everything you need when someone comes back without a receipt?']]
  field='response';draft=responses[0][1];responses.forEach(([t,x])=>tools.push([t,()=>replaceDraft(x)]))
  if(!a.asked)add('Задал вопрос · ждать 3 дня',()=>updateStep(3,'Уточнение отправлено',3,{asked:'yes'}));add('Согласились на демо',yes)
  if(a.asked){title='Проверь ответ на уточнение';desc='Не дублируй вопрос. Если согласились, подготовь пример. Если ответа нет, можно отложить или закрыть разговор.';field='';tools=[];secondary=[];opt('Нет ответа · в архив',()=>updateStep(9,'Нет ответа',null),'danger')}
 }else if(s===3){
  title='Подготовь чек для '+b.name;desc='Проверь услугу, цену и срок. Скачай '+(email?'PDF для письма':'PNG для чата')+', прикрепи вручную и отправь вместе с текстом.';demoFirst=true
  field='sampleMessage';draft='Here’s a sample for '+b.name+' using fictional details. The QR opens the Valuon product page. Would this fit the way you hand phones back?\n\nhttps://valuon.online/repair-shops'
  sentAction('Демо отправлено · ждать 3 дня',()=>updateStep(4,'Демо отправлено',3))
 }else if(s===4){
  title='Обсуди пример и предложи 10 ремонтов';desc='Узнай, что мешает выдаче. Если есть интерес, уточни, кто будет работать за стойкой, и согласуй дату начала.'
  field='trial';draft='Would you be up for trying this on your next ten repairs? I can help set up five common services first. Who would handle pickup?'
  if(!a.offered)add('Предложил пилот',()=>updateStep(4,'Пилот предложен',3,{offered:'yes'}))
  else{field='';title='Проверь ответ на предложение пилота';desc='Если согласились, отметь начало. Повторять предложение не нужно.';opt('Нет ответа · в архив',()=>statusChange(9),'danger')}
  add('Пилот начался · итоги через неделю',()=>openBusinessLink(true))
 }else if(s===5){
  if(!records.get(b.id).is_pilot && !records.get(b.id).enroll)opt('Добавить бизнес в пилоты',()=>openBusinessLink(true))
  title='Подведи итоги пилота';desc='Запиши в заметках, сколько чеков выдали из десяти, сколько времени занимала выдача и хотят ли продолжать.'
  field='review';draft='How many of the last ten repairs got a digital warranty? What slowed you down at pickup, and would you like to keep using it?'
  if(!a.reviewSent)add('Запросил результаты',()=>updateStep(5,'Запросил результаты',3,{reviewSent:'yes'}))
  else{field='';title='Проверь результаты пилота';desc='Запиши обратную связь в заметки.';opt('Нет ответа · в архив',()=>statusChange(9),'danger')}
  add('Стали клиентом',()=>updateStep(6,'Стали клиентом',null),'ok')
 }else{title='Клиент · поддержка';desc='Сохрани договорённости в заметках. Назначь дату, если нужно вернуться к разговору.';if(a.next)add('Задача выполнена',()=>updateStep(6,'Поддержка оказана',null))}
 if(!sent&&a.next&&a.next>date()&&(s>=3||first(b))){title='Вернись '+pretty(a.next)+' · '+title.toLowerCase();desc='Если нового ответа нет, дождись назначенной даты. '+desc}
 if(!sent&&!first(b)){opt('Возражения',conversation);opt('Отказ',()=>statusChange(7),'danger')}
 if(!sent)opt('Не писать',()=>statusChange(8),'danger')
 const canSnooze=!sent&&(first(b)||(s>=3&&s<6))
 let open=ig&&b.ig?link('https://www.instagram.com/'+b.ig+'/','Открыть профиль ↗'):v===3&&b.phone?link('tel:+44'+b.phone.replace(/\D/g,'').slice(-10),'Позвонить'):v===5&&b.phone?link('https://wa.me/44'+b.phone.replace(/\D/g,'').slice(-10),'WhatsApp ↗'):!email?link(b.url,'Открыть сайт ↗'):''
 el.innerHTML=(!sent?'<div class="road">'+flow.map((x,i)=>'<span class="'+(i===step?'live':i<step?'past':'')+'">'+(i<step?'✓ ':i+1+' ')+x+'</span>').join('')+'</div>':'')+
 '<section class="task"><h2>'+esc(title)+'</h2><p>'+esc(desc)+'</p><div class="row" id="quick"></div></section>'+
 (field?'<div id="variants" class="row"></div>'+(email&&first(b)?'<label>Тема<input id="subject" value="'+esc(a.subject??p.subject)+'"></label>':'')+'<textarea id="msg" rows="'+(email&&first(b)?7:4)+'">'+esc(a[field]??draft)+'</textarea><div class="msg-meta"><span id="msgMeta" class="msg-count"></span><button type="button" id="resetDraft" class="ghost-btn" hidden>Сбросить к шаблону</button></div><div class="row"><button id="copymsg">Копировать текст</button>'+open+(email&&b.email?'<button id="mail">В почту ↗</button>':'')+'</div>':'')+
 '<div id="sampleZone"></div><div class="tools" id="results"></div><div class="row" id="other"></div>'
 function replaceDraft(x){if($('msg').value!==draft&&!confirm('Заменить текущий черновик?'))return;$('msg').value=x;change(field,x);$('msg').dispatchEvent(new Event('input'))}
 function buttons(id,items){items.forEach(([t,f,hold],i)=>{let o=document.createElement('button');o.textContent=t;const modeHold=hold||(id==='results'?'primary':'');if(id==='results'&&!i)o.className='primary';if(modeHold)bindHold(o,f,modeHold);else o.onclick=f;$(id).append(o)})}
 if(field){
  buttons('variants',tools)
  $('msg').oninput=e=>change(field,e.target.value)
  bindMsgMeta(draft,field,ig)
  if($('subject'))$('subject').oninput=e=>change('subject',e.target.value)
  $('copymsg').onclick=e=>{
   copy($('msg').value,e.currentTarget)
   if(demoFirst){
    markDemoStep(b.id,'cp')
    const btn=e.currentTarget
    copyLabels.set(btn,'✓ 2 · Копировать текст')
    btn.classList.add('step-done')
   }
  }
  if($('mail'))$('mail').onclick=()=>location.href='mailto:'+b.email+'?subject='+encodeURIComponent($('subject')?.value||'Re: '+(a.subject||p.subject))+'&body='+encodeURIComponent($('msg').value)
 }
 if(demoFirst){
  $('sampleZone').innerHTML='<div class="row" style="margin:6px 0"><button type="button" onclick="openDemoModal()">Настроить и посмотреть демо-чек ↗</button></div>'
  const doneSteps=demoDone[b.id]||{}
  let dl=document.createElement('button')
  const dlBase=email?'1 · Скачать PDF':'1 · Скачать PNG'
  dl.textContent=(doneSteps.dl?'✓ ':'')+dlBase
  if(doneSteps.dl)dl.classList.add('step-done')
  dl.onclick=async()=>{
   const ok=await exportDemo(email?'pdf':'png')
   if(ok){markDemoStep(b.id,'dl');dl.textContent='✓ '+dlBase;dl.classList.add('step-done')}
  }
  $('copymsg').textContent=(doneSteps.cp?'✓ ':'')+'2 · Копировать текст'
  if(doneSteps.cp)$('copymsg').classList.add('step-done')
  $('copymsg').parentElement.prepend(dl)
 }
 buttons('results',actions);buttons('other',secondary)
 if(canSnooze){
  const sg=document.createElement('span')
  sg.className='snooze-group'
  sg.innerHTML='<span class="snooze-label">Отложить:</span><button type="button" data-d="1">+1д</button><button type="button" data-d="3">+3д</button><button type="button" data-d="7">+7д</button><button type="button" data-d="mon">Пн</button>'
  sg.querySelectorAll('button').forEach(btn=>{const d=btn.dataset.d,lbl=btn.textContent;bindHold(btn,()=>postpone(d==='mon'?'mon':Number(d),lbl),'primary',1000)})
  $('other').prepend(sg)
 }
 if(field){
  const toolsRow=$('copymsg').parentElement
  toolsRow.classList.add('sendTools')
  if($('mail')){$('mail').textContent='Открыть письмо ↗';$('copymsg').before($('mail'))}
  $('results').prepend(toolsRow)
 }
 
 
 if(mode!==6&&(sent||!first(b)||!field)&&today.length){
  let another=today.find(x=>x!==cur)
  buttons('quick',[[another?'Следующая задача →':'К списку',()=>{if(another){reset(6);pick(another.i)}else{reset(0);document.body.classList.remove('detail')}}]])
 }
}


const modes=[['Вся база',b=>true],['Ещё не писал',b=>st(b)<2],['Instagram',b=>b.ig],['В диалоге',b=>[3,4,5].includes(st(b))],['Связаться сегодня',b=>due(b)&&eligible(b)],['Пилот и клиенты',b=>[5,6].includes(st(b))],['Задачи дня',b=>today.includes(b)],['Жду ответа',b=>!stopped(b)&&(st(b)===2||st(b)===3&&!!state(b).asked||st(b)===4||st(b)===5&&!!state(b).reviewSent)]]
function list(){
 updateToday()
 $('stats').innerHTML=modes.map(([t,f],i)=>'<button class="'+(i===(mode||0)?'on':'')+'" onclick="reset('+i+')"><strong>'+data.filter(f).length+'</strong>'+t+'</button>').join('')
 const risk=$('risk').value
 $('risk').innerHTML='<option value="">Все проверки · '+data.length+'</option>'+Object.entries(labels).map(([k,t])=>'<option value="'+k+'">'+t+' · '+data.filter(b=>bucket(b)===k).length+'</option>').join('')
 $('risk').innerHTML+='<option value="channelOnly">Компания есть · проверить канал · '+data.filter(needsChannel).length+'</option>'
 $('risk').value=risk
 let q=$('search').value.toLowerCase().trim(),c=$('channel').value,s=$('stage').value,y=$('city').value
 view=(mode===6?today:data).filter(b=>(!risk||bucket(b)===risk||(risk==='channelOnly'&&needsChannel(b)))&&modes[mode||0][1](b)&&(!s||st(b)==+s)&&(!y||y===b.city)&&(!c||({ig:b.ig,email:b.email,both:b.ig&&b.email,kind:b.ig&&['Независимая','Семейная'].includes(b.kind),extra:b.origin==='Поиск',old:b.origin==='Excel'})[c])&&[b.name,checks[b.i].name,checks[b.i].num,b.city,b.id,b.email,b.ig?'@'+b.ig:'',b.phone,state(b).notes].join(' ').toLowerCase().includes(q))
 if(mode!==6&&!$('sort').selectedIndex)view.sort((a,b)=>priority(a)-priority(b)||a.i-b.i)
 if($('sort').selectedIndex===1)view.sort((a,b)=>(state(a).next||'z').localeCompare(state(b).next||'z'))
 if($('sort').selectedIndex===2)view.sort((a,b)=>a.name.localeCompare(b.name))
 $('count').textContent=view.length+' из '+data.length+' мастерских'
 const activeFilters=[c,s,y,risk,$('sort').selectedIndex?'1':''].filter(Boolean).length
 $('toggleFilters').textContent=activeFilters?'Фильтры · '+activeFilters:'Фильтры'
 $('toggleFilters').classList.toggle('has-active',activeFilters>0)
 $('reset').hidden=!activeFilters&&!q
 $('list').innerHTML=view.map(b=>{
  const stB=state(b),nt=(stB.notes||'').trim(),hl=(stB.history||[]).length
  const ctx=nt?'<span class="ctx-badge" title="'+esc(nt.slice(0,140))+'">✎</span>':hl?'<span class="ctx-badge is-hist" title="История: '+hl+'">•'+hl+'</span>':''
  return '<button class="item '+(b===cur?'on':'')+'" onclick="pick('+b.i+')"><span class="num">'+String(b.i+1).padStart(3,'0')+'</span><span class="grow"><span class="item-head"><b>'+esc(b.name)+'</b>'+ctx+'</span><small>'+esc(b.city)+' · '+labels[bucket(b)]+' · '+[b.ig?'IG':'',b.email?'Email':'',b.phone?'Тел.':''].filter(Boolean).join(' / ')+'</small></span><span class="tag '+(due(b)||st(b)>=7?'red':st(b)?'green':'')+'">'+esc(mode===6?action(b):eligible(b)&&due(b)?'Сегодня':stages[st(b)])+'</span></button>'
 }).join('')||'<p class="note">Нет совпадений</p>'
}
function filter(){list();if(mode===6&&!view.length){savePos();return finishDay()}if(!view.length){document.body.classList.remove('detail');$('card').innerHTML='Подходящих задач нет. Нажми «Вся база» или выбери другой фильтр.';savePos();return}if(view.length){cur=view[0];list()}tab=5;card();$('list').scrollTop=0;savePos()}
function reset(i=0){for(let id of ['search','channel','stage','risk','city'])$(id).value='';$('sort').selectedIndex=0;mode=i;filter()}
function pick(i){cur=data[i];tab=5;list();card();savePos();document.body.classList.add('detail');$('list').querySelector('.on')?.scrollIntoView({block:'nearest'});if(innerWidth<=850)scrollTo(0,0)}
function move(step){let i=view.indexOf(cur);if(view.length)pick(view[(i<0?0:(i+step+view.length)%view.length)].i)}
data.forEach((b,i)=>b.i=i)
for(let id of ['search','channel','stage','risk','city','sort'])$(id).oninput=()=>{if(mode===6&&id!=='sort')mode=0;filter()}
$('reset').onclick=()=>reset()
$('help').onclick=()=>{desk.dialog(true);$('guide').showModal()}


function info(b){
 let f=b.features||[],h=k=>f.includes(k),m=(b.quote||'').match(/(?:\d+(?:-\d+)?[ -]*(?:days?|months?|years?)|lifetime)[ -]+(?:repair |parts |limited )?(?:warranty|guarantee)/i)
 let term=m?m[0].toLowerCase().replace(/(\d+) (days?|months?|years?)/,(_,n,u)=>n+'-'+u.replace(/s$/,'')):''
 let tags={port:'разъёмы',battery:'батареи',screen:'экраны',iphone:'iPhone',samsung:'Samsung',tablet:'планшеты',water:'попадание воды',console:'консоли',laptop:'ноутбуки',walk:'приём без записи',same:'в день обращения',post:'почтовые заказы',refurb:'восстановленная техника',cover:'гарантия'}
 let length=(term||b.note||'').match(/(\d+)[ -]+(day|month|year|дн|день|мес|год)/i)
 let units=length&&({day:'day',month:'month',year:'year',дн:'day',день:'day',мес:'month',год:'year'})[length[2].toLowerCase()]
 let period=units?length[1]+' '+units+(length[1]==='1'?'':'s'):'90 days'
 if(!units&&/lifetime|пожизненн/i.test(term||b.note||''))period='Lifetime (illustrative)'
 if(b.name==='PC Revamp')period='6 months'
 if(b.name==='FastFix Oldham')period='100 days'
 let note=b.note||[term?'На сайте упоминается «'+term+'». Уточнить применимость к ремонту.':'',f.map(k=>tags[k]).filter(Boolean).join(', ')].filter(Boolean).join(' ')||'Уточнить условия выдачи гарантии.'
 let service=h('screen')?'Screen replacement':h('battery')?'Battery replacement':h('port')?'Charging port repair':'Screen replacement'
 let name=service.replace(' repair','').toLowerCase(),device=h('samsung')&&b.i%2?'Samsung Galaxy S23':'Apple iPhone 14'
 let q=b.ask
 let greeting='Hi '+b.name+' team,',sig='Ilya\nFounder, Valuon\nhttps://valuon.online/repair-shops\n\nIf you’d prefer no further emails, just let me know.'
 let subject=b.name+' — a question about repair warranties'
 let body=greeting+'\n\n'+q+'\n\nI’m Ilya, founder of Valuon. We help repair shops give customers a digital warranty by QR code at pickup. Customers can open it in a browser and you can keep your current till.\n\nWould it be useful if I sent a sample '+name+' receipt for your team in '+b.city.split(' / ')[0]+'?\n\n'+sig
 let shortDM='Hey '+b.name+' team! I’m Ilya from Valuon. '+q
 const prompt=q.toLowerCase()
 let pitch=/receipt|paper|slip|invoice/.test(prompt)?'I built Valuon so customers can keep a repair receipt on their phone and reopen it later.':
 /post|deliver|doorstep|travel|call-out/.test(prompt)?'Valuon lets you send the warranty by email straight from your browser.':
 /serial|imei|identif|handset|device/.test(prompt)?'I built Valuon to put the IMEI or serial number and the work covered on one digital receipt.':
 /month|days|year|life|term|expir/.test(prompt)?'Valuon shows the warranty period next to each repair on a digital receipt.':
 'I built Valuon so customers can scan a QR at pickup and see what was repaired, with no app to install.'
 const cta=['Can I send a sample with your shop name on it?','Want to see how that would look for '+b.name+'?','Would a quick mock-up of your receipt be useful?','Happy to send a sample for your shop if you’re curious.','Could I show you an example using a '+name+' job?'][b.i%5]
 let dm=shortDM+'\n\n'+pitch+' '+cta+' Reply “no” if you’d prefer no more messages.'
 shortDM+=' Reply “no” if you’d prefer no more messages.'
 return {period,note,q,body,dm,shortDM,service,device,subject,sig,greeting,term}
}
function link(u,v){if(!/^(https?:\/\/|tel:|mailto:)/i.test(u))return esc(v);return '<a target="_blank" rel="noopener noreferrer" href="'+esc(u)+'">'+esc(v)+'</a>'}
function card(){
 if(mode===6&&!view.length)return finishDay()
 let b=cur,a=state(b),v=via(b),hasBoth=!!(b.email&&b.ig)
 $('card').scrollTop=0
 if(!view.length&&!document.body.classList.contains('detail')&&!state(b).updated){$('card').innerHTML='Подходящих задач нет. Нажми «Вся база» или выбери другой фильтр.';return}
 const switcher=hasBoth?'<span class="ch-switch" role="group" aria-label="Канал связи"><button type="button" data-ch="1" class="'+(v===1?'on':'')+'">Email</button><button type="button" data-ch="2" class="'+(v===2?'on':'')+'">Instagram</button></span>':''
 const subRow=eligible(b)
  ?'<div class="target">'+link(b.url,'Сайт ↗')+(switcher?switcher:' · '+esc(channels[v]))+'<button type="button" id="recipient">'+esc(v===1?b.email:v===2?'@'+b.ig:b.phone)+' ⧉</button></div>'
  :'<div class="row">'+(b.kind?'<span class="tag green">'+esc(b.kind)+'</span>':'')+'<span class="tag">Вне очереди</span><small>'+esc(b.id)+'</small>'+switcher+'</div>'
 $('card').innerHTML='<div class="row card-nav"><button class="back" onclick="document.body.classList.remove(\'detail\')">← Список</button><small class="grow">№ '+(b.i+1)+' · '+esc(b.city)+' · '+esc(b.origin)+'</small><button type="button" class="tool-btn" onclick="openDemoModal()">Демо-чек</button><button type="button" class="tool-btn" onclick="openScriptsModal()">Скрипты</button><button type="button" class="icon-tool" title="Контакты и ручная настройка" aria-label="Контакты и ручная настройка" onclick="openManualModal()">⚙</button><button type="button" class="icon-tool" aria-label="Предыдущая" onclick="move(-1)">←</button><button type="button" class="tool-btn" aria-label="Дальше" onclick="move(1)">Дальше →</button></div>'+
 '<div class="row"><h1 class="grow">'+esc(b.name)+'</h1><button type="button" class="tool-btn" id="businessLink">'+(records.get(b.id).shop_id?'Бизнес ↗':'Связать с бизнесом')+'</button></div>'+subRow+proofBar(b)+
 '<div id="tabs" class="tabs"></div><div id="content"></div><label style="margin-top:8px">Заметки и договорённости<textarea rows="3" placeholder="Кто ответил, как выдают гарантии, что обсудили…" id="notes">'+esc(a.notes??b.notes??'')+'</textarea></label>'
 $('businessLink').onclick=()=>openBusinessLink()
 $('openProofBtn').onclick=openProofModal
 if($('recipient'))$('recipient').onclick=e=>copy(v===1?b.email:v===2?'@'+b.ig:b.phone,e.currentTarget)
 $('card').querySelectorAll('.ch-switch button').forEach(btn=>btn.onclick=()=>{const ch=Number(btn.dataset.ch);if(ch!==via(b)){change('via',ch);work()}})
 $('notes').oninput=e=>change('notes',e.target.value)
 $('notes').onblur=()=>list()
 pane(tab)
}
function pane(n){
 if(n===2){openDemoModal();return}
 if(n===3){openScriptsModal();return}
 tab=n;savePos();$('card').classList.toggle('guided',n===5&&eligible(cur));$('card').scrollTop=0;let b=cur,a=state(b),p=info(b),el=$('content')
 $('tabs').innerHTML=[5,0,1,4].map(i=>'<button class="'+(n===i?'on':'')+'" onclick="pane('+i+')">'+tabs[i]+'</button>').join('')
 if(!stopped(b)&&((n===5&&!eligible(b))||(n===0&&!allowed(b,1))||(n===1&&!allowed(b,2))))return blocked(el,b)
 if(n===5)return focusTask()
 if(n===4){el.innerHTML=(a.history||[]).map(h=>'<p><small>'+esc(new Date(h.time).toLocaleString('ru-RU'))+'</small> '+esc(h.s)+'</p>').join('')||'Записей пока нет.';return}
 if(stopped(b)){el.innerHTML='<p class="note">Переписка остановлена. История сохранена.</p>';return}
 if(st(b)>=7){el.innerHTML='<p class="note">Контакт остановлен. Статус «'+stages[st(b)]+'».</p>';return}
 let ig=n===1,field=ig?'direct':'body',has=ig?b.ig:b.email,defText=ig?p.dm:p.body
 el.innerHTML=(!has?'<p class="note">'+(ig?'Профиль не найден. Не подставляй одноимённый аккаунт без сверки.':'Публичная почта не найдена. Проверь форму на сайте.')+'</p>':'')+
 (ig?'':'<label>Тема<input id="subject" value="'+esc(a.subject??p.subject)+'"></label>')+
 '<textarea id="msg" rows="'+(ig?5:12)+'">'+esc(a[field]??defText)+'</textarea><div class="msg-meta"><span id="msgMeta" class="msg-count"></span><button type="button" id="resetDraft" class="ghost-btn" hidden>Сбросить к шаблону</button></div><div class="row"><button class="primary" id="copymsg">Копировать текст</button>'+(has?(ig?link('https://www.instagram.com/'+b.ig+'/','Открыть Instagram ↗'):'<button id="mail">В почту ↗</button>'):'')+'<button type="button" onclick="openDemoModal()">Демо-чек</button><button id="sent">Отметить отправку</button></div><p class="muted" style="margin-top:10px">Черновик можно менять. Отправка вручную. '+(ig?'Сверь профиль и возможность написать в Direct.':'PDF не добавляется автоматически. Прикрепи его после согласия.')+' Проверь допустимость контакта и подпись.</p><div id="follow"></div>'
 if(ig){
  let bar=document.createElement('div')
  bar.className='row'
  bar.innerHTML='<small>Первое сообщение без ссылки</small><button>С предложением демо</button><button>Только вопрос</button>'
  $('msg').before(bar);$('msg').rows=8
  bar.querySelectorAll('button').forEach((btn,i)=>btn.onclick=()=>{
   if($('msg').value!==p.dm&&$('msg').value!==p.shortDM&&!confirm('Заменить свой черновик выбранным текстом?'))return
   $('msg').value=i?p.shortDM:p.dm;change(field,$('msg').value);$('msg').dispatchEvent(new Event('input'))
  })
 }
 $('msg').oninput=e=>change(field,e.target.value)
 bindMsgMeta(defText,field,ig)
 if(!first(b)){$('sent').textContent='К текущей задаче';$('sent').onclick=work}
 if(!ig)$('subject').oninput=e=>change('subject',e.target.value)
 $('copymsg').onclick=e=>copy($('msg').value,e.currentTarget)
 if($('mail'))$('mail').onclick=()=>location.href='mailto:'+b.email+'?subject='+encodeURIComponent($('subject').value)+'&body='+encodeURIComponent($('msg').value)
 if(first(b))bindHold($('sent'),()=>marked(),'primary',1000)
 let variants=[['Если ответили','Thanks! Valuon lets you share a warranty by QR without changing your till. Could I show you a sample for '+b.name+'?'],['Согласились на пример','Here’s a mock-up for '+b.name+'. The figures are examples only. The PDF shows the layout. In Valuon, customers can also open a live link. Would you like a ten-minute walkthrough?'],['Одно напоминание при отсутствии ответа','Hi '+b.name+' team, just checking whether a digital warranty at pickup would be useful. Happy to share a quick example. If it’s not relevant, I’ll leave it here.']]
 if(!ig)variants.unshift(['Письмо с вложением',p.greeting+'\n\nThanks for asking for an example. I’ve attached a sample warranty for '+b.name+' using fictional details. The PDF is a preview only. In Valuon a customer can scan a QR code to view the record in their browser.\n\nCould we try one of your usual repairs together on a ten-minute call?\n\n'+p.sig])
 if(ig)variants=[
 ['Ответили «Paper»','Thanks! If a customer loses the slip, how do you usually look up the repair? I can show you a sample for '+b.name+' if you’d like.'],
 ['Ответили «SumUp» или «Square»','Do you already put the IMEI and warranty period on the payment receipt? Valuon runs separately in your browser. Would you like to see an example?'],
 ['Уже используют RepairDesk','Makes sense. Does it already cover everything you need when someone comes back without their receipt?'],
 ['Согласились на демо · приложи PNG','Here’s the sample I made for '+b.name+' 👇 The details are fictional. With Valuon, customers can scan a QR code to check their receipt in a browser.\n\nhttps://valuon.online/repair-shops\n\nWould this fit how you hand phones back?']]
 for(let [t,s] of variants){let d=document.createElement('details');d.innerHTML='<summary>'+t+'</summary><p class="text">'+esc(s)+'</p><button>Копировать</button>';d.querySelector('button').onclick=e=>copy(s,e.currentTarget);if(ig&&t.includes('PNG')){let btn=document.createElement('button');btn.textContent='Скачать PNG';btn.onclick=png;d.append(' ',btn)}$('follow').append(d)}
}
const scripts=[
['01 · Узнать процесс','Walk me through the last phone you handed back. What did you give the customer, and who entered the repair details?'],
['02 · Выяснить, есть ли проблема','When did someone last come back without a receipt? How did you find the repair, and roughly how long did it take?'],
['03 · Договориться о пилоте','Could we set up five common repairs from your price list, then try the next ten eligible jobs? Who would issue the warranties, and when should we review the results?'],
['Уже есть касса или RepairDesk','What can your team already look up in the till? If it covers the device, repair and warranty in one place, there may be no reason to add another step.'],
['Нет времени вводить дважды','Could we time one sample repair using a saved service? If it means too much extra typing, I’d like to know which fields you already enter elsewhere.'],
['Нужен доступ для сотрудников','How many people issue warranties, and what should they be allowed to see? I’ll check the access options before we agree to a trial. Please keep the owner login private.'],
['Сколько стоит?','I can show you a free example first. Before you start, I’ll confirm your shop’s eligibility for the early access offer, what’s included and any later cost in writing.'],
['Клиенты не хотят устанавливать приложение','They can open the warranty link in a browser without installing anything. Would you prefer to show a QR code at pickup or send a link?'],
['Сомнения по данным','Let’s use dummy data for the demo. I can share our privacy notice and processing terms for review before we use any customer information.'],
['Что именно подтверждается?','The live check shows the issued record and the status recorded by the shop. Your team still checks the device and decides whether the fault is covered.'],
['А если сервис закроется?','I can show you the current export options and a sample PDF. Let’s check what you’d need to retain before you rely on the service.'],
['Выйти на владельца','Who looks after your warranty process? Would you be happy to pass my question on to them?'],
['Отказ','Understood, thanks for letting me know. I won’t follow up again.']]


const qr='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAN4AAADeAQAAAAB6HIMaAAABr0lEQVR4nO2YQWoDMQxFv2zvPdADOTcruZlzlNzAswxoUPnydLpKA4E2WkRkYceEPP5IX/KI4W5s6f4Z8D7EW4SXZoIwTlhlW1Bwwcp9ifpUspkNAK2somgFzcyLL0WkxUoltwWoJiKu9iku7RGr2GgaCOj3w1aA8tQv/++wmgKlnhVQXBQw63/9n08dYi8otDyOD/fZTMPRFgL7avsYBbiVhvrdjVNEbbN1ndpap6S1m0c8bT0TakftTNcBRQOaVstRac1dS70pzKSd3weltT5tIQ8C26DIYWm19invXAPQ6gmcItIC9IHMcnPaOossKG1mL2hTTyenvPG1BWvNbcFNLCbtnBh3+3Jss7i0SkIWGuV1c4jst3m4dw1C2mAa7E0tRaNN7leGei4+HnAm9+x9JdADbZs3sm4D7g97m4in7exljF1k9y7mRlRaMDjJKNoxjMV2sJa9vuY2andIx533tsCuJ5HTJjKBo1YZy4p9YfwMjSEzIR0ru8ptwbZc/KbDy29QbT1v3cE4N7ohxKyyxI4gIgvK+smXCdVmg3gl0N2Q99tmxHsq70M8EOELWcJp+51qfF0AAAAASUVORK5CYII='
// Local demo adaptation of js/receipt-template.js
const receiptTemplate=(()=>{
const CARD_WIDTH = 800; // css px — the layout units below assume this width

const COLORS = {
    cardBg: '#FFFFFF',
    text: '#0B0D10',
    muted: '#868C98',
    secondary: '#525866',
    divider: '#E5E7EB',
    dividerLight: '#ECEEF2',
    accent: '#047857',
    accentDot: '#10B981',
    accentBg: '#ECFDF5',
    accentBorder: '#A7F3D0',
    warrantyBg: '#F0FDF4',
    warrantyBorder: '#BBF7D0',
    warrantyText: '#15803D',
    discountText: '#B91C1C',
    discountBg: '#FEF2F2',
    rowBg: '#F8F9FB',
};

const FONT_SANS = "'Inter', -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', sans-serif";
const FONT_MONO = "'IBM Plex Mono', ui-monospace, 'SF Mono', Menlo, 'Courier New', monospace";

function el(tag, style = {}, { text, attrs, cls } = {}) {
    const node = document.createElement(tag);
    Object.assign(node.style, style);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (attrs) for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (cls) node.className = cls;
    return node;
}

// Marks an element as a unit that must never be split across PDF pages —
// see findSafePageBreaks() in receipt-generator.js.
function atomic(node) {
    node.dataset.pageAtomic = '1';
    return node;
}

function deriveDiscountPct(item) {
    if (item.discount_rate !== undefined && item.discount_rate !== null) {
        const stored = Number(item.discount_rate);
        if (Number.isFinite(stored)) return stored;
    }
    const qty = Number(item.qty) || 0;
    const unitPrice = Number(item.unit_price) || 0;
    const netTotal = Number(item.net_total);
    const base = qty * unitPrice;
    if (!base || !Number.isFinite(netTotal)) return 0;
    const pct = (1 - netTotal / base) * 100;
    return pct > 0.05 ? pct : 0;
}

const RECEIPT_LOCALE_MAP = {
    en: 'en-US',
    ru: 'ru-RU',
    et: 'et-EE',
    de: 'de-DE',
    fr: 'fr-FR',
    es: 'es-ES',
};

const RECEIPT_I18N = {
    en: {
        eyebrow: 'VALUON · DIGITAL RECEIPT',
        receipt: 'Receipt',
        unnamedStore: 'Unnamed Store',
        digitalReceipt: 'Digital Receipt',
        taxId: 'TAX ID',
        regSn: 'REG S/N',
        date: 'Date',
        customer: 'Customer',
        payment: 'Payment',
        payments: { card: 'Card', cash: 'Cash', bank_transfer: 'Bank Transfer', transfer: 'Bank Transfer', online: 'Online', other: 'Other' },
        colItem: 'Item',
        colQty: 'Qty',
        colPrice: 'Price',
        colDiscount: 'Discount',
        colTax: 'Tax',
        colTotal: 'Total',
        serviceBadge: 'SERVICE',
        warrantyPrefix: 'Warranty · ',
        workWarrantyPrefix: 'Work warranty · ',
        day: (n) => (n === 1 ? '1 day' : `${n} days`),
        month: (n) => (n === 1 ? '1 month' : `${n} months`),
        subtotal: 'Subtotal',
        discount: 'Discount',
        netAmount: 'Net amount',
        tax: 'Tax',
        grossTotal: 'Gross total',
        saved: (amt) => `You saved ${amt} on this order`,
        scanToVerify: 'Explore Valuon for repair shops',
        scanDesc: 'This QR opens the product page. This example is unsigned and cannot be used for a return or warranty claim.',
        pending: 'DEMO · NOT VALID',
        statusVoided: 'VOIDED',
        statusRefunded: 'REFUNDED',
        statusPartial: 'PARTIAL REFUND',
        footerTitle: 'VALUON DIGITAL RECEIPT SYSTEM',
        footerLine1: 'This document is cryptographically signed by the issuing merchant via Valuon.',
        footerLine2: 'Verification questions — support@valuon.online',
    },
};

function resolveReceiptLang(explicitLang) {
    const raw = explicitLang
        || (typeof window !== 'undefined' && typeof window.getValuonLang === 'function' ? window.getValuonLang() : '')
        || (typeof document !== 'undefined' ? document.documentElement.lang : '')
        || 'en';
    const code = String(raw).toLowerCase().split(/[-_]/)[0];
    return RECEIPT_I18N[code] ? code : 'en';
}

function getReceiptDict(lang) {
    return RECEIPT_I18N[lang] || RECEIPT_I18N.en;
}

// fiscal_hash is a base64-encoded Ed25519 signature, so it's case-sensitive
// — unlike the placeholder hex string in the original mockup, it must not
// be uppercased (that would silently fold distinct signatures together).
function formatFiscalHashChip(hash, pendingLabel = 'PENDING') {
    if (!hash) return pendingLabel;
    const clean = String(hash).replace(/\s+/g, '').slice(0, 16);
    if (!clean) return pendingLabel;
    return clean.match(/.{1,4}/g).join(' ');
}

// Steps the store-name font size down for long names so the header stays
// compact instead of wrapping to 4-5 lines at the full 33px size.
function titleFontSizeFor(name) {
    const len = String(name || '').length;
    if (len <= 24) return '24px';
    if (len <= 40) return '21px';
    if (len <= 60) return '18px';
    return '16px';
}

function initialsFor(name) {
    const words = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return '—';
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + words[1][0]).toUpperCase();
}

function formatDate(isoString, lang = 'en') {
    if (!isoString) return '—';
    const locale = RECEIPT_LOCALE_MAP[lang] || 'en-US';
    const raw = String(isoString).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        const [y, m, day] = raw.split('-').map(Number);
        const d = new Date(y, m - 1, day);
        if (Number.isNaN(d.getTime())) return '—';
        return d.toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
    }
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return '—';
    const datePart = d.toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
    const timePart = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
    return `${datePart} · ${timePart}`;
}

function formatPayment(method, dict) {
    if (!method) return '—';
    return dict.payments[method] || (method.charAt(0).toUpperCase() + method.slice(1));
}

function moneyFormatter(currency, lang = 'en') {
    return (v) => new Intl.NumberFormat('en-GB',{style:'currency',currency}).format(v);
}

function buildStatusBadge(receipt, dict) {
    const lc = String(receipt.lifecycle_status || receipt.status || '').toLowerCase();
    if (lc === 'voided' || lc === 'cancelled' || lc === 'refunded') {
        return el('span', {
            display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 10px',
            borderRadius: '999px', background: COLORS.discountBg, border: '1px solid #FECACA',
            color: COLORS.discountText, fontFamily: FONT_MONO, fontSize: '10.5px', fontWeight: '600',
            letterSpacing: '0.04em', textTransform: 'uppercase', whiteSpace: 'nowrap',
        }, { text: lc === 'refunded' ? (dict.statusRefunded || 'REFUNDED') : (dict.statusVoided || 'VOIDED') });
    }
    if (lc === 'partially_refunded') {
        return el('span', {
            display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 10px',
            borderRadius: '999px', background: '#FFFBEB', border: '1px solid #FDE68A',
            color: '#B45309', fontFamily: FONT_MONO, fontSize: '10.5px', fontWeight: '600',
            letterSpacing: '0.04em', textTransform: 'uppercase', whiteSpace: 'nowrap',
        }, { text: dict.statusPartial || 'PARTIAL REFUND' });
    }
    const signed = false;
    return el('span', {
        display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 10px',
        borderRadius: '999px',
        background: signed ? COLORS.accentBg : COLORS.rowBg,
        border: `1px solid ${signed ? COLORS.accentBorder : COLORS.divider}`,
        color: signed ? COLORS.accent : COLORS.secondary,
        fontFamily: FONT_MONO, fontSize: '10.5px', fontWeight: '600',
        letterSpacing: '0.04em', textTransform: 'uppercase', whiteSpace: 'nowrap',
    }, { text: signed ? '✓ Verified · Ed25519' : dict.pending });
}

function buildHeader(receipt, shop, opts, lang, dict) {
    const wrap = el('div', {
        display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start',
        gap: '24px', paddingBottom: '26px', borderBottom: `1px solid ${COLORS.divider}`,
    });

    const left = el('div', { display: 'flex', alignItems: 'flex-start', gap: '16px', minWidth: '0', flex: '1 1 auto' });

    let avatar;
    if (opts.logoDataUrl) {
        avatar = el('img', {
            width: '50px', height: '50px', borderRadius: '12px', border: `1px solid ${COLORS.divider}`,
            objectFit: 'cover', flex: 'none', marginTop: '2px', display: 'block',
        }, { attrs: { src: opts.logoDataUrl, 'data-receipt-logo': '1' } });
    } else {
        avatar = el('div', {
            width: '50px', height: '50px', borderRadius: '12px',
            background: COLORS.text, color: '#FFFFFF', display: 'flex', alignItems: 'center',
            justifyContent: 'center', fontFamily: FONT_SANS, fontWeight: '700', fontSize: '17px',
            letterSpacing: '-0.02em', flex: 'none', marginTop: '2px',
        }, { text: initialsFor(shop.shop_name) });
    }
    left.appendChild(avatar);

    const info = el('div', { minWidth: '0', flex: '1 1 auto' });
    const shopName = shop.shop_name || dict.unnamedStore;
    info.appendChild(el('h1', {
        fontFamily: FONT_SANS, fontWeight: '700', fontSize: titleFontSizeFor(shopName),
        letterSpacing: '-0.025em', margin: '0 0 6px', lineHeight: '1.15',
        color: COLORS.text, overflowWrap: 'break-word',
    }, { text: shopName }));

    const countryName = typeof window.countryName === 'function' ? window.countryName(shop.country, lang) : shop.country;
    const locationLine = [shop.address, countryName].filter(Boolean).join(', ');
    if (locationLine) {
        info.appendChild(el('p', {
            margin: '0 0 3px', fontSize: '12.5px', color: COLORS.secondary, lineHeight: '1.5', overflowWrap: 'break-word',
        }, { text: locationLine }));
    }

    const shopContactParts = [];
    if (shop.contact_phone) {
        const formattedShopPhone = shop.contact_phone;
        shopContactParts.push(formattedShopPhone);
    }
    if (shop.contact_email) {
        shopContactParts.push(String(shop.contact_email).trim());
    }
    if (shopContactParts.length) {
        info.appendChild(el('p', {
            margin: '0 0 3px', fontSize: '12.5px', color: COLORS.secondary, lineHeight: '1.5', overflowWrap: 'break-word',
        }, { text: shopContactParts.join('  ·  ') }));
    }

    const idLine = [];
    if (shop.tax_id) idLine.push(`${dict.taxId} ${shop.tax_id}`);
    if (receipt.pos_serial) idLine.push(`${dict.regSn} ${receipt.pos_serial}`);
    if (idLine.length) {
        info.appendChild(el('p', {
            margin: '7px 0 0', fontFamily: FONT_MONO, fontSize: '11px', color: '#717684',
            letterSpacing: '0.01em', overflowWrap: 'break-word', lineHeight: '1.5',
        }, { text: idLine.join('  ·  ') }));
    }
    left.appendChild(info);
    wrap.appendChild(left);

    const right = el('div', { textAlign: 'right', flex: 'none', minWidth: '0' });
    right.appendChild(el('div', {
        fontFamily: FONT_MONO, fontSize: '10px', fontWeight: '500', letterSpacing: '0.12em',
        color: COLORS.muted, textTransform: 'uppercase',
    }, { text: 'Sample receipt' }));
    const serial = receipt.receipt_number ? `RCP-${receipt.receipt_number}` : `RCP-${String(receipt.id || '').slice(0, 8).toUpperCase()}`;
    right.appendChild(el('div', {
        fontFamily: FONT_MONO, fontSize: '20px', fontWeight: '600', letterSpacing: '-0.02em',
        marginTop: '6px', color: COLORS.text, fontVariantNumeric: 'tabular-nums',
        overflowWrap: 'break-word', maxWidth: '220px',
    }, { text: serial }));
    wrap.appendChild(right);

    return wrap;
}

function metaCol(label, value, opts = {}) {
    const col = el('div', {
        padding: opts.padding || '18px 20px', minWidth: '0',
        ...(opts.border ? { borderLeft: `1px solid ${COLORS.divider}` } : {}),
    });
    col.appendChild(el('div', {
        fontFamily: FONT_MONO, fontSize: '10px', fontWeight: '500', letterSpacing: '0.1em',
        textTransform: 'uppercase', color: COLORS.muted, marginBottom: '6px',
    }, { text: label }));
    col.appendChild(el('div', {
        fontSize: '13.5px', fontWeight: '500', color: '#111827',
        fontVariantNumeric: 'tabular-nums', overflowWrap: 'break-word', minWidth: '0',
    }, { text: value }));
    return col;
}

function buildTopBlock(receipt, shop, opts, lang, dict) {
    const block = atomic(el('div', {}));

    const eyebrow = el('div', {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        gap: '12px', marginBottom: '26px',
    });
    const eyebrowLeft = el('div', {
        display: 'inline-flex', alignItems: 'center', gap: '8px',
        fontFamily: FONT_MONO, fontSize: '10.5px', fontWeight: '500',
        letterSpacing: '0.12em', color: '#6B7280', textTransform: 'uppercase',
    });
    eyebrowLeft.appendChild(el('span', {
        width: '6px', height: '6px', borderRadius: '50%', background: COLORS.accentDot, flex: 'none',
    }));
    eyebrowLeft.appendChild(el('span', {}, { text: dict.eyebrow }));
    eyebrow.appendChild(eyebrowLeft);
    eyebrow.appendChild(buildStatusBadge(receipt, dict));
    block.appendChild(eyebrow);

    block.appendChild(buildHeader(receipt, shop, opts, lang, dict));

    const grid = el('div', {
        display: 'grid', gridTemplateColumns: '0.9fr 1.35fr 0.75fr',
        borderBottom: `1px solid ${COLORS.divider}`,
    });
    grid.appendChild(metaCol(dict.date, formatDate(receipt.purchase_date, lang), { padding: '18px 20px 18px 0' }));

    const contactLines = ['Demo customer'];
    const customerCol = el('div', {
        padding: '18px 20px', minWidth: '0', borderLeft: `1px solid ${COLORS.divider}`,
    });
    customerCol.appendChild(el('div', {
        fontFamily: FONT_MONO, fontSize: '10px', fontWeight: '500', letterSpacing: '0.1em',
        textTransform: 'uppercase', color: COLORS.muted, marginBottom: '6px',
    }, { text: dict.customer }));
    if (contactLines.length === 0) {
        customerCol.appendChild(el('div', {
            fontSize: '13.5px', fontWeight: '500', color: '#111827', overflowWrap: 'break-word', minWidth: '0',
        }, { text: '—' }));
    } else {
        customerCol.appendChild(el('div', {
            fontSize: '13.5px', fontWeight: '500', color: '#111827', overflowWrap: 'break-word', minWidth: '0',
        }, { text: contactLines[0] }));
        if (contactLines[1]) {
            customerCol.appendChild(el('div', {
                fontFamily: FONT_MONO, fontSize: '11.5px', fontWeight: '400', color: '#6B7280',
                marginTop: '3px', overflowWrap: 'break-word', minWidth: '0',
            }, { text: contactLines[1] }));
        }
    }
    grid.appendChild(customerCol);

    grid.appendChild(metaCol(dict.payment, formatPayment(receipt.payment_method, dict), { border: true, padding: '18px 0 18px 20px' }));
    block.appendChild(grid);

    return block;
}

function tableHeaderRow(dict) {
    const cols = [
        [dict.colItem, 'left', true], [dict.colQty, 'right', false], [dict.colPrice, 'right', false], [dict.colDiscount, 'right', false], [dict.colTax, 'right', false], [dict.colTotal, 'right', false],
    ];
    const tr = el('tr', {});
    cols.forEach(([label, align, isItem]) => {
        tr.appendChild(el('th', {
            width: isItem ? '42%' : undefined, textAlign: align, fontFamily: FONT_MONO, fontSize: '10px',
            letterSpacing: '0.1em', textTransform: 'uppercase', color: '#6B7280', fontWeight: '500',
            padding: isItem ? '0 0 11px' : '0 0 11px 10px', whiteSpace: 'nowrap', borderBottom: `1px solid ${COLORS.text}`,
        }, { text: label }));
    });
    return tr;
}

function itemRow(item, isLast, moneyFn, dict) {
    const borderColor = isLast ? COLORS.text : COLORS.dividerLight;
    const tr = atomic(el('tr', {}));

    const nameCell = el('td', {
        padding: '16px 0', borderBottom: `1px solid ${borderColor}`, verticalAlign: 'top',
        maxWidth: '0', width: '42%',
    });
    const isService = item.item_kind === 'service';
    const titleWrap = el('div', {
        fontWeight: '600', fontSize: '14.5px', color: COLORS.text,
        lineHeight: '1.35', overflowWrap: 'break-word', minWidth: '0',
    });
    titleWrap.appendChild(document.createTextNode(item.item_name || '—'));
    if (isService) {
        titleWrap.appendChild(el('span', {
            display: 'inline-block',
            marginLeft: '7px',
            padding: '2px 6px',
            borderRadius: '4px',
            background: '#F3F4F6',
            border: `1px solid ${COLORS.divider}`,
            color: '#374151',
            fontFamily: FONT_MONO,
            fontSize: '9.5px',
            fontWeight: '600',
            letterSpacing: '0.06em',
            verticalAlign: 'middle',
            whiteSpace: 'nowrap',
        }, { text: dict.serviceBadge }));
    }
    nameCell.appendChild(titleWrap);

    const serialStr = typeof item.serial_number === 'string' ? item.serial_number.trim() : '';
    const wDays = Math.trunc(Number(item.warranty_days ?? item.warrantyDays ?? 0) || 0);
    const wMonths = Math.trunc(Number(item.warranty_months ?? item.warrantyMonths ?? 0) || 0);
    if (serialStr || wDays > 0 || wMonths > 0) {
        const chips = el('div', {
            display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '7px',
        });
        if (serialStr) {
            const snChip = el('span', {
                display: 'inline-flex', alignItems: 'center', gap: '5px',
                padding: '3px 7px', borderRadius: '5px', background: COLORS.rowBg,
                border: `1px solid ${COLORS.divider}`, fontFamily: FONT_MONO,
                fontSize: '11px', fontWeight: '500', color: '#374151',
                overflowWrap: 'break-word', maxWidth: '100%',
            });
            snChip.appendChild(el('span', { color: COLORS.muted, fontWeight: '400' }, { text: 'S/N' }));
            snChip.appendChild(document.createTextNode(serialStr));
            chips.appendChild(snChip);
        }
        if (wDays > 0 || wMonths > 0) {
            const wLabel = item.demoTerm;
            const wChip = el('span', {
                display: 'inline-flex', alignItems: 'center', padding: '3px 7px',
                borderRadius: '5px', background: COLORS.warrantyBg,
                border: `1px solid ${COLORS.warrantyBorder}`, fontFamily: FONT_MONO,
                fontSize: '11px', fontWeight: '500', color: COLORS.warrantyText,
            }, { text: `${isService ? dict.workWarrantyPrefix : dict.warrantyPrefix}${wLabel}` });
            chips.appendChild(wChip);
        }
        nameCell.appendChild(chips);
    }
    tr.appendChild(nameCell);

    const numCell = (text, opts = {}) => el('td', {
        padding: '16px 0 16px 10px', borderBottom: `1px solid ${borderColor}`, verticalAlign: 'top',
        textAlign: 'right', whiteSpace: 'nowrap', fontFamily: FONT_MONO, fontSize: '13.5px',
        fontWeight: '500', fontVariantNumeric: 'tabular-nums', color: '#111827', ...opts,
    }, { text });

    tr.appendChild(numCell(String(item.qty ?? '—')));
    tr.appendChild(numCell(moneyFn(item.unit_price)));

    const discountPct = deriveDiscountPct(item);
    const discountCell = el('td', {
        padding: '16px 0 16px 10px', borderBottom: `1px solid ${borderColor}`, verticalAlign: 'top',
        textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums',
    });
    if (discountPct > 0) {
        discountCell.appendChild(el('span', {
            display: 'inline-block', fontFamily: FONT_MONO, fontSize: '11px', fontWeight: '600',
            color: COLORS.discountText, background: COLORS.discountBg, borderRadius: '4px', padding: '2px 6px',
            whiteSpace: 'nowrap',
        }, { text: `−${Math.round(discountPct)}%` }));
    } else {
        discountCell.textContent = '—';
        discountCell.style.color = '#9CA3AF';
        discountCell.style.fontFamily = FONT_MONO;
        discountCell.style.fontSize = '13.5px';
    }
    tr.appendChild(discountCell);

    const vatRate = item.vat_rate;
    tr.appendChild(numCell(vatRate !== undefined && vatRate !== null ? `${Number(vatRate)}%` : '—', { color: '#6B7280' }));
    tr.appendChild(numCell(moneyFn(item.gross_total), { fontWeight: '600', color: COLORS.text }));

    return tr;
}

function buildItemsTable(items, moneyFn, dict) {
    const table = el('table', { width: '100%', borderCollapse: 'collapse', marginTop: '24px' });
    // Marked atomic so a page break can never land inside the header row
    // itself — receipt-generator.js separately crops this band out to
    // repeat it atop continuation pages, and relies on it staying intact.
    const thead = atomic(el('thead', {}));
    thead.appendChild(tableHeaderRow(dict));
    table.appendChild(thead);

    const tbody = el('tbody', {});
    items.forEach((item, i) => tbody.appendChild(itemRow(item, i === items.length - 1, moneyFn, dict)));
    table.appendChild(tbody);

    return table;
}

function buildTotalsBlock(receipt, items, moneyFn, dict) {
    const block = atomic(el('div', { display: 'flex', justifyContent: 'flex-end', marginTop: '22px' }));
    const box = el('div', { width: '310px', display: 'flex', flexDirection: 'column' });

    const row = (label, value, style = {}) => {
        const r = el('div', {
            display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px',
            fontSize: '13px', padding: '5.5px 0', color: COLORS.secondary, ...style,
        });
        r.appendChild(el('span', {}, { text: label }));
        r.appendChild(el('span', {
            fontFamily: FONT_MONO, fontSize: '13.5px', fontWeight: '500',
            fontVariantNumeric: 'tabular-nums', color: style.color || '#111827',
        }, { text: value }));
        return r;
    };

    const netTotal = Number(receipt.net_total) || 0;
    const vatAmount = Number(receipt.vat_amount) || 0;
    const grossTotal = Number(receipt.gross_total) || 0;

    let totalNetDiscount = 0;
    let totalGrossDiscount = 0;
    for (const it of items) {
        const pct = deriveDiscountPct(it);
        if (pct <= 0) continue;
        const baseNet = (Number(it.qty) || 0) * (Number(it.unit_price) || 0);
        const itemNet = Number.isFinite(Number(it.net_total)) ? Number(it.net_total) : baseNet * (1 - pct / 100);
        const itemNetDisc = Math.max(0, baseNet - itemNet);
        const itemVatRate = Number(it.vat_rate) || 0;
        totalNetDiscount += itemNetDisc;
        totalGrossDiscount += itemNetDisc * (1 + itemVatRate / 100);
    }

    if (totalNetDiscount > 0.005) {
        box.appendChild(row(dict.subtotal, moneyFn(netTotal + totalNetDiscount)));
        box.appendChild(row(dict.discount, `−${moneyFn(totalNetDiscount)}`, { color: COLORS.discountText }));
    }
    box.appendChild(row(dict.netAmount, moneyFn(netTotal)));

    const rates = [...new Set(items.map((it) => (it.vat_rate !== undefined && it.vat_rate !== null ? Number(it.vat_rate) : null)).filter((v) => v !== null))].sort((a, b) => a - b);
    const vatLabel = rates.length <= 1 ? `${dict.tax}${rates.length ? ` (${rates[0]}%)` : ''}` : `${dict.tax} (${rates.join('/')}%)`;
    const vatRow = row(vatLabel, moneyFn(vatAmount));
    vatRow.style.flexWrap = 'wrap';
    box.appendChild(vatRow);

    const grossRow = el('div', {
        display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px',
        marginTop: '8px', paddingTop: '12px', borderTop: `1px solid ${COLORS.text}`,
    });
    grossRow.appendChild(el('span', {
        fontFamily: FONT_SANS, fontSize: '13px', fontWeight: '600', color: COLORS.text,
    }, { text: dict.grossTotal }));
    grossRow.appendChild(el('span', {
        fontFamily: FONT_SANS, fontWeight: '700', fontSize: '24px', letterSpacing: '-0.03em',
        fontVariantNumeric: 'tabular-nums', color: COLORS.text, overflowWrap: 'break-word', textAlign: 'right',
    }, { text: moneyFn(grossTotal) }));
    box.appendChild(grossRow);

    block.appendChild(box);

    const wrapper = el('div', {});
    wrapper.appendChild(block);
    if (totalGrossDiscount > 0.005) {
        wrapper.appendChild(el('div', {
            marginTop: '8px', textAlign: 'right', fontSize: '11.5px', fontWeight: '500', color: COLORS.accent,
        }, { text: dict.saved(moneyFn(totalGrossDiscount)) }));
    }
    return wrapper;
}

function buildVerifyBlock(receipt, qrDataUrl, dict) {
    const block = atomic(el('div', {
        marginTop: '30px', padding: '18px 20px', borderRadius: '12px',
        background: COLORS.rowBg, border: `1px solid ${COLORS.divider}`,
        display: 'flex', alignItems: 'center', gap: '18px',
    }));

    if (qrDataUrl) {
        block.appendChild(el('img', {
            width: '84px', height: '84px', border: `1px solid ${COLORS.divider}`, borderRadius: '8px',
            padding: '4px', background: '#FFFFFF', flex: 'none', boxSizing: 'border-box',
        }, { attrs: { src: qrDataUrl } }));
    }

    const sigCol = el('div', { flex: '1 1 auto', minWidth: '0' });
    sigCol.appendChild(el('div', {
        margin: '0 0 4px', fontSize: '13px', fontWeight: '600', color: COLORS.text,
    }, { text: dict.scanToVerify }));
    sigCol.appendChild(el('div', {
        margin: '0 0 10px', fontSize: '11.5px', color: '#6B7280', lineHeight: '1.45', overflowWrap: 'break-word',
    }, { text: dict.scanDesc }));

    const pills = el('div', { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' });
    const sigPill = el('span', {
        display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 9px',
        borderRadius: '6px', background: '#FFFFFF', border: '1px solid #D1D5DB',
        fontFamily: FONT_MONO, fontSize: '11px', fontWeight: '500', color: '#111827',
    });
    sigPill.appendChild(el('span', { color: COLORS.accent, fontWeight: '600' }, { text: 'SAMPLE' }));
    sigPill.appendChild(document.createTextNode(formatFiscalHashChip(receipt.fiscal_hash, dict.pending)));
    pills.appendChild(sigPill);

    if (receipt.short_code) {
        pills.appendChild(el('span', {
            fontFamily: FONT_MONO, fontSize: '11px', fontWeight: '500', color: COLORS.secondary,
        }, { text: `valuon.online/r/${receipt.short_code}` }));
    }
    sigCol.appendChild(pills);
    block.appendChild(sigCol);

    return block;
}

function buildWarrantyTermsBlock(terms, dict) {
    const clean = typeof terms === 'string' ? terms.trim() : '';
    if (!clean) return null;
    const block = atomic(el('div', {
        marginTop: '22px',
        padding: '14px 18px',
        borderRadius: '10px',
        background: COLORS.rowBg,
        border: `1px solid ${COLORS.divider}`,
        fontSize: '11.5px',
        lineHeight: '1.55',
        color: COLORS.secondary,
    }));
    const heading = el('div', {
        fontFamily: FONT_MONO,
        fontSize: '9.5px',
        fontWeight: '600',
        letterSpacing: '0.1em',
        textTransform: 'uppercase',
        color: COLORS.muted,
        marginBottom: '5px',
    }, { text: 'DEMO ONLY · NO VALID WARRANTY' });
    const body = el('div', { whiteSpace: 'pre-wrap' }, { text: clean });
    block.appendChild(heading);
    block.appendChild(body);
    return block;
}

function buildFooter(dict) {
    const block = atomic(el('div', {
        marginTop: '22px', paddingTop: '14px', borderTop: `1px solid ${COLORS.dividerLight}`,
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '16px', flexWrap: 'wrap',
        fontSize: '11px', color: COLORS.muted, lineHeight: '1.5',
    }));
    block.appendChild(el('span', {
        color: '#374151', fontFamily: FONT_SANS, fontWeight: '600', fontSize: '11px',
    }, { text: dict.footerTitle }));
    block.appendChild(el('span', {}, { text: dict.footerLine2 }));
    return block;
}

/**
 * @param {object} receipt - business_receipts row (+ receipt_items[])
 * @param {object} shop - shop_name/address/tax_id/country/currency/logo_path
 * @param {object} opts - { logoDataUrl, qrDataUrl, lang }
 * @returns {HTMLElement} the card, already appended off-screen to <body>
 */
function buildReceiptCard(receipt, shop, opts = {}) {
    const lang = resolveReceiptLang(opts.lang);
    const dict = getReceiptDict(lang);
    const safeShop = shop || {};
    const items = Array.isArray(receipt.receipt_items) && receipt.receipt_items.length > 0
        ? receipt.receipt_items
        : [{ item_name: safeShop.shop_name || dict.digitalReceipt, qty: 1, unit_price: Number(receipt.net_total) || Number(receipt.gross_total) || 0, vat_rate: 0, net_total: Number(receipt.net_total) || 0, gross_total: Number(receipt.gross_total) || 0 }];

    const moneyFn = moneyFormatter(receipt.currency || safeShop.currency || 'EUR', lang);

    const card = el('div', {
        position: 'fixed', top: '0', left: '-10000px', width: `${CARD_WIDTH}px`, boxSizing: 'border-box',
        background: COLORS.cardBg, padding: '0', overflow: 'hidden', color: COLORS.text,
        fontFamily: FONT_SANS, zIndex: '-1',
    }, { attrs: { id: `valuon-receipt-card-${Math.random().toString(36).slice(2, 8)}` } });

    card.appendChild(el('div', {
        height: '4px', width: '100%',
        background: `linear-gradient(90deg, ${COLORS.text} 0%, ${COLORS.text} 72%, ${COLORS.accentDot} 100%)`,
    }));

    const content = el('div', {
        position: 'relative', zIndex: '1', display: 'flex', flexDirection: 'column',
        padding: '44px 48px 40px',
    });
    content.appendChild(buildTopBlock(receipt, safeShop, opts, lang, dict));
    content.appendChild(buildItemsTable(items, moneyFn, dict));
    content.appendChild(buildTotalsBlock(receipt, items, moneyFn, dict));
    const sigVer = Number(receipt?.sig_version ?? 1);
    const resolvedWarrantyTerms = sigVer >= 3
        ? (receipt?.warranty_terms ?? '')
        : (receipt?.warranty_terms ?? safeShop.warranty_terms ?? '');
    const warrantyTermsBlock = buildWarrantyTermsBlock(resolvedWarrantyTerms, dict);
    if (warrantyTermsBlock) content.appendChild(warrantyTermsBlock);
    content.appendChild(buildVerifyBlock(receipt, opts.qrDataUrl, dict));
    content.appendChild(buildFooter(dict));
    card.appendChild(content);

    document.body.appendChild(card);
    return card;
}

return buildReceiptCard})()
function makeCard(){
 const b=cur,p=info(b),a=state(b),value=(a.price||'129.00').trim().replace('£','').replace(',','.')
 if(!/^\d{1,5}(\.\d{1,2})?$/.test(value))throw Error('Введи цену от 0 до 99999,99')
 const gross=Number(value),net=Math.round(gross*100/1.2)/100
 const item={item_name:(a.device||p.device)+' · '+(a.service||p.service),item_kind:'service',serial_number:'DEMO-0000',qty:1,unit_price:net,net_total:net,vat_rate:20,gross_total:gross,warranty_days:1,demoTerm:a.term||p.period}
 const r={receipt_number:'DEMO-'+String(b.i+1).padStart(3,'0'),currency:'GBP',purchase_date:new Date().toISOString(),payment_method:'card',receipt_items:[item],net_total:net,vat_amount:gross-net,gross_total:gross,sig_version:3,warranty_terms:'Illustrative figures only, including tax. No sale took place. This sample was prepared by Valuon and was not issued or endorsed by the shop.'}
 const card=receiptTemplate(r,{shop_name:b.name,address:b.city,country:'United Kingdom'},{lang:'en',qrDataUrl:qr})
 Object.assign(card.style,{position:'relative',left:'0',top:'0',zIndex:'0',textAlign:'left',fontSize:'14px',lineHeight:'normal'})
 return card
}
async function receiptCanvas(){
 const node=makeCard()
 let svg
 const w=800,h=node.offsetHeight
 try{
  svg='<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="'+h*2+'" viewBox="0 0 800 '+h+'"><foreignObject width="800" height="'+h+'"><div xmlns="http://www.w3.org/1999/xhtml"><style>*{box-sizing:border-box}.proof{padding:10px 12px;background:#fff8e9;border:1px solid #ecdbb9;border-radius:10px;margin:12px 0;overflow-wrap:anywhere}.proof.pass{background:#edf9f5;border-color:#badfd5}.proof summary{font-weight:650}.proof span{font-weight:400}.proof small{display:block;margin-top:6px}.proof form{display:grid;gap:7px}.proof select{width:100%}.refs{line-height:2}.filters #risk{width:100%;margin-top:8px}.stats{grid-template-columns:repeat(7,1fr)}@media(max-width:850px){.stats{grid-template-columns:repeat(3,1fr)}}</style>'+new XMLSerializer().serializeToString(node)+'</div></foreignObject></svg>'
 }finally{node.remove()}
 const img=new Image()
 img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg)
 await img.decode()
 const c=document.createElement('canvas');c.width=1600;c.height=h*2
 c.getContext('2d').drawImage(img,0,0)
 return c
}
function asPDF(c){
 const bytes=atob(c.toDataURL('image/jpeg',.98).split(',')[1])
 const h=Math.round(c.height/c.width*595),draw='q 595 0 0 '+h+' 0 0 cm /Card Do Q'
 let objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 '+h+'] /Resources << /XObject << /Card 5 0 R >> >> /Contents 4 0 R >>','<< /Length '+draw.length+' >>\nstream\n'+draw+'\nendstream','<< /Type /XObject /Subtype /Image /Width '+c.width+' /Height '+c.height+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+bytes.length+' >>\nstream\n'+bytes+'\nendstream']
 let doc='%PDF-1.4\n',offsets=''
 objects.forEach((v,i)=>{offsets+=String(doc.length).padStart(10,'0')+' 00000 n \n';doc+=(i+1)+' 0 obj\n'+v+'\nendobj\n'})
 doc+='xref\n0 6\n0000000000 65535 f \n'+offsets+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+doc.length+'\n%%EOF\n'
 return new Blob([Uint8Array.from(doc,t=>t.charCodeAt(0))],{type:'application/pdf'})
}
async function exportDemo(ext){
 let name='Valuon-DEMO-'+cur.id+'.'+ext
 try{let c=await receiptCanvas(),blob=ext==='pdf'?asPDF(c):await new Promise(r=>c.toBlob(r,'image/png'))
 if(!blob)throw Error()
 download(name,blob);return true}catch(e){toast(e.message?.startsWith('Введи')?e.message:'Не удалось скачать. Открой файл в Chrome.');return false}
}
function png(){return exportDemo('png')}
let renderID=0
async function preview(){
 const id=++renderID,box=$('sample')
 try{let c=await receiptCanvas();if(renderID!==id||!box.isConnected)return
 c.style='width:100%;display:block;height:auto';box.replaceChildren(c)}
 catch(e){if(id===renderID)box.textContent=e.message||'Ошибка предпросмотра'}
}


$('backup').onclick=()=>download('Valuon-progress-'+date()+'.json',new Blob([JSON.stringify({version:1,db,links:Object.fromEntries(items.filter(r=>r.shop_id).map(r=>[r.profile.id,r.shop_id]))})],{type:'application/json'}))
$('restore').onclick=()=>$('upload').click()
$('upload').onchange=async e=>{try{
 let file=e.target.files[0];if(!file)return;if(file.size>2000000)throw Error()
 let o=JSON.parse(await file.text());if(o.version!==1||!o.db||typeof o.db!=='object'||Array.isArray(o.db))throw Error()
 let n=0,stops=0,protectedCount=0
 const links=[]
 if(window.isDirty()&&!await flushDesk())return toast('Сначала сохрани изменения и разреши конфликты')
 const next={...db}
 for(let b of data){let a=o.db[b.id];if(!a)continue
 const local=state(b), incomingStop=a.status===8&&local.status!==8
 if(local.status===8 && a.status!==8){protectedCount++;continue}
 if(!incomingStop && !(a.updated>(local.updated||0)))continue
 if(!Number.isSafeInteger(a.updated)||Object.entries(a).some(([k,v])=>!['updated','history','status','via'].includes(k)&&(typeof v!=='string'||!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(k)))||!Number.isInteger(a.status??0)||!stages[a.status??0]||!Number.isInteger(a.via??0)||!channels[a.via??0]||!Array.isArray(a.history||[])||(a.history||[]).some(h=>!h||typeof h.s!=='string'||!Number.isSafeInteger(h.time)))throw Error()
 const latest=a.updated>(local.updated||0)
 if(incomingStop)stops++
 const history=[...(local.history||[]),...(a.history||[])]
 const unique=new Map(history.map(h=>[JSON.stringify([h.time,h.s]),h]))
 next[b.id]={...(latest?a:local),history:[...unique.values()].sort((x,y)=>y.time-x.time)}
 if(incomingStop)Object.assign(next[b.id],{status:8,next:'',updated:Math.max(Date.now(),a.updated,local.updated||0)})
 const link=o.links?.[b.id]
 if(!records.get(b.id).shop_id&&typeof link==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(link))links.push([b.id,link])
 n++}
 const verifiedLinks=[]
 const shopNames=new Map()
 for(const [id,shop_id] of links){
  if(!shopNames.has(shop_id)){
   try{
    const res=await request({action:'search_shops',query:shop_id,limit:1})
    const match=(res.items||[]).find(s=>s.id===shop_id)
    shopNames.set(shop_id,match?match.shop_name:null)
   }catch{shopNames.set(shop_id,null)}
  }
  const resolvedName=shopNames.get(shop_id)
  if(resolvedName)verifiedLinks.push([id,shop_id,resolvedName])
 }
 const skippedLinks=links.length-verifiedLinks.length
 if(confirm('Изменений: '+n+'. Новых запретов: '+stops+'. Сохранено запретов: '+protectedCount+'. Привязок: '+verifiedLinks.length+(skippedLinks?' (пропущено несуществующих: '+skippedLinks+')':'')+'. Объединить?')){
 for(const [id,shop_id,shop_name] of verifiedLinks)Object.assign(records.get(id),{shop_id,shop_name,linkChanged:true})
 lastMove=null;$('undoBar').hidden=true;db=next;save();filter();if(await flushDesk())toast('Импортировано: '+n)}
 }catch{toast('Не удалось прочитать резервную копию')}finally{e.target.value=''}}
$('csv').onclick=()=>{
 let a=[['№','Название','Город','Сайт','Instagram','Email','Телефон','Статус','Канал','Следующая дата','Заметки','Тема','Письмо','Direct','Проверка','Юрлицо или кандидат','Номер','Статус CH','Реестр','Основание','Дата проверки','Решение','Источник','Проверенный канал'],...view.map(b=>{let s=state(b),p=info(b);return [b.i+1,b.name,b.city,b.url,b.ig?'https://www.instagram.com/'+b.ig+'/':'',b.email,b.phone,stages[st(b)],channels[via(b)],s.next,s.notes,allowed(b,1)?s.subject??p.subject:'',allowed(b,1)?s.body??p.body:'',allowed(b,2)?s.direct??p.dm:'',labels[bucket(b)],checks[b.i].name,checks[b.i].num,checks[b.i].status,checks[b.i].num?registry+'company/'+checks[b.i].num:lookup(b),checks[b.i].reason,checks[b.i].checked,[s.permission,s.proof].filter(Boolean).join(' · '),checks[b.i].source,eligible(b)?channels[via(b)]:'']})]
 download('Valuon-'+date()+'.csv',new Blob(['\ufeff'+a.map(row=>row.map(v=>'"'+String(v??'').replace(/^\s*[=+\-@]/,"'$&").replaceAll('"','""')+'"').join(';')).join('\r\n')],{type:'text/csv;charset=utf-8'}))}
let day=date()
function newDay(){if(day!==date()){day=date();if(mode===6&&!['INPUT','TEXTAREA'].includes(document.activeElement.tagName))return filter();list();if(!['INPUT','TEXTAREA'].includes(document.activeElement.tagName))card()}}
window.addEventListener('focus',newDay);setInterval(newDay,60000)
let restoredPos=false
try{
  const savedPos=JSON.parse(sessionStorage.getItem(posKey)||'null')
  if(savedPos&&Number.isInteger(savedPos.mode)&&modes[savedPos.mode]){
    mode=savedPos.mode
    list()
    const match=savedPos.id&&view.find(b=>b.id===savedPos.id)
    if(match){
      cur=match
      tab=[0,1,4,5].includes(savedPos.tab)?savedPos.tab:5
      list();card()
      $('list').querySelector('.on')?.scrollIntoView({block:'center'})
      restoredPos=true
    }
  }
}catch(_){}
if(!restoredPos){filter();if(!view.length)reset(0)}
$('toggleFilters').onclick=()=>{
  const open=$('filterDrawer').hidden
  $('filterDrawer').hidden=!open
  $('toggleFilters').setAttribute('aria-expanded',String(open))
}
for(const dlg of [$('modal'),$('guide')]){
 dlg.addEventListener('close',()=>{
   if(dlg.contains($('toast'))){
     $('toast').hidden=true
     document.body.append($('toast'))
   }
   if(!document.querySelector('dialog[open]'))desk.dialog(false)
 })
 dlg.addEventListener('click',e=>{
   if(e.target!==dlg)return
   const r=dlg.getBoundingClientRect()
   if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dlg.close()
 })
}

window.refreshPilot=(id,active)=>{
 for(const row of items)if(row.shop_id===id)row.is_pilot=active
 if(records.get(cur.id).shop_id===id)card()
}
window.openPartner=id=>{const row=records.get(id);if(row){reset(0);pick(row.profile.i)}}
if(desk.draft?.length){
 for(const c of desk.draft){
   const row=records.get(c.id)
   if(!row)continue
   if(c.revision!==row.revision)conflicts.set(c.id,structuredClone(row))
   Object.assign(row,{shop_id:c.shop_id,shop_name:c.shop_name,enroll:c.enroll,resume:c.resume,linkChanged:true})
   db[c.id]=c.progress
 }
 window.openPartner(desk.draft[0].id)
 save()
}
desk.ready()
