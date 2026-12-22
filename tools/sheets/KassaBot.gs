/**
 * AutoBeam — KassaBot.gs: особистий Telegram-бот каси (працює в обидва боки).
 *   Ви → бот: прості оплати доставки США вносяться одразу; усе інше (вільний текст, відповіді на питання) —
 *   на лист «Бот: входящие», його розбирає агент Claude при найближчому запуску (9:40, 13:40, 17:40, 21:40).
 *   Бот → ви: підсумок агента, окреме повідомлення на кожне питання з листа «Банк: выгрузка»
 *   (відповідайте через «Ответить» — відповідь піде в колонку «Ответ», агент внесе за нею), результати розбору «входящих».
 *   Бот AutoBeam «Каса» на сервері лишається лише для надходжень на ФОП monobank (авансы).
 *
 * Пишете боту, наприклад:
 *     5110857 1921
 *     5099775 3322,00
 *     5080283 5189 ч            ← «ч» = оплачено частково (колонку I не заливати)
 *     5099648 2788,85 моно      ← інший рахунок (за замовчуванням «NovaPay UAH · А»)
 * Кожен рядок = одна оплата доставки США: останні цифри номера NP…NPG і сума в грн.
 * Бот знаходить рядок «Общей таблицы» (колонки B/C), перевіряє, що доставки з цим рядком у «Кассе» ще немає,
 * додає рядок у «Кассу» (перший порожній), ставить примітку з позицією, заливає I і, якщо I порожня,
 * записує туди $ за курсом продажу monobank (https://autobeam.com.ua/rate.json → usd_sell). Відповідає підсумком.
 *
 * Встановлення (один раз):
 *   1) @BotFather → /newbot → токен.
 *   2) Apps Script → Властивості скрипта: KB_BOT_TOKEN = токен.
 *   3) Напишіть новому боту /start, потім запустіть kbSetup() — він запам'ятає ваш чат (лише ваш чат може вносити оплати)
 *      і поставить перевірку нових повідомлень щохвилини.
 *   Додати ще людину: вона пише боту /start, ви запускаєте kbSetup() ще раз (додасть усі чати з /start).
 *   (Вебхук знімає getUpdates — тоді для нової людини спершу: php ~/autobeam_repo/tools/setup_api.php kassabot off.)
 *
 * Миттєві відповіді (без затримки до хвилини), після злиття на сервер:
 *   4) Розгорнути → Нове розгортання → Веб-застосунок: «Виконувати як: я», «Доступ: усі» → скопіювати URL (…/exec).
 *   5) На сервері: php ~/autobeam_repo/tools/setup_api.php kassabot  — токен бота, URL з п.4; скрипт покаже ключ.
 *   6) Властивості скрипта: KB_HOOK_KEY = цей ключ. Далі Telegram шле повідомлення через сервер одразу сюди (doPost).
 *   Після кожної зміни коду: Розгорнути → Керування розгортаннями → редагувати → Нова версія (URL той самий).
 */
const KB = {
  ACCOUNTS: [ // ключові слова в повідомленні → рахунок «Кассы»
    [/моно\s*а|mono\s*a|2805/i, 'Monobank UAH · А'],
    [/моно|mono/i, 'Monobank UAH'],
    [/приват\s*а/i, 'Privat24 UAH · А'],
    [/приват|privat/i, 'Privat24 UAH'],
    [/отп\s*а(?![а-яіїєґ])|otp\s*a(?![a-z])|8191/i, 'OTP UAH · А'],
    [/отп|otp/i, 'OTP UAH'],
    [/абанк|àbank|abank/i, 'àbank UAH'],
    [/пумб|pumb/i, 'PUMB UAH'],
    [/розетк|rozetka/i, 'Rozetka UAH'],
  ],
  DEFAULT_ACCOUNT: 'NovaPay UAH · А',
  FILL: '#f9cb9c',
  RATE_URL: 'https://autobeam.com.ua/rate.json',
};

function kbSetup() {
  const props = PropertiesService.getScriptProperties();
  const tok = props.getProperty('KB_BOT_TOKEN');
  if (!tok) throw new Error('Додайте KB_BOT_TOKEN у Властивості скрипта');
  const up = JSON.parse(UrlFetchApp.fetch('https://api.telegram.org/bot' + tok + '/getUpdates', { muteHttpExceptions: true }).getContentText());
  const chats = new Set((props.getProperty('KB_CHATS') || '').split(',').filter(String));
  let maxId = Number(props.getProperty('KB_OFFSET') || 0) - 1;
  (up.result || []).forEach(u => {
    maxId = Math.max(maxId, u.update_id);
    const m = u.message;
    if (m && m.chat && m.chat.type === 'private' && /^\/start/.test(m.text || '')) chats.add(String(m.chat.id));
  });
  if (!chats.size) throw new Error('Напишіть боту /start і запустіть kbSetup() ще раз');
  props.setProperty('KB_CHATS', Array.from(chats).join(','));
  props.setProperty('KB_OFFSET', String(maxId + 1));
  ScriptApp.getProjectTriggers().filter(t => ['kbPoll', 'kbNotify'].indexOf(t.getHandlerFunction()) >= 0).forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('kbPoll').timeBased().everyMinutes(1).create();
  ScriptApp.newTrigger('kbNotify').timeBased().everyMinutes(15).create();
  kbInbox_();
  chats.forEach(c => kbSend_(c, '✅ Бот каси підключено.\nОплата доставки: «останні цифри NP сума», напр. «5110857 1921» — вношу одразу.\nБудь-що інше пишіть як є («1380 пупирка Богдан К.») — агент внесе при найближчому запуску.\nНа мої питання відповідайте через «Ответить». /help — довідка.'));
}

function kbSend_(chat, text, replyTo) {
  const tok = PropertiesService.getScriptProperties().getProperty('KB_BOT_TOKEN');
  const p = { chat_id: chat, text: text.slice(0, 4000), disable_web_page_preview: 'true' };
  if (replyTo) p.reply_to_message_id = String(replyTo);
  const r = UrlFetchApp.fetch('https://api.telegram.org/bot' + tok + '/sendMessage', { method: 'post', muteHttpExceptions: true, payload: p });
  try { const j = JSON.parse(r.getContentText()); return j.ok ? j.result.message_id : null; } catch (e) { return null; }
}

const KB_INBOX = 'Бот: входящие';
const KB_INBOX_HEAD = ['ID', 'Дата', 'Время', 'Текст', 'Ответ на', 'Статус', 'Результат', 'Сообщено'];
function kbInbox_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(KB_INBOX);
  if (!sh) {
    sh = ss.insertSheet(KB_INBOX);
    sh.getRange(1, 1, 1, KB_INBOX_HEAD.length).setValues([KB_INBOX_HEAD]).setFontWeight('bold').setBackground(KB.FILL);
    sh.setFrozenRows(1);
    sh.getRange('B:B').setNumberFormat('dd.mm.yyyy');
    sh.getRange('C:C').setNumberFormat('@');
    sh.setColumnWidth(4, 360); sh.setColumnWidth(5, 220); sh.setColumnWidth(7, 320);
  }
  return sh;
}

/** Повідомлення, яке бот не вніс сам → лист «Бот: входящие» для агента. */
function kbToInbox_(m, replyInfo) {
  const sh = kbInbox_();
  const d = new Date(m.date * 1000);
  sh.appendRow([String(m.message_id), new Date(d.getFullYear(), d.getMonth(), d.getDate()),
    Utilities.formatDate(d, Session.getScriptTimeZone(), 'HH:mm'), m.text || m.caption || '(без тексту)', replyInfo || '', '', '', '']);
}

/** Щохвилини: нові повідомлення → оплати в «Кассу». */
// Резервний шлях: перевірка раз на хвилину. Коли увімкнено вебхук (миттєво, див. doPost), getUpdates повертає 409 — тоді нічого не робить.
function kbPoll() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const tok = props.getProperty('KB_BOT_TOKEN');
    const offset = Number(props.getProperty('KB_OFFSET') || 0);
    const r = UrlFetchApp.fetch('https://api.telegram.org/bot' + tok + '/getUpdates?timeout=0&offset=' + offset, { muteHttpExceptions: true });
    const up = JSON.parse(r.getContentText());
    if (!up.ok || !up.result.length) return;
    // зсуваємо offset ДО обробки — щоб повідомлення ніколи не внеслося двічі
    props.setProperty('KB_OFFSET', String(up.result[up.result.length - 1].update_id + 1));
    up.result.forEach(u => kbUpdate_(u));
  } finally { lock.releaseLock(); }
}

// Миттєвий шлях: Telegram → сервер autobeam.com.ua/api/kb_hook.php → сюди (веб-застосунок).
// Сервер передає ключ ?k= (KB_HOOK_KEY у Властивостях скрипта, його показує setup_api.php kassabot).
function doPost(e) {
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty('KB_HOOK_KEY');
  if (!key || !e || !e.parameter || e.parameter.k !== key) return ContentService.createTextOutput('no');
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return ContentService.createTextOutput('busy');
  try {
    const u = JSON.parse(e.postData.contents);
    kbUpdate_(u);
  } finally { lock.releaseLock(); }
  return ContentService.createTextOutput('ok');
}

// Одне оновлення Telegram. Повтор того самого update_id (повторна доставка) ігнорується.
function kbUpdate_(u) {
  const cache = CacheService.getScriptCache();
  if (cache.get('kbu' + u.update_id)) return;
  cache.put('kbu' + u.update_id, '1', 21600);
  const props = PropertiesService.getScriptProperties();
  const chats = new Set((props.getProperty('KB_CHATS') || '').split(',').filter(String));
  const m = u.message;
  if (!m) return;
  const chat = String(m.chat.id);
  if (!chats.has(chat)) { kbSend_(chat, 'Немає доступу.'); return; }
  if (m.voice || m.audio || m.video_note) { kbSend_(chat, '🎤 Голосові не читаю — надішли текстом (диктування з клавіатури або скопійована розшифровка). Нічого не внесено.', m.message_id); return; }
  if (!(m.text || m.caption)) return;
  try {
    // відповідь на питання бота → колонка «Ответ» у «Банк: выгрузка» (або в «входящие», якщо питання звідти)
    if (m.reply_to_message && kbAnswer_(m)) { kbSend_(chat, '📥 Відповідь прийняв — агент внесе при найближчому запуску.', m.message_id); return; }
    const res = kbHandle_(m.text || m.caption || '');
    if (res === null) { kbToInbox_(m, m.reply_to_message ? 'на: ' + (m.reply_to_message.text || '').slice(0, 80) : ''); kbSend_(chat, '📥 Записав — агент розбере при найближчому запуску.', m.message_id); }
    else kbSend_(chat, res, m.message_id);
  } catch (err) { kbSend_(chat, '⚠️ Помилка: ' + err.message + '\nНічого не внесено з цього повідомлення.'); }
}

function kbHandle_(text) {
  if (/^\/(start|help)/.test(text)) {
    return 'Як писати (кожна оплата — окремий рядок):\n'
      + '• 5110857 1921 — доставка США, рахунок NovaPay UAH · А\n'
      + '• 5110857 1921 моно — інший рахунок (моно, моно а, приват, приват а, отп, абанк, пумб, розетка)\n'
      + '• 5080283 5189 ч — оплачено частково (I не заливаю)\n'
      + '• дата: 5110857 1921 10.12 — якщо платили не сьогодні\n'
      + 'Номер — останні цифри NP…NPG (від 5 цифр). Сума в грн.';
  }
  const lines = text.split(/\n+/).map(s => s.trim()).filter(String);
  if (!lines.length || !lines.every(l => KB_PAY_RE.test(l))) return null; // не оплата доставки → у «входящие» для агента
  const out = [];
  const ctx = kbContext_();
  // номер має бути в «Общей», інакше це не доставка (напр. «15000 1000») → агенту
  const known = lines.every(l => { const n = l.match(KB_PAY_RE)[1]; const re = new RegExp(n + 'NPG$', 'i'); return ctx.mVals.some((r, i) => i > 0 && (re.test(r[1].trim()) || re.test(r[2].trim()))); });
  if (!known) return null;
  lines.forEach(line => out.push(kbOne_(line, ctx)));
  return out.join('\n\n');
}

function kbContext_() {
  const ss = SpreadsheetApp.getActive();
  const main = ss.getSheetByName('Общая таблица');
  const kassa = ss.getSheetByName('Касса');
  const mLast = main.getLastRow();
  const mVals = main.getRange(1, 1, mLast, 9).getDisplayValues(); // A..I
  const kVals = kassa.getRange(1, 1, kassa.getLastRow(), 6).getDisplayValues();
  let rate = null;
  try { rate = Number(JSON.parse(UrlFetchApp.fetch(KB.RATE_URL, { muteHttpExceptions: true }).getContentText()).usd_sell) || null; } catch (e) {}
  return { ss: ss, main: main, kassa: kassa, mVals: mVals, kVals: kVals, rate: rate };
}

const KB_PAY_RE = /^(?:NP)?0*(\d{5,})(?:NPG)?\s+(-?(?:\d{1,3}(?: \d{3})+|\d+)(?:[.,]\d{1,2})?)(\s+(?:ч|частк\S*|частин\S*|моно\s*а|mono\s*a|моно|mono|приват\s*а|приват|privat|отп|otp|абанк|àbank|abank|пумб|pumb|розетк\S*|rozetka|\d{1,2}\.\d{1,2}(?:\.\d{4})?))*\s*$/i;

function kbOne_(line, c) {
  const m = line.match(/^(?:NP)?0*(\d{5,})(?:NPG)?\s+(-?(?:\d{1,3}(?: \d{3})+|\d+)(?:[.,]\d{1,2})?)(.*)$/i);
  if (!m) return '❓ «' + line + '» — не зрозумів. Формат: «5110857 1921».';
  const num = m[1], amount = Math.abs(Number(m[2].replace(/\s/g, '').replace(',', '.'))), rest = m[3] || '';
  const partial = /(^|\s)(ч|частк|частин)/i.test(rest);
  let account = KB.DEFAULT_ACCOUNT;
  for (const [re, acc] of KB.ACCOUNTS) if (re.test(rest)) { account = acc; break; }
  const dm = rest.match(/(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?/);
  const now = new Date();
  const date = dm ? new Date(Number(dm[3] || now.getFullYear()), Number(dm[2]) - 1, Number(dm[1])) : new Date(now.getFullYear(), now.getMonth(), now.getDate());

  // рядки «Общей» з цим номером (B або C закінчується на цифри + NPG)
  const re = new RegExp(num + 'NPG$', 'i');
  const rows = [];
  c.mVals.forEach((r, i) => { if (i > 0 && (re.test(r[1].trim()) || re.test(r[2].trim()))) rows.push(i + 1); });
  if (!rows.length) return '❓ ' + num + ' — у «Общей» такого номера NP…NPG немає. Нічого не внесено.';
  const npFull = (c.mVals[rows[0] - 1][1] || c.mVals[rows[0] - 1][2]).trim();
  const rowsTxt = rows.join(' + ');
  const pos = rows.map(r => c.mVals[r - 1][5]).join(' + ');

  // дубль: «Доставка США» з цим рядком уже є
  const dup = c.kVals.find(k => k[2] === 'Доставка США' && k[3].replace(/\s/g, '').split('+').some(x => rows.indexOf(Number(x)) >= 0));
  if (dup) return '⚠️ ' + rowsTxt + ' ' + pos + ' — доставка вже є в «Кассе» (' + dup[0] + ', ' + dup[1] + ', ' + dup[4] + '). Нічого не внесено.';

  // перший порожній рядок «Кассы» (після останнього заповненого в A:F)
  let last = c.kVals.length;
  while (last > 1 && c.kVals[last - 1].every(v => v === '')) last--;
  const target = last + 1;
  const kr = c.kassa.getRange(target, 1, 1, 6);
  kr.setValues([[date, account, 'Доставка США', rowsTxt, -amount, npFull]]);
  c.kassa.getRange(target, 1).setNumberFormat('dd.mm.yyyy');
  c.kassa.getRange(target, 4).setNote(pos);
  c.kVals.push(kr.getDisplayValues()[0]);
  SpreadsheetApp.flush();
  const check = c.kassa.getRange(target, 5).getValue();
  if (Math.abs(Number(check) + amount) > 0.001) return '⚠️ ' + rowsTxt + ' — запис у «Кассу» не підтвердився, перевірте рядок ' + target + '.';

  // колонка I: звірка / заповнення, заливка
  let msg = '✅ ' + rowsTxt + ' ' + pos + '\n' + Utilities.formatDate(date, Session.getScriptTimeZone(), 'dd.MM') + ' · ' + account + ' · −' + amount.toFixed(2).replace('.', ',') + ' грн';
  const usd = c.rate ? amount / c.rate : null;
  const iVals = rows.map(r => c.mVals[r - 1][8]);
  const iSum = iVals.reduce((s, v) => s + (Number(String(v).replace(/\s/g, '').replace(',', '.')) || 0), 0);
  if (usd !== null) msg += ' ≈ $' + usd.toFixed(2) + ' (курс ' + c.rate + ')';
  if (iSum > 0 && usd !== null) {
    const diff = usd - iSum;
    msg += '\nI в «Общей»: $' + iSum.toFixed(2) + (Math.abs(diff) > 2 ? ' ❗ різниця $' + diff.toFixed(2) + ' — I не змінював, напишіть, якщо виправити' : ' ✓');
  } else if (iSum === 0 && usd !== null && rows.length === 1) {
    c.main.getRange(rows[0], 9).setValue(Math.round(usd * 100) / 100);
    msg += '\nI було порожнє → записав $' + usd.toFixed(2);
  } else if (iSum === 0) {
    msg += '\nI порожнє — не заповнював (' + (rows.length > 1 ? 'пара рядків' : 'немає курсу') + ')';
  }
  if (!partial) rows.forEach(r => c.main.getRange(r, 9).setBackground(KB.FILL));
  else msg += '\nЧасткова оплата — I не заливав.';
  return msg;
}


/** Відповідь (reply) на повідомлення бота з питанням → «Ответ». true, якщо знайшли питання. */
function kbAnswer_(m) {
  const qid = String(m.reply_to_message.message_id);
  const text = m.text || m.caption || '';
  const ss = SpreadsheetApp.getActive();
  const bank = ss.getSheetByName('Банк: выгрузка');
  if (bank && bank.getLastRow() > 1) {
    const v = bank.getRange(2, 1, bank.getLastRow() - 1, 18).getDisplayValues();
    for (let i = 0; i < v.length; i++) if (v[i][17] === qid) {
      bank.getRange(i + 2, 17).setValue(text);
      bank.getRange(i + 2, 15).setValue('ответ');
      return true;
    }
  }
  const inbox = ss.getSheetByName(KB_INBOX);
  if (inbox && inbox.getLastRow() > 1) {
    const v = inbox.getRange(2, 1, inbox.getLastRow() - 1, 8).getDisplayValues();
    for (let i = 0; i < v.length; i++) if (v[i][7] === qid) {
      kbToInbox_(m, 'ответ на вопрос по сообщению ' + v[i][0] + ': ' + v[i][3].slice(0, 80) + ' → ' + v[i][6].slice(0, 120));
      return true;
    }
  }
  return false;
}

/** Кожні 15 хв: нове від агента → вам у бот (підсумок, окремо кожне питання, результати «входящих»). */
function kbNotify() {
  const props = PropertiesService.getScriptProperties();
  const chats = (props.getProperty('KB_CHATS') || '').split(',').filter(String);
  if (!chats.length) return;
  const chat = chats[0];
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const ss = SpreadsheetApp.getActive();
    const bank = ss.getSheetByName('Банк: выгрузка');
    let summary = { in: 0, had: 0, skip: 0 };
    let qCount = 0;
    if (bank && bank.getLastRow() > 1) {
      const n = bank.getLastRow() - 1;
      const v = bank.getRange(2, 1, n, 18).getDisplayValues();
      for (let i = 0; i < n; i++) {
        const r = v[i], st = r[14].toLowerCase();
        if (!st || st === 'ответ' || r[17]) continue; // ще не розібрано / чекає агента / уже повідомлено
        if (st.indexOf('вопрос') === 0) {
          const txt = '❓ ' + r[1] + ' ' + r[2] + ' · ' + r[3] + ' · ' + r[4] + ' ' + r[5] + (r[10] ? ' · ' + r[10] : '')
            + (r[8] ? '\n' + r[8].slice(0, 120) : '') + '\n\n' + r[15] + '\n\n↩️ Відповідайте на це повідомлення.';
          const id = kbSend_(chat, txt);
          if (id) { bank.getRange(i + 2, 18).setValue(String(id)); qCount++; }
        } else {
          if (st.indexOf('в кассе') === 0) summary.in++; else if (st.indexOf('уже') === 0) summary.had++; else if (st.indexOf('пропуск') === 0) summary.skip++;
          bank.getRange(i + 2, 18).setValue('сообщено');
        }
      }
    }
    const inbox = ss.getSheetByName(KB_INBOX);
    const done = [];
    if (inbox && inbox.getLastRow() > 1) {
      const n = inbox.getLastRow() - 1;
      const v = inbox.getRange(2, 1, n, 8).getDisplayValues();
      for (let i = 0; i < n; i++) {
        const r = v[i];
        if (!r[5] || r[7]) continue;
        const isQ = r[5].toLowerCase().indexOf('вопрос') === 0;
        const id = kbSend_(chat, (isQ ? '❓ ' : '✅ ') + r[3].slice(0, 100) + '\n→ ' + r[6] + (isQ ? '\n\n↩️ Відповідайте на це повідомлення.' : ''), Number(r[0]) || null);
        inbox.getRange(i + 2, 8).setValue(id ? String(id) : 'да');
        done.push(1);
      }
    }
    if (summary.in + summary.had + summary.skip > 0 || qCount) {
      kbSend_(chat, '🧾 Банк → каса: внесено ' + summary.in + ', уже було ' + summary.had + ', пропущено ' + summary.skip + (qCount ? ', питань ' + qCount + ' (окремими повідомленнями)' : '') + '.');
    }
  } finally { lock.releaseLock(); }
}
