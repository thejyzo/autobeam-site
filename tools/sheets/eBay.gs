// =====================================================
// eBay → «Входящие операции» → «Общая таблица»
//
// Окремий файл: Код.gs і "Продана".gs не змінюються.
// Встановлення (один раз):
//   1) Налаштування проєкту (шестерня) → Властивості скрипта → додати
//      EBAY_FEED_KEY = ключ із консолі хостингу (php ~/autobeam_repo/tools/setup_api.php sheets)
//   2) Тут вибрати функцію ebaySetup → «Выполнить» → дозволити доступ.
//
// Як працює:
//   • кожні 6 годин (і з меню «eBay → Оновити зараз») нові покупки eBay
//     додаються вгору аркуша «Входящие операции», одна покупка = одна фара (qty 2 → 2 рядки);
//   • сума = скільки eBay фактично списав (ціна + доставка + податок), поділена на штуки;
//   • позиція DATA підбирається автоматично, якщо збіг однозначний; інакше — порожньо,
//     а в колонці «Варіанти DATA» підказки; вибираєте самі зі списку;
//   • ставите ✔ → рядок переноситься в перший вільний рядок «Общей таблицы»:
//     D посилання, E кабінет (з кольором), F позиція, G дата, H сума; трек США — приміткою на D;
//   • покупки, які вже є в «Общей таблице» (той самий лот, ±3 дні), позначаються «Вже в обліку»
//     і не переносяться повторно. Скасовані на eBay — «Скасовано», без галочки.
// =====================================================

const EB = {
  FEED_URL: 'https://autobeam.com.ua/admin/ebay_feed.php',
  IN: 'Входящие операции',
  MAIN: 'Общая таблица',
  DATA: 'DATA',
  // колонки «Входящих»
  C_OK: 1, C_STATE: 2, C_KAB: 3, C_DATE: 4, C_TITLE: 5, C_NAME: 6, C_SUM: 7, C_LINK: 8, C_TRACK: 9, C_STATUS: 10, C_HINT: 11, C_ID: 12, C_ROW: 13, C_PHOTO: 14, C_NP: 15,
  // «Общая таблица»: колонки «Трек США» і «Фото» шукаються за заголовком у рядку 1 (можна переносити куди завгодно).
  // Якщо їх немає — додаються в самий кінець аркуша (зараз AE, AF): жодна наявна колонка не зсувається.
  // Колонки можна потім перетягнути будь-куди ПРАВІШЕ від X — скрипт знайде їх за заголовком.
  M_TRACK_H: 'Трек США', M_PHOTO_H: 'Фото',
  NCOL: 15,
  HEAD: ['✔', 'Стан', 'Кабінет', 'Дата', 'Лот eBay', 'Позиція DATA', 'Сума, $', 'Посилання', 'Трек США', 'Статус eBay', 'Варіанти DATA', 'ID', 'Рядок', 'Фото (Google Диск)', 'Для NP: лот + такса, $'],
  // кольори кабінетів як в «Общей таблице»
  KAB: {
    'КАБ1': { bg: '#00ff00', fg: '#434343' },
    'КАБ2': { bg: '#ff0000', fg: '#434343' },
    'КАБ3': { bg: '#ff00ff', fg: '#000000' },
    'КАБ4': { bg: '#ffff00', fg: '#434343' },
  },
  S_NEW: 'Новий',
  S_DONE: 'Перенесено ✓',
  S_HAVE: 'Вже в обліку',
  S_CANCEL: 'Скасовано eBay',
};


// =====================================================
// ВСТАНОВЛЕННЯ
// =====================================================

function ebaySetup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  // тригери (без дублів)
  ScriptApp.getProjectTriggers()
    .filter(t => ['ebayOnEdit', 'ebaySync', 'ebayOnOpen'].indexOf(t.getHandlerFunction()) >= 0)
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('ebayOnEdit').forSpreadsheet(ss).onEdit().create();
  ScriptApp.newTrigger('ebayOnOpen').forSpreadsheet(ss).onOpen().create();
  ScriptApp.newTrigger('ebaySync').timeBased().everyHours(6).create();

  ebayPrepareSheet_();

  if (!PropertiesService.getScriptProperties().getProperty('EBAY_FEED_KEY')) {
    throw new Error('Тригери встановлено. Додайте EBAY_FEED_KEY у Властивості скрипта і запустіть ebaySync.');
  }
  ebaySync();
}

function ebayOnOpen() {
  SpreadsheetApp.getUi()
    .createMenu('eBay')
    .addItem('🔄 Оновити покупки зараз', 'ebaySync')
    .addItem('📥 Завантажити за 90 днів', 'ebaySync90')
    .addItem('✂️ Розділити вибраний рядок на пару (ліва + права)', 'ebaySplitPair')
    .addItem('📷 Завантажити фото лотів', 'ebayPhotos')
    .addItem('✔ Перенести всі відмічені', 'ebayTransferTicked')
    .addToUi();
}

function ebayPrepareSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(EB.IN) || ss.insertSheet(EB.IN);
  const head = sh.getRange(1, 1, 1, EB.NCOL);
  if (head.getValues()[0].join('|') !== EB.HEAD.join('|')) {
    head.setValues([EB.HEAD]).setFontWeight('bold').setBackground('#ff9900').setFontColor('#000000')
      .setVerticalAlignment('middle').setWrap(true);
    sh.setFrozenRows(1);
    const widths = [34, 150, 60, 82, 330, 260, 70, 70, 190, 160, 330, 60, 50, 120, 95];
    widths.forEach((w, i) => sh.setColumnWidth(i + 1, w));
    sh.hideColumns(EB.C_ID, 2);
  }
}


// =====================================================
// ЗАВАНТАЖЕННЯ ПОКУПОК
// =====================================================

function ebaySync90() { ebaySync_(90); }
function ebaySyncPending() {
  const props = PropertiesService.getScriptProperties();
  const d = Number(props.getProperty('EB_PENDING_DAYS')) || 30;
  props.deleteProperty('EB_PENDING_DAYS');
  ebaySync_(d);
}
function ebaySync() { ebaySync_(30); }

function ebaySync_(days) {
  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(30000)) {
    // зайнято (напр. качаються фото) — не губимо запит: повторимо самі за 2 хв
    const props = PropertiesService.getScriptProperties();
    props.setProperty('EB_PENDING_DAYS', String(Math.max(days, Number(props.getProperty('EB_PENDING_DAYS')) || 0)));
    ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'ebaySyncPending').forEach(t => ScriptApp.deleteTrigger(t));
    ScriptApp.newTrigger('ebaySyncPending').timeBased().after(2 * 60 * 1000).create();
    try { SpreadsheetApp.getActive().toast('Зараз завантажуються фото. Покупки за ' + days + ' дн. підтягнуться автоматично за кілька хвилин.', 'eBay', 8); } catch (e) {}
    return;
  }
  try {
    const key = PropertiesService.getScriptProperties().getProperty('EBAY_FEED_KEY');
    if (!key) throw new Error('Немає EBAY_FEED_KEY у Властивостях скрипта');

    const resp = UrlFetchApp.fetch(EB.FEED_URL + '?days=' + days, {
      headers: { 'X-AB-Key': key }, muteHttpExceptions: true,
    });
    if (resp.getResponseCode() !== 200) throw new Error('Сервер: ' + resp.getResponseCode() + ' ' + resp.getContentText().slice(0, 200));
    const feed = JSON.parse(resp.getContentText()).rows || [];

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    ebayPrepareSheet_();
    const sh = ss.getSheetByName(EB.IN);
    const main = ss.getSheetByName(EB.MAIN);

    // що вже є у «Входящих»
    const last = sh.getLastRow();
    const cur = last > 1 ? sh.getRange(2, 1, last - 1, EB.NCOL).getValues() : [];
    const byId = {};
    const claimed = {};
    cur.forEach((r, i) => {
      if (r[EB.C_ID - 1]) byId[r[EB.C_ID - 1]] = i + 2;
      ebayRows_(r[EB.C_ROW - 1]).forEach(x => claimed[x] = true);
    });

    const hist = ebayMainIndex_(main);
    const data = ebayDataNames_(ss);

    // оновлення існуючих: трек і статус
    feed.forEach(f => [f.id, f.id + 'L', f.id + 'R'].forEach(id => {
      const row = byId[id];
      if (!row) return;
      const r = cur[row - 2];
      if (String(r[EB.C_TRACK - 1]) !== f.tracking) {
        sh.getRange(row, EB.C_TRACK).setValue(f.tracking);
        const st0 = String(r[EB.C_STATE - 1]);
        if (f.tracking && r[EB.C_ROW - 1] && (st0.indexOf(EB.S_DONE) === 0 || st0.indexOf(EB.S_HAVE) === 0)) {
          try { ebaySetExtra_(main, r[EB.C_ROW - 1], r[EB.C_LINK - 1], f.tracking, r[EB.C_PHOTO - 1]); } catch (err) {}
        }
      }
      if (String(r[EB.C_STATUS - 1]) !== f.status) sh.getRange(row, EB.C_STATUS).setValue(f.status);
      const np = ebayNpOf_(f, id);
      if (np.v !== '' && Number(r[EB.C_NP - 1]) !== np.v) sh.getRange(row, EB.C_NP).setValue(np.v).setNumberFormat('0.00').setNote(np.note);
    }));

    // ще не перенесені рядки: якщо тим часом внесли вручну — «Вже в обліку»
    cur.forEach((r, i) => {
      const st = String(r[EB.C_STATE - 1]);
      if (st !== EB.S_NEW && st.indexOf('⚠') !== 0) return;
      const row = i + 2;
      const m = String(r[EB.C_LINK - 1]).match(/itm\/(\d+)/);
      const d = r[EB.C_DATE - 1];
      if (!m || !(d instanceof Date)) return;
      const iso = Utilities.formatDate(d, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
      const have = ebayFindInMain_(hist, claimed, { item_id: m[1], date: iso, kab: String(r[EB.C_KAB - 1]).trim(), amount: r[EB.C_SUM - 1] });
      if (!have) return;
      have.rows.forEach(x => claimed[x] = true);
      sh.getRange(row, EB.C_OK).clearDataValidations().setValue('');
      sh.getRange(row, EB.C_STATE).setValue(EB.S_HAVE + ' (' + have.label + ')');
      sh.getRange(row, EB.C_ROW).setValue(have.rows.join(' + '));
      ebayPaintState_(sh, row, EB.S_HAVE);
    });

    // нові: від старих до нових, щоб «Вже в обліку» розбиралися по порядку
    // лот «пара» (Pair / Left and Right / Both) = 2 рядки: ліва і права, сума навпіл — як ви ведете облік
    const fresh = [];
    // НЕ ділимо автоматично: «Left & Right» у назві часто означає лот з вибором сторони (1 фара).
    // Справжню пару ділите самі: меню eBay → ✂️ Розділити (підказка в «Варіанти DATA»).
    feed.filter(f => !byId[f.id] && !byId[f.id + 'L']).forEach(f => fresh.push(f));
    fresh.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
    const out = [];
    fresh.forEach(f => {
      const link = 'https://www.ebay.com/itm/' + f.item_id;
      let state = EB.S_NEW, mrow = '', name = '', hint = '';
      const have = ebayFindInMain_(hist, claimed, f);
      if (have) {
        state = EB.S_HAVE + ' (' + have.label + ')';
        mrow = have.rows.join(' + ');
        have.rows.forEach(x => claimed[x] = true);
        name = have.name;
      } else if (f.cancelled) {
        state = EB.S_CANCEL;
      } else {
        const m = ebayMatch_(f.item, f.item_id, data, hist, f.side);
        name = m.name;
        hint = m.hint;
        if (ebaySideOf_(f.item) === 'LR' && /\b(pair|set|both sides|set of 2)\b/i.test(f.item)) {
          hint = '✂️ Схоже на пару — якщо так, меню eBay → Розділити' + (hint ? ' | ' + hint : '');
        }
      }
      const tag = (f.unit !== '1/1' ? f.unit : '') + (f.side ? (f.unit !== '1/1' ? ', ' : '') + (f.side === 'LH' ? 'пара: ліва' : 'пара: права') : '');
      out.push({ f: f, v: ['', state, f.kab, ebaySerial_(f.date), f.item + (tag ? '  [' + tag + ']' : ''), name, f.amount, link, f.tracking, f.status, hint, f.id, mrow, '', ebayNpOf_(f, f.id).v] });
    });
    if (!out.length) { ebayPhotosSafe_(); return; }

    out.reverse(); // нові — зверху
    sh.insertRowsBefore(2, out.length);
    const rng = sh.getRange(2, 1, out.length, EB.NCOL);
    rng.clearDataValidations().clearNote();
    rng.setValues(out.map(o => o.v)).setBackground(null).setFontColor('#000000').setFontLine('none')
      .setFontWeight('normal').setWrap(false);
    sh.getRange(2, EB.C_DATE, out.length, 1).setNumberFormat('dd.mm.yyyy');
    sh.getRange(2, EB.C_SUM, out.length, 1).setNumberFormat('0.00');
    sh.getRange(2, EB.C_NP, out.length, 1).setNumberFormat('0.00');
    sh.getRange(2, EB.C_NP, out.length, 1).setNotes(out.map(o => [ebayNpOf_(o.f, o.f.id).note]));
    sh.getRange(2, EB.C_NAME, out.length, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInRange(ss.getSheetByName(EB.DATA).getRange('A1:A'), true).setAllowInvalid(false).build());
    sh.getRange(2, EB.C_KAB, out.length, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(Object.keys(EB.KAB), true).setAllowInvalid(false).build());

    out.forEach((o, i) => {
      const row = i + 2;
      ebayPaintKab_(sh.getRange(row, EB.C_KAB), o.f.kab);
      o.done = true;
      const st = o.v[1];
      const ok = sh.getRange(row, EB.C_OK);
      if (st === EB.S_NEW) {
        ok.insertCheckboxes();
      } else {
        ok.clearDataValidations();
        ebayPaintState_(sh, row, st);
      }
    });
    // усі рядки — від нових до старих (дані «за 90 днів» вставляються зверху, тому впорядковуємо)
    const lr = sh.getLastRow();
    if (lr > 2) sh.getRange(2, 1, lr - 1, EB.NCOL).sort([{ column: EB.C_DATE, ascending: false }]);
    SpreadsheetApp.flush();
    ebayPhotosSafe_();
  } finally {
    lock.releaseLock();
  }
}


// =====================================================
// ПЕРЕНЕСЕННЯ ПІСЛЯ ✔
// =====================================================

function ebayOnEdit(e) {
  if (!e || !e.range) return;
  const sh = e.range.getSheet();
  if (sh.getName() !== EB.IN) return;
  const c1 = e.range.getColumn(), c2 = e.range.getLastColumn();
  if (c1 > EB.C_OK || c2 < EB.C_OK) return;

  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(30000)) {
    SpreadsheetApp.getActive().toast('Зайнято, поставте ✔ ще раз через кілька секунд', 'eBay', 5);
    return;
  }
  try {
    let moved = false;
    for (let row = Math.max(2, e.range.getRow()); row <= e.range.getLastRow(); row++) {
      const v = sh.getRange(row, 1, 1, EB.NCOL).getValues()[0];
      const ticked = v[EB.C_OK - 1] === true;
      const state = String(v[EB.C_STATE - 1]);
      if (state.indexOf(EB.S_DONE) === 0) {
        if (!ticked) {
          sh.getRange(row, EB.C_OK).setValue(true);
          SpreadsheetApp.getActive().toast('Рядок уже перенесено в «Общую таблицу» (рядок ' + v[EB.C_ROW - 1] + '). Якщо помилка — виправте там вручну.', 'eBay', 8);
        }
        continue;
      }
      if (!ticked) continue;
      if (state !== EB.S_NEW && state.indexOf('⚠') !== 0) { sh.getRange(row, EB.C_OK).setValue(false); continue; }
      ebayTransfer_(sh, row, v);
      moved = true;
    }
    // ✔, поставлені швидко поспіль, могли не перенестись (скрипт був зайнятий) — дочищаємо всі відмічені «Новий»
    if (ebayTransferPending_(sh)) moved = true;
    if (moved) { try { ebayBackfillMain_(); } catch (err) { console.warn('дофарбування: ' + err); } }
  } finally {
    lock.releaseLock();
  }
}

// Меню: перенести всі рядки з ✔, які ще не перенесені.
function ebayTransferTicked() {
  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(30000)) { SpreadsheetApp.getActive().toast('Зайнято, спробуйте ще раз за хвилину', 'eBay', 5); return; }
  try {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(EB.IN);
    const n = ebayTransferPending_(sh);
    if (n) { try { ebayBackfillMain_(); } catch (err) { console.warn('дофарбування: ' + err); } }
    SpreadsheetApp.getActive().toast(n ? 'Перенесено рядків: ' + n : 'Немає відмічених неперенесених рядків', 'eBay', 6);
  } finally {
    lock.releaseLock();
  }
}

function ebayTransferPending_(sh) {
  const last = sh.getLastRow();
  if (last < 2) return 0;
  const all = sh.getRange(2, 1, last - 1, EB.NCOL).getValues();
  let n = 0;
  for (let i = all.length - 1; i >= 0; i--) {   // знизу вгору = від старіших до новіших
    const v = all[i];
    if (v[EB.C_OK - 1] !== true || String(v[EB.C_STATE - 1]) !== EB.S_NEW || v[EB.C_ROW - 1]) continue;
    ebayTransfer_(sh, i + 2, sh.getRange(i + 2, 1, 1, EB.NCOL).getValues()[0]);
    n++;
  }
  return n;
}

function ebayTransfer_(sh, row, v) {
  const name = String(v[EB.C_NAME - 1]).trim();
  const kab = String(v[EB.C_KAB - 1]).trim();
  const warn = msg => {
    sh.getRange(row, EB.C_OK).setValue(false);
    sh.getRange(row, EB.C_STATE).setValue('⚠ ' + msg);
  };
  if (!name) return warn('Оберіть позицію DATA');
  if (!EB.KAB[kab]) return warn('Оберіть кабінет');
  if (v[EB.C_ROW - 1]) return warn('Вже має рядок ' + v[EB.C_ROW - 1]);

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const main = ss.getSheetByName(EB.MAIN);

  // повторна перевірка саме зараз: раптом цю покупку вже внесли вручну після завантаження
  const have = ebayAlreadyInMain_(sh, main, row, v);
  if (have) {
    sh.getRange(row, EB.C_OK).clearDataValidations().setValue('');
    sh.getRange(row, EB.C_STATE).setValue(EB.S_HAVE + ' (' + have.label + ')');
    sh.getRange(row, EB.C_ROW).setValue(have.rows.join(' + '));
    ebayPaintState_(sh, row, EB.S_HAVE);
    ss.toast('Ця покупка вже є в «Общей таблице» (' + have.label + '). Не переношу.', 'eBay', 8);
    return;
  }

  const target = ebayTargetRow_(main);
  const link = String(v[EB.C_LINK - 1]);
  const dateCell = v[EB.C_DATE - 1];
  const date = dateCell instanceof Date ? ebaySerialFromDate_(dateCell) : dateCell;

  main.getRange(target, 4, 1, 5).setValues([[link, kab, name, date, Number(v[EB.C_SUM - 1])]]);
  // одразу фіксуємо перенесення у «Входящих», щоб збій оформлення нижче не призвів до повтору
  sh.getRange(row, EB.C_STATE).setValue(EB.S_DONE + ' рядок ' + target);
  sh.getRange(row, EB.C_ROW).setValue(target);
  // G — стовпець таблиці з типом «Дата»: формат не чіпаємо (число дати й так показується як дд.мм.рррр)
  try { ebayPaintKab_(main.getRange(target, 5), kab); SpreadsheetApp.flush(); } catch (err) { console.warn('КАБ колір: ' + err); }
  try { ebaySetExtra_(main, target, link, v[EB.C_TRACK - 1], v[EB.C_PHOTO - 1]); } catch (err) { console.warn('трек/фото: ' + err); }

  ebayPaintState_(sh, row, EB.S_DONE);
  SpreadsheetApp.flush();
  ss.toast(name + ' → рядок ' + target, 'eBay: перенесено', 5);
}

// Перший вільний рядок після останнього заповненого (D–H), перед рядком TOTAL.
// Якщо заготовлених рядків немає — вставляє новий перед TOTAL з тими ж формулами (C, J, N, U, V).
function ebayTargetRow_(main) {
  const last = main.getLastRow();
  const vals = main.getRange(1, 1, last, 24).getValues();
  let total = last + 1;
  for (let i = last - 1; i >= 1; i--) {
    if (String(vals[i][23]).indexOf('TOTAL') >= 0) { total = i + 1; break; }
  }
  let filled = 1;
  for (let i = total - 2; i >= 1; i--) {
    const r = vals[i];
    if ([3, 4, 5, 6, 7].some(c => r[c] !== '' && r[c] !== null)) { filled = i + 1; break; }
  }
  let target = filled + 1;
  if (target >= total) {
    main.insertRowsBefore(total, 1);
    target = total;
    // формат і формули — з рядка вище (посилання самі зсуваються на новий рядок), значення не копіюємо
    const src = main.getRange(target - 1, 1, 1, 24), dst = main.getRange(target, 1, 1, 24);
    src.copyTo(dst, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    src.getFormulasR1C1()[0].forEach((x, i) => { if (x) main.getRange(target, i + 1).setFormulaR1C1(x); });
  }
  return target;
}

// «Общая таблица»: Y «Трек США» (клікабельне посилання на службу доставки) і Z «Фото» (папка на Google Диску).
// rows — номер рядка або «804,805» (пара двома рядками). Пише лише якщо в D саме цей лот.
function ebaySetExtra_(main, rows, link, tracking, photo) {
  const col = ebayMainHeaders_(main);
  const item = (String(link).match(/itm\/(\d+)/) || [])[1];
  ebayRows_(rows).filter(x => x > 1).forEach(row => {
    if (!item || String(main.getRange(row, 4).getValue()).indexOf('/itm/' + item) < 0) return; // рядок зсунули/змінили — не чіпаємо
    const t = ebayTrackLink_(tracking);
    if (t) main.getRange(row, col.t).setRichTextValue(
      SpreadsheetApp.newRichTextValue().setText(t.label).setLinkUrl(t.url).build());
    if (photo && /^https:/.test(String(photo))) main.getRange(row, col.p).setRichTextValue(
      SpreadsheetApp.newRichTextValue().setText('📷 Фото').setLinkUrl(String(photo)).build());
  });
}

let EB_COLS_ = null;
// «804 + 805» → [804, 805]. Старий запис «804,805» таблиця могла перетворити на дріб 804,805 — теж розбираємо.
function ebayRows_(v) {
  if (typeof v === 'number') {
    if (Number.isInteger(v)) return [v];
    const a = Math.floor(v), b = Math.round((v - a) * 1000);
    return b > a ? [a, b] : [a];
  }
  return (String(v).match(/\d+/g) || []).map(Number);
}

function ebayMainHeaders_(main) {
  if (EB_COLS_) return EB_COLS_;
  const head = main.getRange(1, 1, 1, main.getLastColumn()).getValues()[0].map(x => String(x).trim());
  let t = head.indexOf(EB.M_TRACK_H) + 1, p = head.indexOf(EB.M_PHOTO_H) + 1;
  if (!t || !p) {
    // нові колонки — в самому кінці аркуша (після всіх ваших нотаток), нічого не зсувається
    const end = main.getMaxColumns();
    const need = (t ? 0 : 1) + (p ? 0 : 1);
    main.insertColumnsAfter(end, need);
    let c = end + 1;
    if (!t) { t = c++; main.getRange(1, t).setValue(EB.M_TRACK_H); main.setColumnWidth(t, 190); }
    if (!p) { p = c++; main.getRange(1, p).setValue(EB.M_PHOTO_H); main.setColumnWidth(p, 80); }
    [t, p].forEach(x => main.getRange(1, x).setFontWeight('bold').setBackground('#ff9900').setFontColor('#000000')
      .setHorizontalAlignment('center').setVerticalAlignment('middle').setWrap(true));
  }
  EB_COLS_ = { t: t, p: p };
  return EB_COLS_;
}

// «FedEx 385097502246, UPS 1Z…» → посилання на сайт перевізника (перший трек; «+1» якщо їх кілька)
function ebayTrackLink_(tracking) {
  const list = String(tracking || '').split(',').map(x => x.trim()).filter(x => x);
  if (!list.length) return null;
  const m = list[0].match(/^(.*?)\s*([A-Za-z0-9]{8,})$/);
  if (!m) return null;
  const carrier = m[1].toLowerCase(), num = m[2];
  let url = 'https://parcelsapp.com/en/tracking/' + num;
  if (/usps/.test(carrier) || /^9\d{21}$/.test(num)) url = 'https://tools.usps.com/go/TrackConfirmAction?tLabels=' + num;
  else if (/fedex/.test(carrier)) url = 'https://www.fedex.com/fedextrack/?trknbr=' + num;
  else if (/ups/.test(carrier) || /^1Z/i.test(num)) url = 'https://www.ups.com/track?tracknum=' + num;
  else if (/dhl/.test(carrier)) url = 'https://www.dhl.com/us-en/home/tracking/tracking-express.html?tracking-id=' + num;
  else if (/ontrac/.test(carrier)) url = 'https://www.ontrac.com/tracking/?number=' + num;
  return { url: url, label: list[0] + (list.length > 1 ? ' (+' + (list.length - 1) + ')' : '') };
}

// Заповнити Y/Z для рядків «Общей таблицы», прив'язаних до «Входящих» (перенесені й «Вже в обліку»), де ще порожньо
function ebayBackfillMain_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(EB.IN), main = ss.getSheetByName(EB.MAIN);
  const last = sh.getLastRow();
  if (last < 2) return;
  const col = ebayMainHeaders_(main);
  const ml = main.getLastRow();
  const ty = main.getRange(1, col.t, ml, 1).getValues(), pz = main.getRange(1, col.p, ml, 1).getValues();
  const eVals = main.getRange(1, 5, ml, 1).getValues(), eBg = main.getRange(1, 5, ml, 1).getBackgrounds();
  sh.getRange(2, 1, last - 1, EB.NCOL).getValues().forEach(r => {
    const st = String(r[EB.C_STATE - 1]);
    if (!r[EB.C_ROW - 1] || !(st.indexOf(EB.S_DONE) === 0 || st.indexOf(EB.S_HAVE) === 0)) return;
    const rows = ebayRows_(r[EB.C_ROW - 1]).filter(x => x > 1 && x <= ml);
    // колір кабінету: якщо після ✔ не зафарбувався — дофарбовуємо (лише перенесені нами рядки)
    if (st.indexOf(EB.S_DONE) === 0) rows.forEach(x => {
      const kab = String(eVals[x - 1][0]).trim(), k = EB.KAB[kab];
      if (k && String(eBg[x - 1][0]).toLowerCase() !== k.bg) {
        try { ebayPaintKab_(main.getRange(x, 5), kab); } catch (err) { console.warn('КАБ дофарбування ' + x + ': ' + err); }
      }
    });
    const needT = r[EB.C_TRACK - 1] && rows.some(x => !(ty[x - 1] || [])[0]);
    const needP = /^https:/.test(String(r[EB.C_PHOTO - 1])) && rows.some(x => !(pz[x - 1] || [])[0]);
    if (needT || needP) {
      try { ebaySetExtra_(main, rows.join(' + '), r[EB.C_LINK - 1], needT ? r[EB.C_TRACK - 1] : '', needP ? r[EB.C_PHOTO - 1] : ''); } catch (err) {}
    }
  });
}


// =====================================================
// ПОШУК В «ОБЩЕЙ ТАБЛИЦЕ» І DATA
// =====================================================

function ebayMainIndex_(main) {
  const last = main.getLastRow();
  const v = main.getRange(2, 4, last - 1, 5).getValues(); // D E F G H
  const out = [];
  v.forEach((r, i) => {
    const m = String(r[0]).match(/ebay\.com\/itm\/(\d+)/);
    if (!m) return;
    const d = r[3] instanceof Date ? r[3] : null;
    out.push({ row: i + 2, item: m[1], kab: String(r[1]).trim(), name: String(r[2]).trim(), date: d, sum: Number(r[4]) || 0 });
  });
  return out;
}

// той самий лот, дата ±3 дні; спочатку той самий кабінет, потім найближча дата
function ebayFindInMain_(hist, claimed, f) {
  const fd = ebayDateFromIso_(f.date);
  let best = null, bestScore = 1e9;
  hist.forEach(h => {
    if (h.item !== String(f.item_id) || claimed[h.row] || !h.date) return;
    const diff = Math.abs((h.date - fd) / 86400000);
    if (diff > 3) return;
    const score = diff + (h.kab === f.kab ? 0 : 10);
    if (score < bestScore) { bestScore = score; best = h; }
  });
  if (!best) return null;
  best = Object.assign({}, best, { rows: [best.row] });
  // пара одним лотом, внесена двома рядками: сума eBay = сума двох рядків
  const amt = Number(f.amount) || 0;
  const tol = Math.max(1, amt * 0.01); // вручну суму часто округлюють (329,75 → 2 × 165,00)
  if (amt && Math.abs(best.sum - amt) > tol) {
    const p = hist.find(h => h.item === String(f.item_id) && h.row !== best.row && !claimed[h.row] && h.date &&
      Math.abs((h.date - fd) / 86400000) <= 3 && Math.abs(best.sum + h.sum - amt) <= tol);
    if (p) best.rows = [best.row, p.row].sort((a, b) => a - b);
  }
  best.label = best.rows.length > 1 ? 'рядки ' + best.rows.join(', ') : 'рядок ' + best.row;
  return best;
}

// Чи є ця покупка (рядок «Входящих») уже в «Общей таблице»: той самий лот, ±3 дні, рядок ще не зайнятий іншою покупкою.
function ebayAlreadyInMain_(sh, main, row, v) {
  const m = String(v[EB.C_LINK - 1]).match(/itm\/(\d+)/);
  if (!m) return null;
  const d = v[EB.C_DATE - 1];
  const iso = d instanceof Date ? Utilities.formatDate(d, SpreadsheetApp.getActive().getSpreadsheetTimeZone(), 'yyyy-MM-dd') : '';
  if (!iso) return null;
  const claimed = {};
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, EB.C_ROW, last - 1, 1).getValues().forEach((r, i) => {
    if (i + 2 !== row) ebayRows_(r[0]).forEach(x => claimed[x] = true);
  });
  return ebayFindInMain_(ebayMainIndex_(main), claimed, { item_id: m[1], date: iso, kab: String(v[EB.C_KAB - 1]).trim(), amount: v[EB.C_SUM - 1] });
}

// одна покупка → ліва + права, сума навпіл до цента
function ebayHalves_(f) {
  const c = Math.round(Number(f.amount) * 100), a = Math.floor(c / 2);
  return [
    Object.assign({}, f, { id: f.id + 'L', side: 'LH', amount: a / 100 }),
    Object.assign({}, f, { id: f.id + 'R', side: 'RH', amount: (c - a) / 100 }),
  ];
}

// Меню: розділити вибраний «Новий» рядок на пару, якщо в назві лоту не було слова Pair
function ebaySplitPair() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getActiveSheet();
  if (sh.getName() !== EB.IN) return ss.toast('Відкрийте «Входящие операции» і виберіть рядок', 'eBay', 6);
  const row = sh.getActiveRange().getRow();
  if (row < 2) return;
  const v = sh.getRange(row, 1, 1, EB.NCOL).getValues()[0];
  const st = String(v[EB.C_STATE - 1]);
  if ((st !== EB.S_NEW && st.indexOf('⚠') !== 0) || /[LR]$/.test(String(v[EB.C_ID - 1]))) {
    return ss.toast('Розділити можна лише новий, ще не розділений рядок', 'eBay', 6);
  }
  const f = { id: String(v[EB.C_ID - 1]), amount: Number(v[EB.C_SUM - 1]) };
  const npC = Math.round(Number(v[EB.C_NP - 1]) * 100) || 0, npA = Math.floor(npC / 2);
  const h = ebayHalves_(f);
  const hist = ebayMainIndex_(ss.getSheetByName(EB.MAIN));
  const data = ebayDataNames_(ss);
  const itemId = (String(v[EB.C_LINK - 1]).match(/itm\/(\d+)/) || [])[1] || '';
  const title = String(v[EB.C_TITLE - 1]).replace(/\s+\[.*\]$/, '');
  sh.insertRowsAfter(row, 1);
  sh.getRange(row, 1, 1, EB.NCOL).copyTo(sh.getRange(row + 1, 1, 1, EB.NCOL));
  h.forEach((x, i) => {
    const r = row + i;
    const m = ebayMatch_(title, itemId, data, hist, x.side);
    sh.getRange(r, EB.C_OK).setValue(false);
    sh.getRange(r, EB.C_STATE).setValue(EB.S_NEW);
    sh.getRange(r, EB.C_TITLE).setValue(title + '  [пара: ' + (x.side === 'LH' ? 'ліва' : 'права') + ']');
    sh.getRange(r, EB.C_NAME).setValue(m.name);
    sh.getRange(r, EB.C_SUM).setValue(x.amount);
    if (npC) sh.getRange(r, EB.C_NP).setValue((i === 0 ? npA : npC - npA) / 100);
    sh.getRange(r, EB.C_HINT).setValue(m.hint);
    sh.getRange(r, EB.C_ID).setValue(x.id);
  });
}

function ebayDataNames_(ss) {
  return ss.getSheetByName(EB.DATA).getRange('A1:A').getValues()
    .map(r => String(r[0]).trim()).filter(s => s);
}

// Підбір позиції DATA за назвою лоту. Повертає {name, hint}: name — лише якщо збіг однозначний.
function ebayMatch_(title, itemId, names, hist, side) {
  const t = ebayParseTitle_(title);
  if (side) t.side = side;

  // 1) цей лот уже купували — та сама позиція (з урахуванням сторони)
  const prev = {};
  hist.forEach(h => { if (h.item === String(itemId) && h.name) prev[h.name] = true; });
  let prevNames = Object.keys(prev).filter(n => names.indexOf(n) >= 0);
  if (t.side) prevNames = prevNames.filter(n => { const s = ebaySideOf_(n); return !s || s === t.side; });
  if (prevNames.length === 1) return { name: prevNames[0], hint: 'той самий лот купували раніше' };

  // 2) збіг за маркою / моделлю / роками / стороною / типом
  const parsed = names.map(ebayParseName_);
  if (!t.brand) { // «2025 Tiguan headlight» — марку беремо з моделі, якщо вона однозначна
    // «Cx90 …», «CR V …», «Grand Cherokee …» (Grand — і в Jeep, і в Toyota Grand Highlander → вирішує вся модель)
    const br = {}, full = {};
    parsed.forEach(c => {
      if (!c.brand || !c.model[0]) return;
      const keys = [c.model[0]].concat(c.alt, c.model.filter(w => EB_STANDALONE.indexOf(w) >= 0));
      // саме число («3», «6», «26») марку не визначає; «CX90», «A4», «RAV4» — визначає
      if (!keys.some(w => (w.length >= 3 || /\d/.test(w)) && !/^\d+$/.test(w) && ebayHas_(t, w))) return;
      br[c.brand] = true;
      if (c.model.every((w, i) => ebayHas_(t, w) || c.alt.indexOf(w) >= 0 || i > 0 && t.n.indexOf(c.model[i - 1] + w) >= 0)) full[c.brand] = true;
    });
    if (Object.keys(br).length === 1) t.brand = Object.keys(br)[0];
    else if (Object.keys(full).length === 1) t.brand = Object.keys(full)[0];
  }
  const scored = [];
  parsed.forEach(c => {
    const n = c.name;
    const s = ebayScore_(t, c);
    if (s !== null) scored.push({ n: n, s: s });
  });
  // у назві лота уточнена модель («Grand Cherokee», «Prius Prime», «Rogue Sport», «Mustang Mach-E», «Atlas Cross Sport») —
  // коротшу модель тієї ж марки («Cherokee», «Prius», «Rogue», «Mustang», «Atlas») не пропонуємо
  const core = c => c.model.filter((w, i) => i === 0 || ebayCoreWord_(w, c));
  const pmap = {}; parsed.forEach(c => pmap[c.name] = c);
  const longer = scored.map(x => pmap[x.n]).filter(c => core(c).length > 1);
  for (let i = scored.length - 1; i >= 0; i--) {
    const c = pmap[scored[i].n], cc = core(c);
    if (cc.length === 1 && longer.some(d => d.brand === c.brand && core(d).indexOf(cc[0]) >= 0)) scored.splice(i, 1);
  }
  scored.sort((a, b) => b.s - a.s);
  const top = scored.filter(x => x.s >= scored[0].s - 1.5).slice(0, 4);
  const hint = (prevNames.length ? prevNames : top.map(x => x.n)).join(' | ');
  if (!scored.length) return { name: '', hint: '' };
  const clear = t.side && (scored.length === 1 || scored[0].s - scored[1].s >= 1);
  return { name: clear && !prevNames.length ? scored[0].n : '', hint: hint };
}

const EB_BRANDS = ['ford', 'jeep', 'kia', 'honda', 'acura', 'toyota', 'mazda', 'nissan', 'audi', 'volkswagen', 'subaru', 'infiniti', 'lexus',
  'hyundai', 'dodge', 'land rover', 'chevrolet', 'mercedes', 'tesla', 'bmw',
  'genesis', 'lincoln', 'cadillac', 'gmc', 'buick', 'chrysler', 'volvo', 'porsche', 'mitsubishi', 'rivian', 'polestar'];
const EB_BRAND_ALIAS = { 'vw': 'volkswagen', 'chervrolet': 'chevrolet', 'chevy': 'chevrolet', 'mercedes-benz': 'mercedes', 'mercedes benz': 'mercedes', 'range rover': 'land rover' };
const EB_TECH = ['halogen', 'xenon', 'led', 'full', 'afs', 'nafs', 'drl', 'bi', 'base', 'premium', 'auto', 'silver', 'black', 'upper', 'lower',
  'xle', 'xse', 'sx', 'limited', 'titanium', 'center'];

function ebayNorm_(s) {
  return String(s).toLowerCase()
    .replace(/n-afs|non[\s-]?afs|w\/o\s*afs|without\s*afs|no\s*afs/g, ' nafs ')
    .replace(/bi-led/g, 'bi led')
    .replace(/\batlass\b/g, 'atlas')
    .replace(/(^|[\s(\-–])['’](\d{2})\b/g, '$1$2')                                          // «'20-'23» → 20-23
    .replace(/\b((?:19|20)?\d{2})\s*(?:to|thru|through|~)\s*((?:19|20)?\d{2})\b/g, '$1-$2') // «2020 to 2023», «2020~2023»
    .replace(/\bmy\s?(20\d{2})\b|\b(20\d{2})\s?my\b/g, ' $1$2 ')                       // «MY2021»
    .replace(/\b20(\d{2})\+/g, '$1+')                                                       // «2024+» = 24+
    .replace(/\b([a-z]{2})[\s-]?series\b/g, '$1 series')                                  // «RX-Series»
    .replace(/\b(rx|nx|es|is|gx|lx|ux|tx|rc|lc)(\d{3}[a-z]{0,2})\b/g, '$1 $2')             // Lexus «RX350h» → rx 350h
    .replace(/\bmazda([36])\b/g, 'mazda $1')                                                  // «Mazda3», «Mazda6»
    .replace(/\bc[\s-]?class\b/g, 'c300 c class')                                            // «C-Class» (W206) = наш C300
    .replace(/\bland\s*rover\b/g, 'land rover').replace(/\brange\s*rover/g, 'range rover').replace(/\bmercedes\s*-?\s*benz\b/g, 'mercedes')
    .replace(/([a-z])-(?=[a-z0-9])/g, '$1');
}

function ebayYears_(s) {
  const ys = {};
  const add = (a, b) => { for (let y = a; y <= b && y - a < 15; y++) ys[y] = true; };
  const full = y => (y < 100 ? 2000 + y : y);
  let m;
  const re = /\b((?:19|20)?\d{2})\s*[-–\/]\s*((?:19|20)?\d{2})\b|\b((?:19|20)\d{2})\b|\b(\d{2})\+/g;
  while ((m = re.exec(s))) {
    if (m[1]) { const a = full(+m[1]), b = full(+m[2]); if (a >= 2000 && b >= a && b <= 2035) add(a, b); }
    else if (m[3]) { const y = +m[3]; if (y >= 2000 && y <= 2035) ys[y] = true; }
    else if (m[4]) add(full(+m[4]), 2030);
  }
  // «12 13 14 15 16 17 18 VW TIGUAN», «13 14 SUBARU» — роки двома цифрами через пробіл
  const run = /(?:^|\s)((?:(?:0[5-9]|[12]\d|3[0-2])\s+)+(?:0[5-9]|[12]\d|3[0-2]))(?=\s|$)/g;
  while ((m = run.exec(s))) m[1].trim().split(/\s+/).forEach(y => ys[2000 + Number(y)] = true);
  const lead = s.match(/^\s*(0[5-9]|[12]\d|3[0-2])\s+[a-z]/); // «18 Tiguan headlight»
  if (lead) ys[2000 + Number(lead[1])] = true;
  return Object.keys(ys).map(Number);
}

function ebaySideOf_(s) {
  const n = ' ' + String(s).toLowerCase() + ' ';
  const l = /\b(lh|left|drivers?|l\/h)\b|\bl\s+head(light|lamp)|левая|ліва|лівий|левый/.test(n);
  const r = /\b(rh|right|passengers?|r\/h)\b|\br\s+head(light|lamp)|правая|права|правий|правый/.test(n);
  if ((l && r) || /\b(pair|both sides|set of 2|set|lh\s*&\s*rh)\b/.test(n)) return 'LR';
  return l ? 'LH' : r ? 'RH' : '';
}

function ebayKind_(s, isName) {
  const n = String(s).toLowerCase();
  if (/tail\s*light|taillight|tail\s*lamp|фонар/.test(n)) return 'tail';
  // ДХВ / протитуманка окремо (не фара). У назвах DATA «LED + DRL» — це фара з ДХВ, а «… DRL LH» без «+» — окреме ДХВ.
  if (isName ? (/\bdrl\b/.test(n) && !/\+\s*(led\s*)?drl/.test(n))
             : (/daytime\s*running|\bdrl\b|fog\s*(light|lamp)/.test(n) && !/head\s*(l|lamp)/.test(n))) return 'drl';
  if (/\blens\b|стекло|скло/.test(n)) return 'lens';
  if (/housing|корпус/.test(n)) return 'housing';
  if (/head\s*(l|lamp)|фар/.test(n)) return 'head';
  if (/signal|turn\s*lamp/.test(n)) return 'signal';
  return '';
}

function ebayBrand_(n) {
  for (const a in EB_BRAND_ALIAS) if (n.indexOf(a) >= 0) return EB_BRAND_ALIAS[a];
  for (const b of EB_BRANDS) if (new RegExp('\\b' + b + '\\b').test(n)) return b;
  return '';
}

function ebayParseTitle_(title) {
  const n = ebayNorm_(title);
  const tok = n.replace(/[^a-z0-9а-яіїє]+/g, ' ').trim().split(' ');
  const joined = {}; // сусідні слова разом: «Mach E» → mache, «CR V» → crv, «Cx 90» → cx90, «C 300» → c300, «BZ 4X» → bz4x
  for (let i = 0; i < tok.length; i++) { let j = tok[i]; for (let k = i + 1; k < Math.min(tok.length, i + 3); k++) { j += tok[k]; joined[j] = true; } }
  return { n: n, joined: joined, words: ' ' + n.replace(/[^a-z0-9а-яіїє+]+/g, ' ') + ' ', brand: ebayBrand_(n), years: ebayYears_(n), side: ebaySideOf_(title), kind: ebayKind_(title) };
}

// Слово моделі є в назві лота: окремим словом; частиною довшого слова (лише від 4 літер: «MustangMachE», «SantaFe»);
// або разом із сусіднім словом (02.12.2026: лот «Mustang Mach E» підбирався як звичайний Mustang, і бот його не надіслав).
function ebayHas_(t, w) {
  return t.words.indexOf(' ' + w + ' ') >= 0 || t.n.indexOf(w) >= 0 && w.length >= 4 || !!(t.joined && t.joined[w]);
}

function ebayParseName_(name) {
  const n = ebayNorm_(name);
  const brand = ebayBrand_(n);
  const yrs = ebayYears_(n);
  // модель = слова після марки до першого року / технології / сторони
  const words = n.replace(/[^a-z0-9а-яіїє+.]+/g, ' ').trim().split(' ');
  const skip = brand.split(' ').length;
  const model = [], tech = [];
  let inModel = true;
  for (let i = skip; i < words.length; i++) {
    const w = words[i];
    if (!w) continue;
    if (/^(lh|rh|\+)$/.test(w)) { inModel = false; continue; }
    if (/^\d{2}(\d{2})?$/.test(w) && inModel && model.length) { inModel = false; continue; }
    if (/^\d{2}\+$|^\d{2}-\d{2}$/.test(w)) { inModel = false; continue; }
    if (EB_TECH.indexOf(w) >= 0) { inModel = false; tech.push(w); continue; }
    if (inModel) model.push(w); else if (/[a-z]/.test(w)) tech.push(w);
  }
  // «CX-70 / CX-90», «Outback / Legacy» — достатньо будь-якої з назв
  const alt = (n.match(/([a-z0-9]+)\s*\/\s*([a-z0-9]+)/) || []).slice(1).filter(w => model.indexOf(w) >= 0);
  return { name: name, brand: brand, model: model, alt: alt.length === 2 ? alt : [], years: yrs, side: ebaySideOf_(name.replace(/\s+\+\s+/g, ' and ')), pair: /lh\s*\+\s*rh/i.test(name), tech: tech, kind: ebayKind_(name, true) || 'head' };
}

// null = не підходить; інакше бал (більше — краще)
// Слово моделі, без якого це інша модель (не код покоління на кшталт KL, WL, BM, B9, L405, 8Y і не необов'язкове уточнення).
const EB_STANDALONE = ['mache', 'evoque']; // «Ford Mach-E» без «Mustang», «Evoque» без «Range Rover»
const EB_OPTIONAL = ['kl', 'wl', 'wk', 'bm', 'bp', 'ev', 'juniper', 'legacy', 'series'];
function ebayCoreWord_(w, c) {
  return /^[a-z]+$/.test(w) && EB_OPTIONAL.indexOf(w) < 0 && c.alt.indexOf(w) < 0;
}

function ebayScore_(t, c) {
  if (!t.brand || c.brand !== t.brand || !c.model.length) return null;
  // модель: перше слово моделі обов'язкове; генераційні коди (70, BM, WK2, L405…) — бонус, якщо є
  const has = w => ebayHas_(t, w);
  const altHit = c.alt.length && c.alt.some(has);
  if (!has(c.model[0]) && !altHit && !c.model.some(w => EB_STANDALONE.indexOf(w) >= 0 && has(w))) return null;
  // слово-назва моделі (не код покоління) обов'язкове: «Mustang» ≠ «Mustang Mach-E», «Prius» ≠ «Prius Prime»,
  // «Rogue» ≠ «Rogue Sport», «Santa Cruz» ≠ «Santa Fe», «Model 3» ≠ «Model Y»
  // (злите з попереднім словом теж рахується: «SantaFe», «ModelY»)
  const hasAt = (w, i) => has(w) || i > 0 && t.n.indexOf(c.model[i - 1] + w) >= 0;
  if (c.model.some((w, i) => i > 0 && ebayCoreWord_(w, c) && !hasAt(w, i))) return null;
  // інший номер моделі: «Ioniq 6» ≠ «Ioniq 5»
  if (c.model.some((w, i) => {
    if (!i || !/^\d+$/.test(w)) return false;
    const m = t.words.match(new RegExp(' ' + c.model[i - 1] + ' ?(\\d+) '));
    return m && m[1] !== w;
  })) return null;
  let s = 0;
  c.model.forEach((w, i) => {
    if (has(w)) s += 2;
    else if (c.alt.indexOf(w) >= 0 && altHit) s += 2;
    else if (i > 0 && w.length >= 4 && !/\d/.test(w)) s -= 2;
  });
  // вид деталі
  const tk = t.kind || 'head';
  if (c.kind !== tk) return null;
  // сторона
  if (c.pair) { if (t.side !== 'LR') return null; s += 1; }
  else if (t.side === 'LR') return null;
  else if (t.side && c.side && c.side !== t.side) return null;
  // роки
  if (t.years.length && c.years.length) {
    const inC = t.years.filter(y => c.years.indexOf(y) >= 0).length;
    if (!inC) return null;
    s += 3 * inC / t.years.length;
  }
  // технологія
  const tl = /\bled\b/.test(t.words), th = /\bhalogen\b/.test(t.words), tx = /\b(xenon|hid)\b/.test(t.words);
  const tafs = /\b(afs|adaptive)\b/.test(t.words), tnafs = /\bnafs\b/.test(t.words);
  const ch = c.tech.indexOf('halogen') >= 0, cx = c.tech.indexOf('xenon') >= 0, cl = c.tech.indexOf('led') >= 0;
  const cafs = c.tech.indexOf('afs') >= 0, cnafs = c.tech.indexOf('nafs') >= 0;
  if (ch && !cl && tl && !th) return null;
  if (cl && !ch && !cx && th && !tl) return null;
  if (cx && tl && !tx && !th) s -= 2;
  if (th && ch) s += 1;
  if (tx && cx) s += 1;
  if (tl && cl) s += 0.5;
  if (cafs) { if (tnafs) return null; s += tafs ? 2 : -1; }
  else if (tafs && !tnafs) s -= 2;
  if (cnafs && tnafs) s += 1;
  if (c.tech.indexOf('full') >= 0) s += /\bfull\b/.test(t.words) ? 1 : -0.5;
  ['base', 'premium', 'auto', 'silver', 'black', 'xle', 'xse', 'sx', 'limited', 'titanium', 'drl', 'bi'].forEach(w => {
    if (c.tech.indexOf(w) >= 0) s += new RegExp('\\b' + w + '\\b').test(t.words) ? 1 : -0.5;
  });
  return s;
}


// =====================================================
// ФОТО ЛОТІВ → Google Диск («eBay фото / рррр-мм / номер лота – назва»)
// Лише для себе (звірка стану/комплектації). На сайт і OLX ці фото не йдуть.
// Завантажуються для нових і перенесених покупок; «Вже в обліку» і скасовані — ні.
// =====================================================

function ebayPhotos() {
  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(30000)) return;
  try {
    const n = ebayPhotos_();
    SpreadsheetApp.getActive().toast('Фото збережено для лотів: ' + n, 'eBay', 5);
  } finally {
    lock.releaseLock();
  }
}

function ebayPhotosSafe_() {
  try { ebayPhotos_(); } catch (err) { console.warn('Фото: ' + err); }
}

function ebayPhotos_() {
  const t0 = Date.now();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(EB.IN);
  const main = ss.getSheetByName(EB.MAIN);
  const key = PropertiesService.getScriptProperties().getProperty('EBAY_FEED_KEY');
  const last = sh.getLastRow();
  if (last < 2 || !key) return 0;
  const vals = sh.getRange(2, 1, last - 1, EB.NCOL).getValues();
  const tz = ss.getSpreadsheetTimeZone();

  // лот → посилання на папку (якщо вже є в іншому рядку, напр. пара)
  const have = {};
  const todo = {}; // лот → {title, month, rows: []}
  vals.forEach((r, i) => {
    const id = (String(r[EB.C_LINK - 1]).match(/itm\/(\d+)/) || [])[1];
    if (!id) return;
    const ph = String(r[EB.C_PHOTO - 1]);
    if (ph) { if (/^https:/.test(ph)) have[id] = ph; return; }
    const st = String(r[EB.C_STATE - 1]);
    if (!(st === EB.S_NEW || st.indexOf('⚠') === 0 || st.indexOf(EB.S_DONE) === 0 || st.indexOf(EB.S_HAVE) === 0)) return;
    const d = r[EB.C_DATE - 1];
    const month = d instanceof Date ? Utilities.formatDate(d, tz, 'yyyy-MM') : 'без дати';
    const title = String(r[EB.C_TITLE - 1]).replace(/\s+\[.*\]$/, '');
    (todo[id] = todo[id] || { title: title, month: month, rows: [] }).rows.push(i + 2);
  });

  const ids = Object.keys(todo);
  let done = 0;
  const root = ebayFolder_(DriveApp.getRootFolder(), 'eBay фото');
  for (let b = 0; b < ids.length && Date.now() - t0 < 240000; b += 10) {
    const batch = ids.slice(b, b + 10).filter(id => !have[id]);
    let pics = {};
    if (batch.length) {
      const resp = UrlFetchApp.fetch(EB.FEED_URL + '?pics=' + batch.join(','), { headers: { 'X-AB-Key': key }, muteHttpExceptions: true });
      if (resp.getResponseCode() !== 200) throw new Error('Сервер (фото): ' + resp.getResponseCode());
      pics = JSON.parse(resp.getContentText()).pics || {};
    }
    ids.slice(b, b + 10).forEach(id => {
      if (Date.now() - t0 > 270000) return;
      const job = todo[id];
      let url = have[id] || '';
      if (!url) {
        const list = pics[id] || [];
        if (!list.length) { url = 'немає фото'; }
        else {
          const month = ebayFolder_(root, job.month);
          const name = (id + ' – ' + job.title).replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 90);
          const folder = ebayFolder_(month, name);
          if (!folder.getFiles().hasNext()) {
            const res = UrlFetchApp.fetchAll(list.slice(0, 24).map(u => ({ url: u, muteHttpExceptions: true })));
            res.forEach((r, k) => {
              if (r.getResponseCode() === 200) folder.createFile(r.getBlob().setName(String(k + 1).padStart(2, '0') + '.jpg'));
            });
          }
          url = folder.getUrl();
          done++;
        }
        have[id] = url;
      }
      job.done = true;
      job.rows.forEach(row => {
        sh.getRange(row, EB.C_PHOTO).setValue(url);
        const v = vals[row - 2];
        const st1 = String(v[EB.C_STATE - 1]);
        if (v[EB.C_ROW - 1] && (st1.indexOf(EB.S_DONE) === 0 || st1.indexOf(EB.S_HAVE) === 0)) {
          try { ebaySetExtra_(main, v[EB.C_ROW - 1], v[EB.C_LINK - 1], v[EB.C_TRACK - 1], url); } catch (err) {}
        }
      });
    });
  }
  // не встигли за один запуск (багато старих лотів) — продовжимо через хвилину самі
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'ebayPhotosContinue').forEach(t => ScriptApp.deleteTrigger(t));
  if (ids.some(id => !todo[id].done)) ScriptApp.newTrigger('ebayPhotosContinue').timeBased().after(60 * 1000).create();
  try { ebayBackfillMain_(); } catch (err) { console.warn('Y/Z: ' + err); }
  return done;
}

function ebayPhotosContinue() {
  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(30000)) return;
  try { ebayPhotos_(); } finally { lock.releaseLock(); }
}

function ebayFolder_(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}


// =====================================================
// ДРІБНИЦІ
// =====================================================

function ebayPaintKab_(cell, kab) {
  const k = EB.KAB[kab];
  if (k) cell.setBackground(k.bg).setFontColor(k.fg);
}

function ebayPaintState_(sh, row, state) {
  const r = sh.getRange(row, 1, 1, EB.NCOL);
  if (state.indexOf(EB.S_DONE) === 0) r.setBackground('#d9ead3');
  else if (state.indexOf(EB.S_HAVE) === 0) r.setFontColor('#999999');
  else if (state.indexOf(EB.S_CANCEL) === 0) r.setFontColor('#999999').setFontLine('line-through');
  ebayPaintKab_(sh.getRange(row, EB.C_KAB), String(sh.getRange(row, EB.C_KAB).getValue()));
}

// дата як число таблиці (не залежить від часового поясу скрипта)
function ebaySerial_(iso) {
  const p = String(iso).split('-').map(Number);
  return (Date.UTC(p[0], p[1] - 1, p[2]) - Date.UTC(1899, 11, 30)) / 86400000;
}
function ebaySerialFromDate_(d) {
  const tz = SpreadsheetApp.getActive().getSpreadsheetTimeZone();
  return ebaySerial_(Utilities.formatDate(d, tz, 'yyyy-MM-dd'));
}
function ebayDateFromIso_(iso) {
  const p = String(iso).split('-').map(Number);
  return new Date(p[0], p[1] - 1, p[2]);
}


// Сума для декларації NP Shopping: ціна лота + такса, БЕЗ доставки (з фіду np_value).
// Для пари, розділеної на ліву/праву (id …L / …R), — навпіл до цента. Примітка: з чого складається.
function ebayNpOf_(f, id) {
  if (f.np_value === undefined || f.np_value === null) return { v: '', note: '' };
  const c = Math.round(Number(f.np_value) * 100), a = Math.floor(c / 2);
  const half = /L$/.test(id) ? a : /R$/.test(id) ? c - a : null;
  const v = (half === null ? c : half) / 100;
  let note = 'Лот $' + Number(f.lot_price).toFixed(2) + ' + такса $' + Number(f.tax).toFixed(2) +
    ' (доставка $' + Number(f.ship).toFixed(2) + ' не входить)';
  if (Number(f.discount) > 0) note += '\n⚠ Купон/знижка eBay $' + Number(f.discount).toFixed(2) + ' на замовлення — сума вже з урахуванням знижки';
  if (half !== null) note += '\nПара: половина від $' + (c / 100).toFixed(2);
  return { v: v, note: note };
}
