(function () {
  var C = window.AB_CONFIG || {};

  /* ---------- Analytics (Google Ads / GA4) ---------- */
  window.dataLayer = window.dataLayer || [];
  function gtag() { dataLayer.push(arguments); }
  window.gtag = window.gtag || gtag;
  /* Consent Mode v2: для ЄЕЗ/UK/CH — заборонено до згоди, для інших — дозволено.
     Вибір відвідувача з банера зберігається в localStorage і має пріоритет. */
  var EEA = ['AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE','IT','LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE','IS','LI','NO','GB','CH'];
  var DENY = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' };
  var GRANT = { ad_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted', analytics_storage: 'granted' };
  var saved = null; try { saved = localStorage.getItem('ab_consent'); } catch (e) {}
  gtag('consent', 'default', Object.assign({ region: EEA, wait_for_update: 500 }, DENY));
  gtag('consent', 'default', GRANT);
  if (saved === 'granted') gtag('consent', 'update', GRANT);
  if (saved === 'denied') gtag('consent', 'update', DENY);
  if (C.gtag_id && !saved) {
    document.addEventListener('DOMContentLoaded', function () {
      var b = document.createElement('div'); b.className = 'cookie-bar';
      b.innerHTML = '<span>Ми використовуємо файли cookie, щоб сайт працював зручніше. <a href="/privacy.html">Детальніше</a></span>'
        + '<span class="cookie-btns"><button type="button" data-c="denied" class="btn-ghost">Відхилити</button>'
        + '<button type="button" data-c="granted" class="btn-ok">Прийняти</button></span>';
      b.addEventListener('click', function (e) {
        var v = e.target.getAttribute('data-c'); if (!v) return;
        try { localStorage.setItem('ab_consent', v); } catch (e2) {}
        gtag('consent', 'update', v === 'granted' ? GRANT : DENY);
        b.remove();
      });
      document.body.appendChild(b);
    });
  }
  if (C.gtag_id) {
    var s = document.createElement('script');
    s.async = true; s.src = 'https://www.googletagmanager.com/gtag/js?id=' + C.gtag_id;
    document.head.appendChild(s);
    gtag('js', new Date()); gtag('config', C.gtag_id);
  }
  function track(kind, ctx) {
    var pid = (document.querySelector('[data-pid]') || {}).dataset;
    gtag('event', 'contact_' + kind, { method: kind, placement: ctx || '', item_id: pid ? pid.pid : '' });
    var conv = (C.ads_conversion || {})[kind];
    if (conv) gtag('event', 'conversion', { send_to: conv });
  }

  function toast(msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 3500);
  }
  function copy(text) {
    if (navigator.clipboard) return navigator.clipboard.writeText(text).catch(function () {});
  }

  document.addEventListener('click', function (e) {
    var a = e.target.closest('[data-track]');
    if (a) {
      track(a.dataset.track, a.dataset.ctx);
      // On a product page, put a ready-made message in the clipboard before opening the messenger
      // Telegram / Viber open with the message already typed (#сайт = the lead came from the site);
      // on a product page it names the item; the clipboard copy stays as a fallback for old apps
      if (a.dataset.track === 'telegram' || a.dataset.track === 'viber') {
        var prod = document.querySelector('.product'), msg;
        if (prod) {
          var name = document.querySelector('.p-info h1').textContent.trim();
          var pn = (document.querySelector('.copy') || {}).dataset;
          msg = 'Доброго дня! Цікавить: ' + name + (pn && pn.copy ? ' (парт-номер ' + pn.copy + ')' : '') + '\n' + location.href + '\n#сайт';
          copy(msg); toast('Текст запиту підставлено в чат (і скопійовано)');
        } else {
          msg = 'Доброго дня! Пишу з сайту autobeam.com.ua #сайт\n';
        }
        var base = a.getAttribute('href').split(/[?&](?:text|draft)=/)[0];
        a.setAttribute('href', a.dataset.track === 'telegram'
          ? base + (base.indexOf('?') < 0 ? '?' : '&') + 'text=' + encodeURIComponent(msg)
          : base + '&draft=' + encodeURIComponent(msg));
      }
    }
    var c = e.target.closest('.copy');
    if (c) { copy(c.dataset.copy); c.textContent = 'скопійовано'; }
    var th = e.target.closest('.thumb');
    if (th) gShow([].indexOf.call(document.querySelectorAll('.thumb'), th));
  });

  /* ---------- Product gallery: arrows, swipe, keyboard, counter, fullscreen ---------- */
  var gThumbs = [].slice.call(document.querySelectorAll('.thumb')), gIdx = 0, gBox = document.getElementById('gmainbox');
  function gShow(i) {
    if (!gThumbs.length) return;
    gIdx = (i + gThumbs.length) % gThumbs.length;
    var src = gThumbs[gIdx].dataset.src;
    document.getElementById('gmain').src = src;
    var gb = document.getElementById('gbg'); if (gb) gb.style.backgroundImage = "url('" + src + "')";
    var lb = document.getElementById('glb-img'); if (lb) lb.src = src;
    gThumbs.forEach(function (x, n) { x.classList.toggle('active', n === gIdx); });
    var row = gThumbs[gIdx].parentNode, t = gThumbs[gIdx];
    row.scrollTo({ left: t.offsetLeft - row.clientWidth / 2 + t.clientWidth / 2, behavior: 'smooth' });
    var txt = (gIdx + 1) + ' / ' + gThumbs.length;
    document.getElementById('gcount').textContent = txt;
    var lc = document.getElementById('glb-count'); if (lc) lc.textContent = txt;
    var nx = gThumbs[(gIdx + 1) % gThumbs.length]; if (nx) (new Image()).src = nx.dataset.src;
  }
  function gSwipe(el) {
    var x0 = null;
    el.addEventListener('touchstart', function (e) { x0 = e.touches[0].clientX; }, { passive: true });
    el.addEventListener('touchend', function (e) {
      if (x0 === null) return; var dx = e.changedTouches[0].clientX - x0; x0 = null;
      if (Math.abs(dx) > 40) gShow(gIdx + (dx < 0 ? 1 : -1));
    });
  }
  function gLightbox() {
    var lb = document.createElement('div'); lb.className = 'glb'; lb.id = 'glb';
    lb.innerHTML = '<button class="glb-x" type="button" aria-label="Закрити">✕</button><img id="glb-img" alt="">'
      + '<button class="g-nav g-prev" type="button" aria-label="Попереднє фото">' + gBox.querySelector('.g-prev').innerHTML + '</button>'
      + '<button class="g-nav g-next" type="button" aria-label="Наступне фото">' + gBox.querySelector('.g-next').innerHTML + '</button>'
      + '<span class="g-count" id="glb-count"></span>';
    document.body.appendChild(lb); gSwipe(lb);
    lb.addEventListener('click', function (e) {
      if (e.target.closest('.g-prev')) return gShow(gIdx - 1);
      if (e.target.closest('.g-next')) return gShow(gIdx + 1);
      if (e.target.id !== 'glb-img') { lb.remove(); document.body.style.overflow = ''; }
    });
    document.body.style.overflow = 'hidden'; gShow(gIdx);
  }
  if (gBox) {
    if (gThumbs.length < 2) gBox.classList.add('single');
    gShow(0); gSwipe(gBox);
    gBox.addEventListener('click', function (e) {
      if (e.target.closest('.g-prev')) return gShow(gIdx - 1);
      if (e.target.closest('.g-next')) return gShow(gIdx + 1);
      gLightbox();
    });
    document.addEventListener('keydown', function (e) {
      if (!modal || modal.hidden === false) return;
      if (e.key === 'ArrowLeft') gShow(gIdx - 1);
      if (e.key === 'ArrowRight') gShow(gIdx + 1);
      if (e.key === 'Escape') { var l = document.getElementById('glb'); if (l) { l.remove(); document.body.style.overflow = ''; } }
    });
  }

  /* ---------- Prices: USD in data, UAH shown at today's rate (/rate.json = monobank sell rate + 0.30 UAH, rounded UP to 50 UAH) ---------- */
  var RATE = C.rate_fallback || 46;
  var sp = function (n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' '); };
  function priceHtml(u) {
    var h = '<b class="uah">' + sp(Math.ceil(Math.round(u * RATE * 100) / 100 / 50) * 50) + ' грн</b>';
    if (C.show_usd) h += ' <small class="usd">$' + sp(u) + '</small>';
    return h;
  }
  window.ABPrice = priceHtml;
  function refreshPrices() { document.querySelectorAll('[data-usd]').forEach(function (el) { el.innerHTML = priceHtml(+el.dataset.usd); }); }
  fetch(C.rate_url || '/rate.json', { cache: 'no-cache' }).then(function (r) { return r.json(); })
    .then(function (r) { if (r && r.rate > 20 && r.rate < 200) { RATE = r.rate; refreshPrices(); } }).catch(function () {});

  /* ---------- Request / booking modal ----------
     book  — бронь фари з наявності (лише телефон + спосіб звʼязку)
     price — фара під замовлення: дізнатися ціну й термін
     request — будь-яка запчастина зі США (що потрібно + VIN) */
  var modal = document.getElementById('req-modal'), form = document.getElementById('req-form'), msg = document.getElementById('req-msg');
  var MODES = {
    book: { title: 'Бронювання', sub: 'Лишіть телефон — передзвонимо, підтвердимо наявність і домовимось про доставку. Нічого платити зараз не потрібно.', btn: 'Забронювати',
            done: 'Заброньовано', doneText: 'Звʼяжемося з вами найближчим часом, підтвердимо наявність і домовимось про доставку.' },
    price: { title: 'Ціна й термін під замовлення', sub: 'Лишіть телефон — звіримо сумісність і скажемо ціну та термін доставки зі США.', btn: 'Дізнатися ціну',
            done: 'Запит надіслано', doneText: 'Звʼяжемося з вами найближчим часом з ціною і терміном.' },
    request: { title: 'Знайдемо й привеземо запчастину зі США', sub: 'Напишіть, що потрібно, — підберемо оригінал за VIN або парт-номером і назвемо ціну та термін.', btn: 'Надіслати запит',
            done: 'Запит надіслано', doneText: 'Звʼяжемося з вами найближчим часом з ціною і терміном.' }
  };
  var mode = 'request', lastFocus = null;
  function openReq(ctx, part, m) {
    mode = MODES[m] ? m : 'request'; var M = MODES[mode];
    lastFocus = document.activeElement;
    form.dataset.mode = mode; form.hidden = false; document.getElementById('req-done').hidden = true; msg.hidden = true;
    document.getElementById('req-title').textContent = M.title;
    document.getElementById('req-sub').textContent = M.sub;
    document.getElementById('req-submit').textContent = M.btn;
    form.kind.value = { book: 'Бронь', price: 'Ціна під замовлення', request: 'Запит' }[mode];
    var item = document.getElementById('req-item'), withItem = mode !== 'request' && part;
    item.hidden = !withItem;
    if (withItem) {
      var img = document.getElementById('gmain'), pr = document.querySelector('.p-info .p-price');
      item.innerHTML = (img ? '<img src="' + img.src + '" alt="">' : '') + '<div><b></b>' + (pr && pr.textContent.trim() ? '<span>' + pr.textContent.trim() + '</span>' : '') + '</div>';
      item.querySelector('b').textContent = part;
    }
    form.part.value = part || (mode === 'request' ? form.part.value : '');
    modal.hidden = false; document.documentElement.classList.add('modal-open');
    setTimeout(function () { (mode === 'request' && !form.part.value ? form.part : form.phone).focus(); }, 60);
    gtag('event', 'request_open', { placement: ctx || '', mode: mode });
  }
  function closeReq() {
    modal.hidden = true; document.documentElement.classList.remove('modal-open');
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-req]');
    if (t) {
      e.preventDefault();
      var m = t.dataset.req === 'book' || t.dataset.req === 'price' ? t.dataset.req : 'request';
      if (t.id === 'mbar-req' && t.dataset.mode) m = t.dataset.mode;
      openReq(t.dataset.req, t.dataset.part, m);
    }
    if (e.target.closest('[data-req-close]')) closeReq();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !modal.hidden) closeReq(); });
  // phone: keep digits, + and spaces only
  form.phone.addEventListener('input', function () { var v = form.phone.value.replace(/[^\d+ ()-]/g, ''); if (v !== form.phone.value) form.phone.value = v; });
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var data = {}; new FormData(form).forEach(function (v, k) { data[k] = v; });
    data.page = location.href;
    var pr = document.querySelector('.p-info .p-price');
    if (mode === 'book' && pr && pr.textContent.trim()) data.part += ' — ' + pr.textContent.trim();
    var digits = data.phone.replace(/\D/g, '');
    if (mode === 'request' && !data.part.trim()) { msg.hidden = false; msg.className = 'req-msg err'; msg.textContent = 'Напишіть, яку запчастину шукаєте.'; form.part.focus(); return; }
    if (digits.length < 9) { msg.hidden = false; msg.className = 'req-msg err'; msg.textContent = 'Перевірте номер телефону: потрібно щонайменше 9 цифр.'; form.phone.focus(); return; }
    var btn = document.getElementById('req-submit'); btn.disabled = true; btn.textContent = 'Надсилаємо…';
    fetch(C.request_endpoint || '/api/request.php', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
      .then(function (r) { return r.json(); })
      .then(function (r) {
        if (!r.ok) throw new Error(r.error || 'err');
        var M = MODES[mode];
        document.getElementById('req-done-title').textContent = M.done;
        document.getElementById('req-done-text').textContent = M.doneText;
        form.hidden = true; document.getElementById('req-done').hidden = false;
        form.reset(); track(mode === 'book' ? 'booking' : 'request', 'form');
        var conv = (C.ads_conversion || {}).request; if (conv) gtag('event', 'conversion', { send_to: conv });
      })
      .catch(function () { msg.hidden = false; msg.className = 'req-msg err'; msg.textContent = 'Не вдалося надіслати. Напишіть нам у Telegram або Viber — посилання нижче.'; })
      .finally(function () { btn.disabled = false; btn.textContent = MODES[mode].btn; });
  });
  // on a product page the mobile bar's first button books / asks price for this item
  (function () {
    var b = document.getElementById('mbar-req'), pb = document.querySelector('.p-buy [data-req]');
    if (!b || !pb) return;
    b.dataset.mode = pb.dataset.req; b.dataset.part = pb.dataset.part;
    b.querySelector('span').textContent = pb.dataset.req === 'book' ? 'Бронь' : 'Ціна';
  })();

  /* ---------- Catalog ---------- */
  var data = window.CATALOG, grid = document.getElementById('grid');
  if (!data || !grid) return;
  var st = { q: '', brand: '', model: '', side: '', av: '', sort: 'new' };
  var MODELS = window.MODELS || {};
  var params = new URLSearchParams(location.search);
  st.q = params.get('q') || ''; st.brand = params.get('brand') || ''; st.model = params.get('model') || '';
  var OLD_MODEL = { 'ford-escape-kuga': 'ford-escape' };   // старі адреси моделей (реклама, закладки)
  if (OLD_MODEL[st.model]) st.model = OLD_MODEL[st.model];
  if (st.model && MODELS[st.model]) st.brand = MODELS[st.model].brand;

  var norm = function (s) { return (s || '').toLowerCase().replace(/[\s\-–—_.,:;#\/()]/g, ''); };
  // part numbers: ignore dashes/spaces/dots, Mopar "P" prefix, letter case
  var pnorm = function (s) { s = (s || '').toLowerCase().replace(/[^0-9a-zа-яії]/g, ''); return /^p\d{8}/.test(s) ? s.slice(1) : s; };
  var SYN = window.SYN || {kinds: {}, sides: {}};
  var syn = function (d) { var m = MODELS[d.model] || {}; return [m.name || '', m.aka || '', (SYN.kinds[d.kind] || []).join(' '), (SYN.sides[d.side] || []).join(' ')].join(' '); };
  data.forEach(function (d, i) { d._i = i; d.pns = d.pns || []; d._s = norm(d.name + ' ' + d.pn + ' ' + d.pns.join(' ') + d.brand + d.years + d.light + d.side + d.kind + ' ' + syn(d)); });
  var prefix = function (a, b) { var n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n; };
  // 2 = exact / contained part number, 1 = similar root (same beginning, different suffix), 0 = no
  function pnScore(d, q) {
    var best = 0;
    for (var i = 0; i < d.pns.length; i++) {
      var p = d.pns[i];
      if (p.indexOf(q) > -1 || (p.length >= 6 && q.indexOf(p) > -1)) return 2;
      var c = prefix(p, q);
      if (c >= 6 && c >= Math.min(p.length, q.length) - 3) best = 1;
    }
    return best;
  }
  function qinfo() {
    var words = st.q.toLowerCase().split(/\s+/).filter(Boolean).map(norm).filter(Boolean);
    var joined = pnorm(st.q);
    return {words: words, pn: /\d/.test(joined) && joined.length >= 5 ? joined : ''};
  }
  function textOk(d, qi) { return qi.words.every(function (w) { return d._s.indexOf(w) > -1; }) || (qi.pn && pnScore(d, qi.pn) === 2); }
  var esc = function (s) { return String(s || '').replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var fmt = function (u) { return priceHtml(u); };

  var PAGE = 24, shown = PAGE, moreBtn = document.getElementById('more');
  if (moreBtn) moreBtn.addEventListener('click', function () { shown += PAGE; render(true); });
  function render(keep) {
    if (!keep) shown = PAGE;
    var qi = qinfo(), similar = false;
    var base = function (d) {
      return (!st.av || st.av === (d.st || (d.order ? 'order' : 'in'))) && (!st.brand || d.brand === st.brand) && (!st.model || d.model === st.model) &&
        (!st.side || d.side === st.side || (d.side || '').indexOf('Пара') === 0 && st.side === 'Ліва + права' || (st.side !== 'Ліва + права' && d.side === 'Ліва + права')) &&
        true;
    };
    var list = data.filter(function (d) { return base(d) && textOk(d, qi); });
    if (!list.length && qi.pn) {               // no exact hit: show items whose part number has the same root
      list = data.filter(function (d) { return base(d) && pnScore(d, qi.pn) === 1; });
      similar = list.length > 0;
    }
    var RK = {in: 0, soon: 1, order: 2}; var ob = function (a, b) { return (RK[a.st] || 0) - (RK[b.st] || 0) || (a.order ? 1 : 0) - (b.order ? 1 : 0); };
    var pr = function (d) { return d.uah ? d.uah / RATE : d.price; };
    if (st.sort === 'cheap') list.sort(function (a, b) { return ob(a, b) || pr(a) - pr(b); });
    else if (st.sort === 'exp') list.sort(function (a, b) { return ob(a, b) || pr(b) - pr(a); });
    else list.sort(function (a, b) { return a._i - b._i; });
    var total = list.length;
    grid.innerHTML = list.slice(0, shown).map(function (d) {
      var tagTxt = { in: 'В наявності', soon: 'Незабаром у наявності', order: 'Під замовлення' }[d.st || (d.order ? 'order' : 'in')];
      var tag = '<span class="tag tag-' + (d.st || (d.order ? 'order' : 'in')) + '">' + tagTxt + '</span>';
      var facts = function (xs) { xs = xs.filter(Boolean); return xs.length ? '<ul class="card-facts">' + xs.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : ''; };
      var price = d.uah ? '<div class="card-price"><b class="uah">' + sp(d.uah) + ' грн</b></div>' : d.price ? '<div class="card-price" data-usd="' + d.price + '">' + fmt(d.price) + '</div>' : '<div class="card-price card-price-order">Ціна за запитом</div>';
      if (d.order) return '<a class="card card-order" href="fary/' + d.slug + '.html"><div class="card-img ph"><span class="ph-brand">' + esc(d.brand) + '</span><span class="ph-model">' + esc((MODELS[d.model] || {}).name || '') + '</span>' + tag + '</div>' +
        '<div class="card-body"><h3>' + esc(d.name) + '</h3>' + facts([d.sl || d.side, d.years]) + price + '</div></a>';
      return '<a class="card" href="fary/' + d.slug + '.html"><div class="card-img"><img loading="lazy" src="' + d.img + '" alt="' + esc(d.name) + '">' + tag + '</div>' +
        '<div class="card-body"><h3>' + esc(d.name) + '</h3>' + facts([d.sl || d.side, d.light, d.years]) +
        (d.pn ? '<div class="card-pn">№ ' + esc(d.pn) + '</div>' : '') + price + '</div></a>';
    }).join('');
    if (moreBtn) {
      var left = total - shown;
      moreBtn.hidden = left <= 0;
      var sh = document.getElementById('shown'); sh.hidden = left <= 0;
      sh.textContent = 'Показано ' + Math.min(shown, total) + ' з ' + total;
    }
    var filtered = st.q || st.brand || st.side || st.model || st.av;
    document.getElementById('count').textContent = similar ? 'точного збігу немає — схожі парт-номери: ' + list.length : (filtered ? 'знайдено ' + list.length : '');
    var m = MODELS[st.model], label = m ? m.brand + ' ' + m.name : st.brand;
    document.getElementById('cat-title').firstChild.nodeValue = label ? 'Фари ' + label + ' ' : 'Каталог ';
    document.getElementById('empty-title').textContent = label ? 'Фар для ' + label + ' зараз немає в наявності' : 'Такої фари зараз немає в наявності';
    document.getElementById('empty').hidden = list.length > 0;
    var inStock = list.filter(function (d) { return (d.st || 'in') === 'in'; }).length;
    if (label && !st.av && list.length && !inStock) document.getElementById('count').textContent = 'зараз немає в наявності — під замовлення ' + list.length;
    document.querySelectorAll('#side button[data-brand]').forEach(function (b) {
      b.classList.toggle('active', b.dataset.model === st.model && (b.dataset.model ? true : b.dataset.brand === st.brand && !st.brand));
    });
    document.querySelectorAll('.side-brand').forEach(function (d) {
      var on = d.dataset.brand === st.brand; d.classList.toggle('active-brand', on); if (on) d.open = true;
    });
    document.querySelectorAll('#sides .chip').forEach(function (b) { b.classList.toggle('active', b.dataset.side === st.side); });
    document.querySelectorAll('#avail .chip').forEach(function (b) { b.classList.toggle('active', b.dataset.av === st.av); });
    // availability counts follow the current brand/model/search; hide the block inside one model
    var scope = data.filter(function (d) { return (!st.brand || d.brand === st.brand) && (!st.model || d.model === st.model) && (similar ? pnScore(d, qi.pn) === 1 : textOk(d, qi)); });
    var cnt = {in: 0, soon: 0, order: 0}; scope.forEach(function (d) { cnt[d.st || (d.order ? 'order' : 'in')]++; });
    var av = document.getElementById('avail');
    ['in', 'soon', 'order'].forEach(function (k) { var b = av.querySelector('[data-av=' + k + ']'); if (b) { b.querySelector('span').textContent = cnt[k]; b.hidden = !cnt[k] && k === 'soon'; } });
    av.hidden = !!st.model;
    var act = document.querySelector('#side .side-model.active');
    if (act) { var sb = document.getElementById('side'); sb.scrollTop = act.offsetTop - sb.clientHeight / 2; }
    try {
      var u = new URL(location.href); ['q', 'brand', 'model'].forEach(function (k) { u.searchParams.delete(k); });
      if (st.model) u.searchParams.set('model', st.model); else if (st.brand) u.searchParams.set('brand', st.brand);
      if (st.q) u.searchParams.set('q', st.q);
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    } catch (e) {}
  }

  var side = document.getElementById('side'), backdrop = document.getElementById('side-backdrop');
  function sideOpen(on) { side.classList.toggle('open', on); backdrop.classList.toggle('open', on); }
  document.querySelector('.side-open').addEventListener('click', function () { sideOpen(true); });
  document.querySelector('.side-close').addEventListener('click', function () { sideOpen(false); });
  backdrop.addEventListener('click', function () { sideOpen(false); });
  side.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-brand]');
    if (b) {
      st.brand = b.dataset.brand; st.model = b.dataset.model; if (st.model) st.av = '';
      gtag('event', 'select_model', { brand: st.brand, model: st.model });
      render(); sideOpen(false);
      if (window.innerWidth < 900) document.getElementById('catalog').scrollIntoView();
      return;
    }
    var sm = e.target.closest('summary');
    if (sm) {
      e.preventDefault();
      var d = sm.parentElement;
      if (d.open && st.brand === d.dataset.brand && !st.model) { d.open = false; return; }
      st.brand = d.dataset.brand; st.model = ''; render(); d.open = true;
    }
  });

  var q2 = document.getElementById('q2'), q = document.getElementById('q');
  q2.value = st.q;
  var timer;
  q2.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(function () { st.q = q2.value; render(); }, 120); });
  document.getElementById('sort').addEventListener('change', function (e) { st.sort = e.target.value; render(); });
  document.getElementById('avail').addEventListener('click', function (e) { var b = e.target.closest('.chip'); if (b) { st.av = b.dataset.av; render(); } });
  document.getElementById('sides').addEventListener('click', function (e) { var b = e.target.closest('.chip'); if (b) { st.side = b.dataset.side; render(); } });
  function go() {
    st.q = q2.value = q.value; render();
    gtag('event', 'search', { search_term: q.value });
    document.getElementById('catalog').scrollIntoView();
  }
  document.getElementById('finder-go').addEventListener('click', go);
  q.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
  render(); if (st.q || st.brand || st.model) document.getElementById('catalog').scrollIntoView();
})();
