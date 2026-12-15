/**
 * AutoBeam — Bank.gs: операції monobank / NovaPay → лист «Банк: выгрузка» (для щоденного агента Claude, який розносить їх у «Кассу»).
 * Дані бере з https://autobeam.com.ua/admin/bank_feed.php (сервер збирає їх о 9, 13, 17, 21 год: tools/bank_fetch.php).
 *
 * Встановлення: вставити файл у Apps Script таблиці Headlights → запустити bankSetup() один раз.
 * Ключ — той самий EBAY_FEED_KEY у Властивостях скрипта (sheets_key сервера).
 * Лист створюється сам. Колонки A–N пише скрипт; «Статус» і «Касса» заповнює агент; «Ответ» — ваша відповідь з бота
 * (KassaBot.gs), «TG» — id повідомлення з питанням. Підсумки й питання надсилає KassaBot.gs (особистий бот каси).
 * Рядки лише додаються вниз (без сортування, без видалення); вже наявні ID не дублюються.
 */
const BANK = {
  FEED_URL: 'https://autobeam.com.ua/admin/bank_feed.php',
  SHEET: 'Банк: выгрузка',
  HEAD: ['ID', 'Дата', 'Время', 'Счёт', 'Сумма', 'Валюта', 'Сумма операции', 'Валюта операции',
         'Описание', 'MCC', 'Контрагент', 'Комментарий', 'Остаток', 'В обработке', 'Статус', 'Касса', 'Ответ', 'TG'],
};

function bankSetup() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'bankSync').forEach(t => ScriptApp.deleteTrigger(t));
  // сервер вивантажує о 9, 13, 17, 21 год; забираємо щогодини (дублі відсіюються за ID)
  ScriptApp.newTrigger('bankSync').timeBased().everyHours(1).create();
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
      r.balance === null || r.balance === undefined ? '' : Number(r.balance), r.hold ? 'да' : '', '', '', '', '']);
  });
  if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, BANK.HEAD.length).setValues(rows);
  const st = data.status || {};
  // поточні залишки з API (NovaPay ФОП — у операціях їх немає): колонки T:V
  const bal = st.balances || {};
  const bl = Object.keys(bal).map(k => [k, Number(bal[k].amount), bal[k].at]);
  sh.getRange(1, 20, 1, 3).setValues([['Остаток (API)', 'Сумма', 'На момент']]).setFontWeight('bold').setBackground('#f9cb9c');
  sh.getRange(2, 20, 5, 3).clearContent();
  if (bl.length) { sh.getRange(2, 20, bl.length, 3).setValues(bl); sh.getRange(2, 21, bl.length, 1).setNumberFormat('#,##0.00'); }
  PropertiesService.getScriptProperties().setProperty('BANK_LAST', new Date().toISOString() + ' +' + rows.length +
    (st.errors && st.errors.length ? ' | сервер: ' + st.errors.join('; ') : ''));
  return rows.length;
}
