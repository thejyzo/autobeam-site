/**
 * AutoBeam — Search Console → Google Sheet (безкоштовно, без Windsor).
 * Окрема таблиця «AutoBeam SEO» з цим скриптом. Кожного ранку (≈07:00 Київ) підтягує з Google Search Console
 * дані за останні 28 днів і пише 4 аркуші:
 *   «Запити»      — пошукові запити: кліки, покази, CTR, середня позиція
 *   «Сторінки»    — сторінки сайту: те саме
 *   «Запит+сторінка» — який запит на яку сторінку веде (до 1000 рядків)
 *   «По днях»     — кліки і покази по днях
 * Дані Google з'являються із затримкою 2–3 дні — це нормально.
 * Запуск: меню «SEO» → «Налаштувати (раз)» → дозволити доступ. Далі все само.
 */
const SC_SITE = 'sc-domain:autobeam.com.ua';   // ресурс типу «Домен»
const SC_DAYS = 28;

function onOpen() {
  SpreadsheetApp.getUi().createMenu('SEO')
    .addItem('🔄 Оновити зараз', 'scUpdate')
    .addItem('⚙️ Налаштувати (раз)', 'scSetup')
    .addToUi();
}

function scSetup() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'scUpdate').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('scUpdate').timeBased().everyDays(1).atHour(7).inTimezone('Europe/Kiev').create();
  scUpdate();
}

function scQuery_(dimensions, rowLimit) {
  const end = new Date(Date.now() - 2 * 86400000), start = new Date(end.getTime() - (SC_DAYS - 1) * 86400000);
  const fmt = d => Utilities.formatDate(d, 'Europe/Kiev', 'yyyy-MM-dd');
  const url = 'https://searchconsole.googleapis.com/webmasters/v3/sites/' + encodeURIComponent(SC_SITE) + '/searchAnalytics/query';
  const resp = UrlFetchApp.fetch(url, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    payload: JSON.stringify({ startDate: fmt(start), endDate: fmt(end), dimensions: dimensions, rowLimit: rowLimit || 1000 })
  });
  if (resp.getResponseCode() !== 200) throw new Error('Search Console ' + resp.getResponseCode() + ': ' + resp.getContentText().slice(0, 300));
  return { rows: JSON.parse(resp.getContentText()).rows || [], period: fmt(start) + ' — ' + fmt(end) };
}

function scWrite_(name, header, rows, period) {
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(name) || ss.insertSheet(name);
  sh.clear();
  sh.getRange(1, 1).setValue(name + ' · ' + period + ' · оновлено ' + Utilities.formatDate(new Date(), 'Europe/Kiev', 'dd.MM.yyyy HH:mm'));
  sh.getRange(2, 1, 1, header.length).setValues([header]).setFontWeight('bold').setBackground('#ffd966');
  if (rows.length) sh.getRange(3, 1, rows.length, header.length).setValues(rows);
  sh.setFrozenRows(2);
}

function scUpdate() {
  const num = r => [r.clicks, r.impressions, Math.round(r.ctr * 1000) / 10, Math.round(r.position * 10) / 10];
  let q = scQuery_(['query'], 1000);
  scWrite_('Запити', ['Запит', 'Кліки', 'Покази', 'CTR, %', 'Позиція'],
    q.rows.map(r => [r.keys[0]].concat(num(r))), q.period);
  q = scQuery_(['page'], 1000);
  scWrite_('Сторінки', ['Сторінка', 'Кліки', 'Покази', 'CTR, %', 'Позиція'],
    q.rows.map(r => [r.keys[0].replace('https://autobeam.com.ua', '')].concat(num(r))), q.period);
  q = scQuery_(['query', 'page'], 1000);
  scWrite_('Запит+сторінка', ['Запит', 'Сторінка', 'Кліки', 'Покази', 'CTR, %', 'Позиція'],
    q.rows.map(r => [r.keys[0], r.keys[1].replace('https://autobeam.com.ua', '')].concat(num(r))), q.period);
  q = scQuery_(['date'], 1000);
  scWrite_('По днях', ['Дата', 'Кліки', 'Покази', 'CTR, %', 'Позиція'],
    q.rows.map(r => [r.keys[0]].concat(num(r))), q.period);
}
