/**
 * AutoBeam — Bank.gs: операції monobank / NovaPay → лист «Банк: выгрузка» (для щоденного агента Claude, який розносить їх у «Кассу»).
 * Дані бере з https://autobeam.com.ua/admin/bank_feed.php (сервер збирає їх щодня після 22:00: tools/bank_fetch.php).
 *
 * Встановлення: вставити файл у Apps Script таблиці Headlights → запустити bankSetup() один раз.
 * Ключ — той самий EBAY_FEED_KEY у Властивостях скрипта (sheets_key сервера).
 * Лист створюється сам. Колонки A–N пише скрипт; «Статус» і «Касса» заповнює агент (або ви вручну).
 * Рядки лише додаються вниз (без сортування, без видалення); вже наявні ID не дублюються.
 */
const BANK = {
  FEED_URL: 'https://autobeam.com.ua/admin/bank_feed.php',
  SHEET: 'Банк: выгрузка',
  HEAD: ['ID', 'Дата', 'Время', 'Счёт', 'Сумма', 'Валюта', 'Сумма операции', 'Валюта операции',
         'Описание', 'MCC', 'Контрагент', 'Комментарий', 'Остаток', 'В обработке', 'Статус', 'Касса'],
};

function bankSetup() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'bankSync').forEach(t => ScriptApp.deleteTrigger(t));
  // сервер вивантажує після 22:00; забираємо о ~22:45 за часом таблиці (Київ)
  ScriptApp.newTrigger('bankSync').timeBased().everyDays(1).atHour(22).nearMinute(45).create();
  // підсумок агента (він працює ~23:10) → Telegram-бот «Каса» близько 23:45
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'bankNotify').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('bankNotify').timeBased().everyDays(1).atHour(23).nearMinute(45).create();
  bankSheet_();
  bankSync();
}

function bankSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(BANK.SHEET);
  if (!sh) {
    sh = ss.insertSheet(BANK.SHEET);
    sh.getRange(1, 1, 1, BANK.HEAD.length).setValues([BANK.HEAD]).setFontWeight('bold').setBackground('#f9cb9c');
    sh.setFrozenRows(1);
    sh.getRange('A:A').setFontColor('#999999');
    sh.getRange('B:B').setNumberFormat('dd.mm.yyyy');
    sh.getRange('C:C').setNumberFormat('@');
    sh.getRange('E:E').setNumberFormat('#,##0.00');
    sh.getRange('G:G').setNumberFormat('#,##0.00');
    sh.getRange('M:M').setNumberFormat('#,##0.00');
    sh.setColumnWidth(1, 60); sh.setColumnWidth(9, 320); sh.setColumnWidth(11, 200); sh.setColumnWidth(15, 160); sh.setColumnWidth(16, 280);
  }
  return sh;
}

/** Підсумок нових рядків з «Статусом» (агент уже розібрав) → Telegram-бот «Каса». Кожен рядок надсилається один раз. */
function bankNotify() {
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty('EBAY_FEED_KEY');
  const sh = SpreadsheetApp.getActive().getSheetByName(BANK.SHEET);
  if (!key || !sh || sh.getLastRow() < 2) return;
  const sent = new Set(JSON.parse(props.getProperty('BANK_NOTIFIED') || '[]'));
  const vals = sh.getRange(2, 1, sh.getLastRow() - 1, BANK.HEAD.length).getDisplayValues();
  const fresh = vals.filter(r => r[14] && !sent.has(r[0]));
  const unhandled = vals.filter(r => !r[14]).length;
  if (!fresh.length && !unhandled) return;
  const cnt = s => fresh.filter(r => r[14].toLowerCase().indexOf(s) === 0).length;
  const q = fresh.filter(r => r[14].toLowerCase().indexOf('вопрос') === 0);
  let text = '🧾 Каса за день: внесено ' + cnt('в кассе') + ', уже было ' + cnt('уже') + ', пропущено ' + cnt('пропуск') + '.';
  if (q.length) text += '\n\n❓ Питання (' + q.length + '):\n' + q.slice(0, 25).map(r =>
    '• ' + r[1] + ' · ' + r[3] + ' · ' + r[4] + ' ' + r[5] + (r[10] ? ' · ' + r[10] : (r[8] ? ' · ' + r[8].slice(0, 40) : '')) + '\n  ' + r[15]).join('\n');
  if (unhandled) text += '\n\n⚠️ Не розібрано агентом: ' + unhandled + ' (лист «Банк: выгрузка»).';
  const resp = UrlFetchApp.fetch(BANK.FEED_URL + '?notify=1', { method: 'post', contentType: 'application/json',
    headers: { 'X-AB-Key': key }, payload: JSON.stringify({ text: text }), muteHttpExceptions: true });
  if (resp.getResponseCode() === 200) {
    fresh.forEach(r => sent.add(r[0]));
    props.setProperty('BANK_NOTIFIED', JSON.stringify(Array.from(sent).slice(-150)));
  }
}

/** Забрати операції за N днів (за замовчуванням 7, з перекриттям — дублі відсіюються за ID). */
function bankSync(days) {
  days = Number(days) || 7;
  const key = PropertiesService.getScriptProperties().getProperty('EBAY_FEED_KEY');
  if (!key) throw new Error('Немає EBAY_FEED_KEY у Властивостях скрипта');
  const resp = UrlFetchApp.fetch(BANK.FEED_URL + '?days=' + days, { headers: { 'X-AB-Key': key }, muteHttpExceptions: true });
  if (resp.getResponseCode() !== 200) throw new Error('bank_feed: HTTP ' + resp.getResponseCode() + ' ' + resp.getContentText().slice(0, 200));
  const data = JSON.parse(resp.getContentText());
  const sh = bankSheet_();
  const last = sh.getLastRow();
  const have = new Set(last > 1 ? sh.getRange(2, 1, last - 1, 1).getValues().map(r => String(r[0])) : []);
  const rows = [];
  (data.rows || []).forEach(r => {
    if (have.has(r.id)) return;
    const p = String(r.date).split('.');
    rows.push([r.id, new Date(Number(p[2]), Number(p[1]) - 1, Number(p[0])), r.time || '', r.account, Number(r.amount), r.currency,
      Number(r.op_amount), r.op_currency, r.description || '', r.mcc || '', r.counter || '', r.comment || '',
      r.balance === null || r.balance === undefined ? '' : Number(r.balance), r.hold ? 'да' : '', '', '']);
  });
  if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, BANK.HEAD.length).setValues(rows);
  const st = data.status || {};
  PropertiesService.getScriptProperties().setProperty('BANK_LAST', new Date().toISOString() + ' +' + rows.length +
    (st.errors && st.errors.length ? ' | сервер: ' + st.errors.join('; ') : ''));
  return rows.length;
}
