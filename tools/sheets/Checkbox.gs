// =====================================================
// Checkbox: чек аванса (оплата на IBAN) + прив'язка залишку наложки до ЕН Нової пошти
//
// ЛИШЕ ВРУЧНУ: стати на будь-яку клітинку рядка з ТТН («Общая таблица» або «Відправки НП») →
// меню «Нова пошта → 🧾 Створити чек» → вікно з сумами → «Так».
// Те саме, що ви робите вручну: аванс (передоплата на рахунок ФОП) → чек одразу;
// залишок наложки прив'язується до ЕН → Checkbox сам видає чек, коли клієнт забере посилку.
// Створювати ДО того, як клієнт забере посилку. Одна ТТН = один чек (повтор не створюється).
//
// Властивості скрипта (вводите самі):
//   CHECKBOX_LICENSE_KEY = ключ ліцензії каси (my.checkbox.ua → Каси → каса → «Ключ ліцензії»)
//   CHECKBOX_LOGIN / CHECKBOX_PASSWORD = логін і пароль касира  (або CHECKBOX_PIN = PIN-код касира)
//   Товар у чеку — за каталогом Checkbox (CB_GOODS нижче): фара=1, ліхтар=2, блок=23, скло=24, маска=25, корпус=33
//   CB_IBAN_LABEL       ← назва оплати для аванса (необов'язково), за замовчуванням «Інтернет банкінг» (так друкує Checkbox для типу «За реквізитами (IBAN)»)
//
// Суми: аванс = Q рядка «Общей таблицы»; наложка = з ТТН (аркуш «Відправки НП»), якщо там є, інакше R.
//
// Сума товару в чеку = передоплата + наложка (= T у «Общей таблице»). Назва товару = позиція (F).
//   • є передоплата і наложка → чек передоплати (CASHLESS) + /ettn/prepayment (наложка на ЕН);
//   • передоплати немає       → /ettn (уся сума на ЕН, чек видасться при отриманні);
//   • наложки немає (повна оплата на IBAN) → нічого не робимо (як і зараз).
// =====================================================

const CB = {
  API: 'https://api.checkbox.ua/api/v1',
  CLIENT: 'AutoBeam-Sheets',
  VERSION: '1.0',
};

// Меню «Нова пошта → 🧾 Створити чек (вибраний рядок)»
function cbCreateForSelection() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getActiveSheet();
  const cur = sheet.getActiveRange().getRow();
  const main = ss.getSheetByName(NP.MAIN);
  const np = ss.getSheetByName(NP.SHEET);

  // ТТН і рядок «Общей таблицы»
  let ttn = '', mainRow = 0;
  if (sheet.getName() === NP.MAIN && cur > 1) {
    mainRow = cur;
    ttn = String(main.getRange(cur, NP.M_P).getValue()).replace(/\s/g, '');
  } else if (sheet.getName() === NP.SHEET && cur > 1) {
    ttn = String(np.getRange(cur, NP.C_TTN).getValue()).replace(/\s/g, '');
    mainRow = npMainIndex_(main).byTtn[ttn] || Number(np.getRange(cur, NP.C_ROW).getValue()) || 0;
  } else {
    ui.alert('Станьте на рядок з ТТН в «Общей таблице» або на аркуші «Відправки НП».');
    return;
  }
  if (!/^\d{14}$/.test(ttn)) { ui.alert('У цьому рядку немає ТТН (14 цифр).'); return; }
  // Відправка без рядка «Общей» (блоки, деталі під замовлення тощо): назва — з опису НП, аванс — з колонки J аркуша
  let free = null;
  if (!mainRow) {
    if (sheet.getName() !== NP.SHEET) { ui.alert('ТТН ' + ttn + ' ще не прив\'язана до рядка «Общей таблицы».'); return; }
    const v = np.getRange(cur, 1, 1, NP.NCOL).getValues()[0];
    free = { name: String(v[NP.C_DESC - 1]).trim(), prepay: Number(v[NP.C_PRE - 1]) || 0, cod: Number(v[NP.C_COD - 1]) || 0 };
    if (!free.name) { ui.alert('Немає ні рядка «Общей», ні опису в НП — не знаю, що писати в чек.'); return; }
  }

  const props = PropertiesService.getScriptProperties();
  const done = JSON.parse(props.getProperty('CB_DONE') || '{}');
  if (done[ttn]) { ui.alert('Чек для ТТН ' + ttn + ' вже створено:\n' + done[ttn]); return; }

  const m = mainRow ? main.getRange(mainRow, 1, 1, NP.M_R).getValues()[0] : [];
  const name = free ? free.name : String(m[NP.M_F - 1]).trim();
  const prepay = free ? free.prepay : Number(m[NP.M_Q - 1]) || 0;
  const rTable = free ? 0 : Number(m[NP.M_R - 1]) || 0;
  // наложка з ТТН (аркуш «Відправки НП»)
  let npRow = 0, codTtn = 0;
  if (np && np.getLastRow() > 1) {
    const col = np.getRange(2, NP.C_TTN, np.getLastRow() - 1, 1).getValues();
    for (let i = 0; i < col.length; i++) if (String(col[i][0]).trim() === ttn) { npRow = i + 2; break; }
    if (npRow) codTtn = Number(np.getRange(npRow, NP.C_COD).getValue()) || 0;
  }
  const cod = codTtn || rTable;
  if (!name) { ui.alert('Рядок ' + mainRow + ': порожня позиція (F).'); return; }
  if (!(cod > 0)) { ui.alert('Немає наложки (ні в ТТН, ні в R) — чек на ЕН не потрібен.'); return; }

  const lines = [
    free ? 'Без рядка «Общей» — назва з опису НП: ' + name : 'Рядок ' + mainRow + ': ' + name,
    'Товар у чеку: «' + cbGood_(name).name + '» (код ' + cbGood_(name).code + ')',
    'ТТН ' + ttn,
    '',
    'Аванс (IBAN, чек зараз): ' + cbMoney_(prepay),
    'Наложка на ЕН (чек при отриманні): ' + cbMoney_(cod),
    'Разом у чеку: ' + cbMoney_(prepay + cod),
  ];
  if (codTtn && rTable && codTtn !== rTable) lines.push('', '⚠ У ТТН наложка ' + cbMoney_(codTtn) + ', а в R — ' + cbMoney_(rTable) + '. У чек іде сума з ТТН.');
  if (!prepay) lines.push('', (free ? 'Колонка J (передоплата) порожня' : 'Q порожня') + ' → без аванса, уся сума на ЕН.');
  lines.push('', 'Створити чек?');
  if (ui.alert('🧾 Checkbox', lines.join('\n'), ui.ButtonSet.YES_NO) !== ui.Button.YES) return;

  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(30000)) { ui.alert('Зайнято, спробуйте ще раз за кілька секунд.'); return; }
  let note;
  try {
    note = cbForShipment_({ ttn: ttn, name: name, row: mainRow, prepay: prepay, cod: cod });
    done[ttn] = Utilities.formatDate(new Date(), 'Europe/Kyiv', 'dd.MM.yyyy HH:mm') + ' — ' + note;
    props.setProperty('CB_DONE', JSON.stringify(done));
  } catch (e) {
    note = '⚠ ' + String(e.message || e).slice(0, 300);
  } finally {
    lock.releaseLock();
  }
  if (npRow) np.getRange(npRow, NP.C_CB).setValue(note);
  ui.alert(note.indexOf('⚠') === 0 ? 'Checkbox ⚠' : 'Checkbox ✓', note, ui.ButtonSet.OK);
}

// Товар у чеку — з каталогу Checkbox власника (26.11.2026), за назвою позиції (F):
//   1  автомобільна фара (вживана)   — за замовчуванням
//   23 Блок для фари (вживаний)      — «блок»
//   24 Скло для фари                 — «скло» / «стекло»
//   25 Маска декоративна для фари    — «маска»
//   2  Ліхтар автомобільний (вживаний) — «ліхтар» / «фонарь» / «фонар»
//   33 Корпус для фари               — «корпус»
const CB_GOODS = [
  { re: /блок/i, code: '23', name: 'Блок для фари (вживаний)' },
  { re: /скло|стекло/i, code: '24', name: 'Скло для фари' },
  { re: /маск/i, code: '25', name: 'Маска декоративна для фари' },
  { re: /ліхтар|фонар/i, code: '2', name: 'Ліхтар автомобільний (вживаний)' },
  { re: /корпус/i, code: '33', name: 'Корпус для фари' },
];
function cbGood_(position) {
  const p = String(position || '');
  for (let i = 0; i < CB_GOODS.length; i++) if (CB_GOODS[i].re.test(p)) return CB_GOODS[i];
  return { code: '1', name: 'автомобільна фара (вживана)' };
}

// Меню «Нова пошта → ↩️ Дозволити повторний чек (вибраний рядок)»:
// забуває, що для ТТН вибраного рядка чек уже створено (після повернення/скасування в Checkbox).
// У самому Checkbox нічого не змінює.
function cbForgetSelected() {
  const ui = SpreadsheetApp.getUi();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getActiveSheet();
  const row = sh.getActiveRange().getRow();
  let ttn = '';
  if (sh.getName() === NP.MAIN && row > 1) ttn = String(sh.getRange(row, NP.M_P).getValue());
  else if (sh.getName() === NP.SHEET && row > 1) ttn = String(sh.getRange(row, NP.C_TTN).getValue());
  ttn = ttn.replace(/\s/g, '');
  const props = PropertiesService.getScriptProperties();
  const done = JSON.parse(props.getProperty('CB_DONE') || '{}');
  if (!done[ttn]) { ui.alert('Для ТТН «' + ttn + '» чек скриптом не створювався — нічого скидати.'); return; }
  if (ui.alert('Дозволити повторний чек?', 'ТТН ' + ttn + '\nБуло: ' + done[ttn] +
      '\n\nСпершу скасуйте прив\'язку наложки до ЕН і зробіть повернення аванса в Checkbox. Скрипт у Checkbox нічого не змінює.', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  delete done[ttn];
  props.setProperty('CB_DONE', JSON.stringify(done));
  ss.toast('Для ТТН ' + ttn + ' можна створити чек знову', 'Checkbox', 6);
}

function cbMoney_(x) {
  return Number(x || 0).toLocaleString('uk-UA') + ' грн';
}

function cbForShipment_(o) {
  const props = PropertiesService.getScriptProperties();
  if (!(o.cod > 0)) return 'без наложки — чек не створюю';
  const total = Math.round((o.prepay + o.cod) * 100);
  const pre = Math.round(o.prepay * 100), cod = Math.round(o.cod * 100);
  const g = cbGood_(o.name);
  const good = { good: { code: g.code, name: g.name, price: total }, quantity: 1000, is_return: false };

  const token = cbToken_();
  cbEnsureShift_(token);
  // копія чека клієнту у Viber/SMS: телефон отримувача з ТТН (послуга має бути підключена в Checkbox)
  const phone = cbRecipientPhone_(o.ttn);
  const dlv = phone ? { phone: phone } : null;
  // якщо Checkbox не прийме delivery в цьому запиті — повторюємо без нього, щоб чек точно створився
  const post = (path, body, where) => {
    if (!dlv) return cbCall_(token, 'post', path, body);
    const withD = JSON.parse(JSON.stringify(body));
    if (where === 'body') withD.receipt_body.delivery = dlv; else withD.delivery = dlv;
    try { return cbCall_(token, 'post', path, withD); }
    catch (e) { if (/delivery|phone/i.test(String(e.message || e))) return cbCall_(token, 'post', path, body); throw e; }
  };
  const tail = phone ? ' · копія на ' + phone : ' · телефон отримувача не знайдено';

  if (pre > 0) {
    const base = 'AB-' + o.ttn;
    const label = props.getProperty('CB_IBAN_LABEL') || 'Інтернет банкінг';
    const body = rel => ({ goods: [good], payments: [{ type: 'CASHLESS', value: pre, label: label }], custom_relation_id: rel });
    let rec = null, relation = base, cands = [], note = '';
    // Номер ланцюжка AB-<ТТН>; якщо він уже зайнятий (минулий запуск впав) — дивимось, що там:
    //   • аванс фіскалізовано (DONE) → другий НЕ створюємо, лише прив'язуємо наложку;
    //   • фіскального чека немає (помилка / не дійшов до ДПС) → новий аванс під AB-<ТТН>-2, -3 …
    for (let n = 1; n <= 1 && !rec; n++) {
      relation = n === 1 ? base : base + '-' + n;
      try {
        rec = post('/prepayment-receipts', body(relation), 'top');
        // ідентифікатор зв'язку беремо з відповіді POST (як до 30.12) — GET /receipts його може не мати
        const posted = rec;
        rec = cbWaitReceipt_(token, rec.id) || rec;
        cands = [posted.pre_payment_relation_id, posted.prepayment_relation_id, posted.relation_id,
                 posted.prepayment_relation && posted.prepayment_relation.id, rec.pre_payment_relation_id];
        if (!cands.some(Boolean)) { const st = cbPrepaymentState_(token, relation); cands.push(st.infoId, st.relationId); }
        cands.push(relation);
      } catch (e) {
        if (!/relation_id_not_unique/.test(String(e.message || e))) throw e;
        const old = cbPrepaymentState_(token, relation);
        note += (note ? '; ' : '') + relation + ': ' + old.text;
        if (!old.done) throw new Error('Checkbox: номер ' + relation + ' уже зайнятий, а передоплати за ним немає (' + old.text +
          '). Новий аванс автоматично НЕ створюю, щоб не пробити зайвий чек. Перевірте «Архів чеків» і «Передоплати» в Checkbox і оформіть вручну.');
        if (old.done) {
          if (old.paid && old.paid !== pre) throw new Error('Checkbox: у наявному авансі ' + relation + ' сума ' + old.paid / 100 + ' грн, а в таблиці ' + o.prepay + ' — перевірте вручну');
          rec = old.receipt; cands = [old.receipt.pre_payment_relation_id, old.infoId, old.relationId, relation];
          note = 'наявний ';
        }
      }
    }
    if (!rec) throw new Error('Checkbox: не вдалося створити аванс (' + note + ')');
    cands = cands.filter((x, i, a) => x && a.indexOf(x) === i);
    // Прив'язка наложки до ЕН; Checkbox інколи ще не бачить щойно фіскалізований аванс — кілька повторів
    let ettn = null, err = null;
    for (let i = 0; i < 3 && !ettn; i++) {
      if (i) Utilities.sleep(5000 * i);
      for (const r of cands) {
        try {
          ettn = post('/ettn/prepayment', {
            receipt_body: { payments: [{ value: cod, ettn: o.ttn }], relationId: r },
            receiptRelationId: r,
            provider: 'novapost',
          }, 'body');
          err = null; break;
        } catch (e) { err = e; if (!/\b404\b|not_found/.test(String(e.message || e))) break; }
      }
      if (err && !/\b404\b|not_found/.test(String(err.message || err))) break;
    }
    if (err) throw new Error('аванс ' + o.prepay + ' грн пробито (чек ' + cbShort_(rec) + ', ' + relation + '), але наложку на ЕН не прив\'язано: ' +
                             String(err.message || err).slice(0, 160) + '. Пробував relationId: ' + cands.join(', ') +
                             '. Повторний запуск другого аванса НЕ створить.');
    return '✓ аванс ' + o.prepay + ' грн (' + (note === 'наявний ' ? 'наявний чек ' : 'чек ') + cbShort_(rec) +
           (relation !== base ? ', ' + relation : '') + ') + наложка ' + o.cod + ' на ЕН' + (ettn.id ? ' (' + String(ettn.id).slice(0, 8) + ')' : '') + tail;
  }

  const ettn = post('/ettn', {
    receipt_body: { goods: [good], payments: [{ value: cod, ettn: o.ttn }] },
    provider: 'novapost',
  }, 'body');
  return '✓ наложка ' + o.cod + ' грн на ЕН' + (ettn.id ? ' (' + String(ettn.id).slice(0, 8) + ')' : '') + tail;
}

// Телефон отримувача за ТТН → 380XXXXXXXXX (через трекінг НП з телефоном відправника, запасний варіант — список ТТН)
function cbRecipientPhone_(ttn) {
  const norm = x => { let d = String(x || '').replace(/\D/g, ''); if (/^0\d{9}$/.test(d)) d = '38' + d; return /^380\d{9}$/.test(d) ? d : ''; };
  const keys = npKeys_();
  for (const key of keys) {
    const r = npCall_(key, 'TrackingDocument', 'getStatusDocuments', { Documents: [{ DocumentNumber: ttn, Phone: npPhone_() }] });
    const p = norm(r.data && r.data[0] && r.data[0].PhoneRecipient);
    if (p) return p;
  }
  const fmt = d => Utilities.formatDate(d, 'Europe/Kyiv', 'dd.MM.yyyy');
  for (const key of keys) {
    const r = npCall_(key, 'InternetDocument', 'getDocumentList', {
      DateTimeFrom: fmt(new Date(Date.now() - 30 * 86400000)), DateTimeTo: fmt(new Date(Date.now() + 86400000)), GetFullList: '1' });
    const d = (r.data || []).find(x => String(x.IntDocNumber) === String(ttn));
    const p = d && norm(d.RecipientsPhone || d.PhoneRecipient);
    if (p) return p;
  }
  return '';
}

// Меню «Нова пошта → Checkbox: перевірити підключення»: вхід касира і стан зміни, без чеків
function cbCheck() {
  const ui = SpreadsheetApp.getUi();
  try {
    const token = cbToken_();
    const shift = cbCall_(token, 'get', '/cashier/shift');
    const me = cbCall_(token, 'get', '/cashier/me');
    ui.alert('Checkbox ✓', 'Касир: ' + (me.full_name || me.username || '—') +
      '\nЗміна: ' + (shift && shift.status ? shift.status : 'закрита (відкриється сама при першому чеку)') +
      '\nЧеки: вручну — меню «Нова пошта → 🧾 Створити чек»',
      ui.ButtonSet.OK);
  } catch (e) {
    ui.alert('Checkbox ⚠', String(e.message || e), ui.ButtonSet.OK);
  }
}


// ---------- API ----------

function cbToken_() {
  const props = PropertiesService.getScriptProperties();
  const cache = CacheService.getScriptCache();
  const cached = cache.get('cb_token');
  if (cached) return cached;
  const pin = props.getProperty('CHECKBOX_PIN');
  const r = pin
    ? cbCall_(null, 'post', '/cashier/signinPinCode', { pin_code: pin })
    : cbCall_(null, 'post', '/cashier/signin', { login: props.getProperty('CHECKBOX_LOGIN'), password: props.getProperty('CHECKBOX_PASSWORD') });
  if (!r.access_token) throw new Error('Checkbox: не вдалося увійти касиром');
  cache.put('cb_token', r.access_token, 6 * 3600);
  return r.access_token;
}

function cbEnsureShift_(token) {
  let s = cbCall_(token, 'get', '/cashier/shift');
  if (s && s.status === 'OPENED') return;
  if (!s || !s.status || s.status === 'CLOSED') s = cbCall_(token, 'post', '/shifts', {});
  for (let i = 0; i < 15; i++) {
    Utilities.sleep(2000);
    s = cbCall_(token, 'get', '/cashier/shift');
    if (s && s.status === 'OPENED') return;
  }
  throw new Error('Checkbox: зміна не відкрилась за 30 с');
}

// Чекає фіскалізації чека аванса (до ~60 с). Повертає чек; якщо так і не DONE — помилка,
// щоб не прив'язувати наложку до ще не готового аванса.
function cbWaitReceipt_(token, id) {
  if (!id) return null;
  let r = {};
  for (let i = 0; i < 20; i++) {
    r = cbCall_(token, 'get', '/receipts/' + id);
    if (r.status === 'DONE') return r;
    if (r.status === 'ERROR') throw new Error('Checkbox: чек аванса з помилкою — ' + JSON.stringify(r.transaction || r).slice(0, 200));
    Utilities.sleep(3000);
  }
  throw new Error('Checkbox: чек аванса ще не фіскалізовано (статус ' + (r.status || '?') + ') — запустіть «Створити чек» ще раз за хвилину');
}

// Стан ланцюжка передплати за custom_relation_id (AB-<ТТН>): чи є в ньому фіскальний (DONE) чек аванса
function cbPrepaymentState_(token, relation) {
  let info = null;
  try { info = cbCall_(token, 'get', '/prepayment-receipts/' + encodeURIComponent(relation)); } catch (e) {}
  if (!info || !(info.relation_id || info.id)) {
    try {
      const s = cbCall_(token, 'get', '/prepayment-receipts/search?search=' + encodeURIComponent(relation) + '&limit=10');
      const list = (s && (s.results || s.items || s.data)) || [];
      info = list.find(x => String(x.relation_id || '') === relation) || null;   // лише точний збіг
    } catch (e) {}
  }
  if (!info) return { done: false, text: 'ланцюжок не знайдено (фіскального аванса немає)' };
  if (/CANCELLED/.test(String(info.pre_payment_status || ''))) return { done: false, text: 'скасовано' };
  const chain = [].concat(info.receipts_chain || [], info.receipt_chain || []);
  for (const x of chain) {
    const id = typeof x === 'string' ? x : (x && (x.id || x.receipt_id || (x.receipt && x.receipt.id)));
    if (!id) continue;
    let r = {};
    try { r = cbCall_(token, 'get', '/receipts/' + id); } catch (e) { continue; }
    if (r.status === 'DONE' && !r.is_return && r.type !== 'RETURN')
      return { done: true, receipt: r, relationId: info.relation_id, infoId: info.id, paid: Number(info.paid_sum) || 0, text: 'аванс DONE' };
  }
  return { done: false, infoId: info.id, relationId: info.relation_id, text: 'фіскального чека аванса немає (статус ' + (info.pre_payment_status || '?') + ')' };
}

function cbCall_(token, method, path, body) {
  const key = PropertiesService.getScriptProperties().getProperty('CHECKBOX_LICENSE_KEY');
  if (!key) throw new Error('Checkbox: немає CHECKBOX_LICENSE_KEY у Властивостях скрипта');
  const headers = { 'X-Client-Name': CB.CLIENT, 'X-Client-Version': CB.VERSION, 'X-License-Key': key };
  if (token) headers.Authorization = 'Bearer ' + token;
  const opt = { method: method, headers: headers, muteHttpExceptions: true, contentType: 'application/json' };
  if (body !== undefined && method !== 'get') opt.payload = JSON.stringify(body);
  const res = UrlFetchApp.fetch(CB.API + path, opt);
  const code = res.getResponseCode();
  const text = res.getContentText();
  if (code === 401 && token) CacheService.getScriptCache().remove('cb_token');
  if (code >= 400) throw new Error('Checkbox ' + path + ' → ' + code + ': ' + text.slice(0, 300));
  return text ? JSON.parse(text) : {};
}

function cbShort_(r) {
  return r.fiscal_code || (r.id ? String(r.id).slice(0, 8) : '—');
}
