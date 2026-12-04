// =====================================================
// Монітор нових лотів eBay → Telegram @autobeam_monitor_bot
//
// Окремий файл (поруч з eBay.gs — використовує його підбір позицій DATA).
// Встановлення: функція monitorSetup → «Выполнить» (один раз).
//
// Аркуш «Запити»: A Увімк. | B Позиція DATA | C Макс. $ (з доставкою) | D Запит eBay | E Мінус-слова | F Примітка
//   • однаковий запит у кількох рядках = один пошук (бот сам визначає позицію за назвою лота);
//   • позиція не з DATA — бот перевіряє лише запит і ціну;
//   • кожні 2–6 хвилин (залежить від кількості запитів): нові оголошення з США (Buy It Now / Best Offer), ціна + доставка ≤ ліміту;
//   • кожен лот приходить один раз; повторно — лише якщо ціну знизили.
// =====================================================

const MON = {
  SHEET: 'Запити',
  SEEN: 'eBay бачені',
  DAY_BUDGET: 4800,         // пошуків eBay на добу (ліміт 5 000, запас 200)
  MIN_INTERVAL: 2,          // хв — частіше не можна через ліміт часу роботи скриптів Google (90 хв/добу)
  MAX_MSG: 15,              // не більше повідомлень за одну перевірку
  // загальні мінус-слова: не фара в зборі / не оригінал
  MINUS: ['lens only', 'replacement lens', 'headlight lens', 'lens cover', 'lens replacement', 'housing only', 'headlight housing', 'back housing', 'bulb', 'ballast', 'bracket', 'tab repair', 'repair kit', 'module only',
          ' depo', ' tyc', 'aftermarket', 'replacement for', 'sticker', 'decal', 'tint film', 'tint kit', ' film', 'harness', 'pigtail',
          'socket', 'screw', 'bolt kit', 'diecast', ' toy ', 'manual'],
};


function monitorSetup() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'monitorRun')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('monitorRun').timeBased().everyMinutes(1).create(); // сам вирішує, чи час перевіряти
  monitorSeenSheet_();
  monitorRun();
}

function monitorRun() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    monitorRun_();
  } finally {
    lock.releaseLock();
  }
}

function monitorRun_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(MON.SHEET);
  const key = PropertiesService.getScriptProperties().getProperty('EBAY_FEED_KEY');
  if (!sh || !key) return;
  const last = sh.getLastRow();
  if (last < 2) return;

  const dataNames = ebayDataNames_(ss);
  const inData = {};
  dataNames.forEach(n => inData[n] = true);

  // увімкнені рядки → групи за запитом
  const groups = {};
  sh.getRange(2, 1, last - 1, 6).getValues().forEach(r => {
    const on = r[0] === true, name = String(r[1]).trim(), max = Number(r[2]), q = String(r[3]).trim().toLowerCase();
    if (!on || !name || !(max > 0) || !q) return;
    const minus = String(r[4]).toLowerCase().split(/[,\s]+/).map(w => w.replace(/^-/, '')).filter(w => w);
    (groups[q] = groups[q] || []).push({ name: name, max: max, minus: minus, data: !!inData[name], side: ebaySideOf_(name) });
  });
  let queries = Object.keys(groups).sort();
  if (!queries.length) return;
  monitorWarnMissing_(groups, key);

  // частота від кількості запитів: 3 запити — кожні 2 хв, 17 — кожні 6 хв (щоб уміститися в 5 000 пошуків/добу)
  const props = PropertiesService.getScriptProperties();
  const interval = Math.max(MON.MIN_INTERVAL, Math.ceil(queries.length * 1440 / MON.DAY_BUDGET));
  const lastRun = Number(props.getProperty('MON_LAST')) || 0;
  if (Date.now() - lastRun < interval * 60000 - 20000) return;
  props.setProperty('MON_LAST', String(Date.now()));
  if (props.getProperty('MON_INTERVAL') !== String(interval)) {
    if (props.getProperty('MON_INTERVAL')) {
      monitorSend_(key, '⏱ Увімкнено запитів: ' + queries.length + '. Перевіряю кожні ' + interval + ' хв.');
    }
    props.setProperty('MON_INTERVAL', String(interval));
  }

  const seen = monitorSeenLoad_();
  const fresh = [];
  let sent = 0;

  queries.forEach(q => {
    const rows = groups[q];
    const maxLimit = Math.max.apply(null, rows.map(r => r.max)) * 2; // ×2 — щоб не пропустити пари (ліва + права)
    const search = sq => UrlFetchApp.fetch(EB.FEED_URL + '?search=' + encodeURIComponent(sq) + '&max=' + maxLimit, {
      headers: { 'X-AB-Key': key }, muteHttpExceptions: true,
    });
    // розширений запит (без марки, «mach-e» = «mache» = «mach e»); якщо eBay його не прийняв — звичайний
    const wide = monitorQuery_(q);
    let resp = search(wide), items = null;
    if (resp.getResponseCode() === 200) items = JSON.parse(resp.getContentText()).items || [];
    if (wide !== q && (!items || !items.length)) {
      if (!items) console.warn('Пошук «' + wide + '»: ' + resp.getContentText().slice(0, 200));
      resp = search(q);
      items = resp.getResponseCode() === 200 ? JSON.parse(resp.getContentText()).items || [] : null;
    }
    if (!items) { console.warn('Пошук «' + q + '»: ' + resp.getContentText().slice(0, 200)); return; }
    // рядки на блоки / скло / корпуси / маски — для них «не фара в зборі» не відсіюємо
    const partsQ = rows.some(r => /блок|модул|скло|стекл|корпус|маск|lens|housing|module|ballast/i.test(r.name + ' ' + q));

    items.forEach(it => {
      if (!it.id || sent >= MON.MAX_MSG) return;
      const title = String(it.title);
      const tl = ' ' + title.toLowerCase() + ' ';
      if (MON.MINUS.some(w => tl.indexOf(w) >= 0)) return;
      if (!partsQ && monitorJunk_(title)) return;          // дрібна деталь (кнопка, болт, кришка, датчик…), а не фара/ліхтар у зборі
      if (monitorAftermarket_(title, it.condition)) return; // аналог / Китай — не надсилаємо, лише OEM
      const total = Math.round((it.price + (it.ship || 0)) * 100) / 100;

      const hit = monitorWhich_(title, rows, dataNames, q);
      if (!hit) return;
      if (hit.minus.some(w => tl.indexOf(w) >= 0)) return;
      if (total > hit.max) return;

      const prev = seen[it.id];
      if (prev !== undefined && total >= prev - 1) return; // вже надсилали за цю або нижчу ціну

      const shipTxt = it.ship === null || it.ship === undefined ? ' + доставка ?' : (it.ship > 0 ? ' + $' + it.ship.toFixed(2) + ' доставка' : ' (доставка безкоштовна)');
      const drop = prev !== undefined ? '📉 <b>Знижка:</b> було $' + prev.toFixed(2) + '\n' : '';
      const text =
        '🔔 <b>' + monitorEsc_(hit.label) + '</b>\n' +
        drop +
        '💵 $' + it.price.toFixed(2) + shipTxt + ' = <b>$' + total.toFixed(2) + '</b> (ліміт $' + hit.max + ')\n' +
        monitorEsc_(title) + '\n' +
        (it.listed ? '🕒 виставлено ' + monitorAgo_(it.listed) + '\n' : '') +
        [it.condition, it.options.indexOf('BEST_OFFER') >= 0 ? 'можна торгуватись' : 'Buy It Now', it.fb !== null ? 'продавець ' + it.fb + '%' : '']
          .filter(x => x).join(' · ') + '\n' +
        '<a href="' + it.url + '">Відкрити лот</a>';
      if (monitorSend_(key, text, it.img)) {
        sent++;
        seen[it.id] = total;
        fresh.push([it.id, total, new Date()]);
      }
    });
  });

  monitorSeenSave_(fresh);
}

// Запит до eBay ширший за «Запити»: продавці часто не пишуть марку («2024 Cx90 Headlight», «Mustang Mach E …»)
// і пишуть модель по-різному. Тому марку прибираємо (якщо лишається модель), а слово з дефісом шукаємо в усіх
// написаннях через АБО: «mach-e» → «(mach-e, mache, mach)», «cx-90» → «(cx-90, cx90)». Зайве відсіює підбір позиції.
function monitorQuery_(q) {
  let s = ' ' + String(q).toLowerCase().replace(/\s+/g, ' ').trim() + ' ';
  const brand = /\s(land rover|mercedes-benz|mercedes benz|mercedes|volkswagen|vw|chevrolet|chevy|ford|jeep|kia|honda|acura|toyota|mazda|nissan|audi|subaru|infiniti|lexus|hyundai|dodge|tesla|bmw|genesis|lincoln|cadillac|gmc|buick|chrysler|volvo|porsche|mitsubishi|rivian|polestar)\s/;
  const rest = s.replace(brand, ' ').trim().split(' ').filter(x => MON_GENERIC.indexOf(x) < 0);
  // марку лишаємо, якщо без неї модель коротка або звичайне слово: «mazda 3», «lexus rx», «audi a3», «chevrolet bolt»
  if (rest.length && rest.some(x => x.replace(/-/g, '').length >= 4 || /^[a-z]+-?\d+$|^[a-z]{2,}\d/.test(x) && x.replace(/-/g, '').length >= 3) &&
      !rest.some(x => ['bolt'].indexOf(x) >= 0)) s = s.replace(brand, ' ');
  return s.trim().split(' ').map(x => {
    const m = x.match(/^([a-z]+)-([a-z0-9]+)$/);
    if (!m) return x;
    const v = [x, m[1] + m[2]];
    if (m[1].length >= 4) v.push(m[1]);           // «mach» (але не «cx», «cr», «e»)
    return '(' + v.join(', ') + ')';
  }).join(' ');
}

// Яка увімкнена позиція підходить під назву лота. Повертає {label, max, minus} або null.
function monitorWhich_(title, rows, dataNames, q) {
  // окреме ДХВ / протитуманка: якщо в DATA-рядках запиту немає окремого ДХВ — шукаємо як фару, але з позначкою
  const drlRows = rows.filter(r => r.data && ebayKind_(r.name, true) === 'drl');
  if (ebayKind_(title) === 'drl' && !drlRows.length) {
    const h = monitorWhich_(title + ' headlight', rows, dataNames, q);
    return h ? Object.assign(h, { label: '💡 ДХВ / не фара — ' + h.label }) : null;
  }
  // рядки не з DATA (або перейменовані) — лише якщо лот справді про ту модель / бік / роки (02.12.2026: на «Mazda CX-5 26+ LH»
  // прийшла протитуманка Mazda 6 2011-2017, бо після перейменування в DATA рядок перевірявся тільки за запитом і ціною)
  const free = rows.filter(r => !r.data && monitorFreeOk_(title, q, r.name));
  // без року в назві лота не відрізнити старе покоління від потрібного (Escape 17–19 vs 23+) — такі лоти не шлемо,
  // якщо позиція з роками (власник 23.11: «старі ескейпи, не потрібно»). Рядки без позиції DATA — як і раніше.
  if (!ebayYears_(title).length && rows.some(r => r.data && ebayYears_(r.name).length)) {
    if (!free.length) return null;
    rows = free;
  }
  const byName = {};
  rows.filter(r => r.data).forEach(r => byName[r.name] = r);

  // пара в одному лоті — лише якщо ввімкнені обидві сторони; ліміт = сума
  if (ebaySideOf_(title) === 'LR') {
    const L = ebayMatch_(title, '', dataNames, [], 'LH'), R = ebayMatch_(title, '', dataNames, [], 'RH');
    const l = monitorPick_(L, byName), r = monitorPick_(R, byName);
    if (l && r) return { label: 'Пара: ' + l.name + ' + ' + r.name, max: l.max + r.max, minus: l.minus.concat(r.minus) };
  } else if (Object.keys(byName).length) {
    const m = ebayMatch_(title, '', dataNames, [], null);
    const p = monitorPick_(m, byName);
    if (p) return { label: p.name + (p.maybe ? ' (уточніть по фото)' : ''), max: p.max, minus: p.minus };
  }
  if (free.length) {
    const f = free.reduce((a, b) => (a.max >= b.max ? a : b));
    return { label: f.name, max: f.max, minus: f.minus };
  }
  return null;
}

// Лот підходить рядку без позиції DATA: усі слова моделі із запиту є в назві (cx-5 = cx5 = cx 5), бік не протилежний,
// роки перетинаються (якщо є і там, і там), для запиту на фару — не окрема протитуманка / ДХВ.
const MON_GENERIC = ['headlight', 'headlights', 'headlamp', 'headlamps', 'head', 'light', 'lights', 'lamp', 'lamps', 'oem', 'led', 'front', 'assembly', 'tail'];
function monitorFreeOk_(title, q, name) {
  const t = String(title).toLowerCase(), tc = t.replace(/[\s\-_.\/]/g, '');
  const words = String(q || '').toLowerCase().split(/\s+/).filter(w => w && MON_GENERIC.indexOf(w) < 0);
  if (words.some(w => tc.indexOf(w.replace(/[\-_.\/]/g, '')) < 0)) return false;
  const side = ebaySideOf_(name), ts = ebaySideOf_(title);
  if (side && ts && ts !== 'LR' && ts !== side) return false;
  const ny = ebayYears_(name), ty = ebayYears_(title);
  if (ny.length && ty.length && !ty.some(y => ny.indexOf(y) >= 0)) return false;
  if (/head\s*light|headlamp/.test(String(q)) && ebayKind_(title) === 'drl') return false;
  return true;
}

// Увімкнений рядок «Запитів» з назвою як у DATA (… LH / … RH), але такої позиції в DATA немає — найчастіше після
// перейменування в DATA. Повідомляємо в Telegram раз на добу, щоб оновили «Запити».
function monitorWarnMissing_(groups, key) {
  const names = {};
  Object.keys(groups).forEach(q => groups[q].forEach(r => { if (!r.data && /\b(lh|rh)\s*$/i.test(r.name)) names[r.name] = true; }));
  const list = Object.keys(names);
  const props = PropertiesService.getScriptProperties();
  const sig = list.sort().join('|'), today = Utilities.formatDate(new Date(), 'Europe/Kiev', 'yyyy-MM-dd');
  if (!list.length) { props.deleteProperty('MON_WARN'); return; }
  if (props.getProperty('MON_WARN') === today + '#' + sig) return;
  props.setProperty('MON_WARN', today + '#' + sig);
  monitorSend_(key, '⚠️ У «Запитах» увімкнені позиції, яких немає в DATA (перейменували?):\n' +
    list.map(n => '• ' + monitorEsc_(n)).join('\n') +
    '\nПоки не оновите назву, бот шле по них лише лоти з тією ж моделлю, боком і роками.');
}

// Дрібна деталь, а не фара / ліхтар / ДХВ у зборі. Перевірено 30.11.2026 на всіх 241 купленому лоті «Входящих»
// (жоден лот з фарою не відсіюється) і на прикладах «мимо» від власника: болти, гайки, кнопки світла, кришки,
// прокладки, «Headlamp Components-…» від дилерів, підрульовий перемикач, датчик сонця.
const MON_JUNK = /\b(switch(es)?|sensors?|clock ?spring|u-?nuts?|nuts?|(?<!chevy )(?<!chevrolet )bolts?(?![ -]?e?uv\b)(?![ -]?ev\b)|screws?|gaskets?|seals?|caps?|clips?|retainers?|grommets?|components?|wiring|harness(es)?|connectors?|plugs?|pigtails?|computer|ecu|bulbs?|motors?|actuators?|level(l)?ing|adjusters?|cables?|relays?|fuses?|wiper|steering|dash(board)?|interior|dome|map light|reading light|mirror|door|puddle|washer|nozzle|camera|radar|sunload|knob|dimmer|gauge|cluster|brackets?|mounts?|covers?|vent|cleaner)\b/;
const MON_LAMP = /head ?lights?|head ?lamps?|tail ?lights?|tail ?lamps?|\bdrl\b|daytime running|fog ?(light|lamp)s?|signal (light|lamp)|marker (light|lamp)|\blamps?\b|\blights?\b|\bfaro\b/;
function monitorJunk_(title) {
  const t = String(title).toLowerCase();
  if (MON_JUNK.test(t)) return true;
  // немає слова «фара/ліхтар/світло» — не фара; виняток — назва лише з парт-номера («PJ6B13E015BC»)
  if (!MON_LAMP.test(t) && !(t.split(/\s+/).length <= 3 && /\b(?=[a-z0-9-]*\d)(?=[a-z0-9-]*[a-z])[a-z0-9-]{8,}\b/.test(t))) return true;
  return false;
}

// однозначний збіг — та позиція; кілька варіантів — увімкнена з найбільшим лімітом, позначка «схоже»
function monitorPick_(m, byName) {
  if (m.name) return byName[m.name] ? Object.assign({ maybe: false }, byName[m.name]) : null;
  const cands = String(m.hint || '').split(' | ').map(s => s.trim()).filter(s => byName[s]);
  if (!cands.length) return null;
  const best = cands.map(c => byName[c]).reduce((a, b) => (a.max >= b.max ? a : b));
  return Object.assign({ maybe: true }, best, { name: cands.join(' / ') });
}

// photo — фото лота: повідомлення приходить з картинкою (підпис = текст)
// Аналог (Китай, aftermarket): типові ознаки в назві + «новий» без слова OEM/Genuine/Factory.
// Б/в і «на запчастини» майже завжди оригінал — їх пропускаємо, якщо в назві немає явних ознак аналога.
const MON_AFTER_BRANDS = ['depo', 'tyc', 'spyder', 'anzo', 'morimoto', 'sockir', 'ecotric', 'partsam', 'labwork', 'kiwi master',
  'dna motoring', 'auto dynasty', 'eagle eye', 'k-metal', 'akkon', 'winjet', 'xtune', 'x-tune', 'alpha owls', 'oracle', 'recon',
  'goodyear', 'garage-pro', 'garage pro', 'keystone', 'aftermarket', 'non-oem', 'non oem', 'oe style', 'oem style',
  'oe-style', 'oem-style', 'capa', 'nsf certified'];
// слова стилю — у Китаю часто, але бувають і в назвах б/в оригіналу (Camry SE «smoke tint» купували) — лише без OEM
const MON_AFTER_STYLE = ['replacement', 'brand new pair', 'smoked', 'black housing', 'sequential', 'demon eye', 'halo'];
function monitorAftermarket_(title, condition) {
  const t = ' ' + String(title).toLowerCase().replace(/[^a-z0-9 \-]+/g, ' ') + ' ';
  const oem = /\b(oem|genuine|factory|original|oe)\b/.test(t) && !/\b(oem|oe)[\s-]style\b/.test(t);
  if (/^\s*(for|fits|fit)\s/.test(t) && !/^\s*for\s+parts?\b/.test(t)) return true; // «For 2022-2025 Mazda CX-5 …» — класика Китаю; «For Parts» — б/в оригінал
  if (/\b(fits|compatible with|replaces|replace for)\b/.test(t) && !oem) return true;
  if (/\bpair\b.*\b(left|right|driver|passenger)\b.*\bnew\b/.test(t) && !oem) return true;
  if (MON_AFTER_BRANDS.some(b => t.indexOf(' ' + b + ' ') >= 0 || t.indexOf(' ' + b) >= 0 && b.length > 5)) return true;
  if (!oem && MON_AFTER_STYLE.some(b => t.indexOf(' ' + b + ' ') >= 0)) return true; // «smoked», «halo»… — ознака Китаю лише без OEM у назві
  if (/^new\b/i.test(String(condition || '')) && !oem) return true;                 // новий без OEM у назві — найчастіше аналог
  return false;
}

function monitorSend_(key, text, photo) {
  const img = photo ? String(photo).replace(/\/s-l\d+\./, '/s-l800.') : '';
  const r = UrlFetchApp.fetch(EB.FEED_URL + '?notify=1', {
    method: 'post', contentType: 'application/json', payload: JSON.stringify({ text: text, photo: img }),
    headers: { 'X-AB-Key': key }, muteHttpExceptions: true,
  });
  return r.getResponseCode() === 200 && /"ok":true/.test(r.getContentText());
}

function monitorAgo_(iso) {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (min < 60) return min + ' хв тому';
  if (min < 48 * 60) return Math.round(min / 60) + ' год тому';
  return Math.round(min / 1440) + ' дн тому';
}

function monitorEsc_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}


// ---------- які лоти вже надсилали (прихований аркуш, зберігається 30 днів) ----------

function monitorSeenSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(MON.SEEN);
  if (!sh) {
    sh = ss.insertSheet(MON.SEEN);
    sh.getRange(1, 1, 1, 3).setValues([['Лот', 'Ціна $', 'Коли']]).setFontWeight('bold');
    sh.hideSheet();
  }
  return sh;
}

function monitorSeenLoad_() {
  const sh = monitorSeenSheet_();
  const last = sh.getLastRow();
  const out = {};
  if (last < 2) return out;
  sh.getRange(2, 1, last - 1, 2).getValues().forEach(r => {
    if (r[0] === '') return;
    const id = String(r[0]), p = Number(r[1]);
    if (out[id] === undefined || p < out[id]) out[id] = p;
  });
  return out;
}

function monitorSeenSave_(fresh) {
  const sh = monitorSeenSheet_();
  if (fresh.length) sh.getRange(sh.getLastRow() + 1, 1, fresh.length, 3).setValues(fresh);
  // раз на добу прибираємо записи старші 30 днів
  const props = PropertiesService.getScriptProperties();
  const today = new Date().toDateString();
  if (props.getProperty('MON_PRUNE') === today) return;
  props.setProperty('MON_PRUNE', today);
  const last = sh.getLastRow();
  if (last < 3) return;
  const cut = Date.now() - 30 * 86400000;
  const keep = sh.getRange(2, 1, last - 1, 3).getValues().filter(r => r[2] instanceof Date && r[2].getTime() >= cut);
  sh.getRange(2, 1, last - 1, 3).clearContent();
  if (keep.length) sh.getRange(2, 1, keep.length, 3).setValues(keep);
}
