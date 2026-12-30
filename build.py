#!/usr/bin/env python3
"""AutoBeam static site generator.
Reads data/olx_raw.json (exported from OLX shop) and writes the site into ./site
Run:  python3 build.py
"""
import collections, os, json, re, html, shutil, datetime, sys
from pathlib import Path

ROOT = Path(__file__).parent
SRC = ROOT / "src"
OUT = Path(os.environ.get("AB_OUT", ROOT / "site"))
CFG = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
try:   # on the server: today's rate (monobank sell + 0.30) for prices in the static HTML
    _r = json.loads(Path(os.environ.get("AB_RATE", "/nonexistent")).read_text())["rate"]
    if 20 < _r < 200: CFG["rate_fallback"] = _r
except Exception:
    pass

MODELS = {k: v for k, v in json.loads((ROOT / "data" / "models.json").read_text(encoding="utf-8")).items() if not k.startswith("_")}
ALIASES = json.loads((ROOT / "data" / "aliases.json").read_text(encoding="utf-8"))
def mslug(brand, name):
    n = name[len(brand):] if name.lower().startswith(brand.lower()) else name
    return re.sub(r"[^a-z0-9]+", "-", (brand + " " + n).lower()).strip("-")
BRANDS = sorted(MODELS, key=len, reverse=True) + ["Land Rover", "Mercedes", "Volkswagen", "Chevrolet", "Infiniti", "Hyundai", "Toyota", "Nissan",
          "Subaru", "Lexus", "Mazda", "Honda", "Acura", "Audi", "Jeep", "Ford", "Kia"]

def esc(s): return html.escape(str(s), quote=True)

def img(pid, size="800x600"):
    return f"https://ireland.apollo.olxcdn.com/v1/files/{pid}/image;s={size};q=80"

def usd(p): return round(p / CFG["olx_rate"])          # OLX shows USD prices converted at this rate
def sp(n): return f"{n:,}".replace(",", " ")
def uah(u): return int(-(-round(u * CFG["rate_fallback"], 2) // 50) * 50)   # always round UP to 50 UAH (owner 06.12)
def price_html(u):
    """Price block; UAH is the legal price (refreshed in the browser from /rate.json), USD optional."""
    s = f'<b class="uah">{sp(uah(u))} грн</b>'
    if CFG.get("show_usd"): s += f' <small class="usd">${sp(u)}</small>'
    return s

def parse(row):
    oid, title, price, pn, state, ptype, olx_slug, photos = row
    t = title.lower()
    brand = next((b for b in BRANDS if b.lower() in t), "Інше")
    if t.startswith("скло"): kind = "Скло фари"
    elif "корпус" in t: kind = "Корпус фари"
    elif "ліхтар" in t: kind = "Ліхтар"
    elif t.startswith("дхо") : kind = "ДХВ"
    else: kind = "Фара"
    left, right = ("ліва" in t or "ліве" in t or "лів" in t.split()), ("права" in t or "праве" in t or "правий" in t)
    side = "Ліва + права" if left and right else "Ліва" if left else "Права" if right else ""
    if "full led" in t: light = "Full LED"
    elif "bi-led" in t: light = "Bi-LED"
    elif "ксенон" in t or "xenon" in t: light = "Ксенон"
    elif "галоген" in t: light = "Галоген"
    elif "led" in t: light = "LED"
    else: light = ""
    years = re.search(r"(20\d\d)\s*[–-]\s*(20\d\d)|(20\d\d)\+|(20\d\d)", title)
    yrs = ""
    if years:
        yrs = f"{years.group(1)}–{years.group(2)}" if years.group(1) else (years.group(3) + "+" if years.group(3) else years.group(4))
    slug = re.sub(r"-ID[0-9A-Za-z]+\.html$", "", olx_slug)
    clean = re.sub(r"\s+", " ", title.replace("ОРИГІНАЛ", "").replace("оригінал", "")).strip(" ,")
    pns = [x for x in re.split(r"[,\s]+(?=[A-Z0-9P])", pn.strip()) if x] if pn else []
    model = ""
    for mname, rx, _ in MODELS.get(brand, []):
        if re.search(rx, title, re.I):
            model = mslug(brand, mname); break
    return dict(model=model, id=oid, title=title, name=clean, price=usd(price), price_txt="",
                pn=pn, state=state, type=ptype or "Оригінал", brand=brand, kind=kind, side=side,
                light=light, years=yrs, slug=slug, olx=f"https://www.olx.ua/d/uk/obyavlenie/{olx_slug}",
                photos=photos.split(","))

def contact_buttons(ctx, cls="", part=""):
    c = CFG
    req = (f'\n  <button class="btn btn-req" type="button" data-req="{ctx}" data-part="{esc(part)}"><svg><use href="#i-box"/></svg>Залишити заявку</button>' if part else "")
    return f'''<div class="cta-row {cls}">{req}
  <a class="btn btn-tg" href="{c['telegram']}" target="_blank" rel="noopener" data-track="telegram" data-ctx="{ctx}"><svg><use href="#i-tg"/></svg>Telegram</a>
  <a class="btn btn-viber" href="{c['viber']}" data-track="viber" data-ctx="{ctx}"><svg><use href="#i-viber"/></svg>Viber</a>
  <a class="btn btn-call" href="tel:{c['phone_intl']}" data-track="call" data-ctx="{ctx}"><svg><use href="#i-phone"/></svg>{c['phone_display']}</a>
</div>'''

VER = datetime.datetime.now().strftime("%y%m%d%H%M")
TR = dict(zip("абвгґдеєжзиіїйклмнопрстуфхцчшщьюя", ["a","b","v","h","g","d","e","ie","zh","z","y","i","i","i","k","l","m","n","o","p","r","s","t","u","f","kh","ts","ch","sh","shch","","iu","ia"]))
LATIN = {"галоген": "halogen", "ксенон": "xenon", "аналог": "analog", "дхв": "drl", "дхо": "drl"}
OLD_LATIN = {"halogen": "halohen", "xenon": "ksenon", "analog": "analoh"}   # як писались адреси до 09.12 — для переадресації

def slugify(t):
    t = t.lower()
    for ua, en in LATIN.items(): t = t.replace(ua, en)   # власник 09.12: технічні слова в адресах — як латиницею (halogen, не halohen)
    t = "".join(TR.get(ch, ch) for ch in t)
    return re.sub(r"[^a-z0-9]+", "-", t).strip("-")

def load_orders():
    """On-order variants = rows of the stock DB (all ever-bought variants, exact side) that are not on sale now.
    A variant is skipped if the same model/years/trim is in stock for the same side (or as a pair)."""
    rows = json.loads((ROOT / "data" / "db_initial.json").read_text(encoding="utf-8"))
    rows = [r for r in rows if r["key"] and r["brand"] in MODELS and r["mname"]]
    norm = lambda r: (r["brand"], r["mname"], r["kind"], r["years"], re.sub(r"[^a-z0-9а-яії]+", "", r["trim"].lower()))
    stock = {}
    for r in rows:
        if r["olx"]: stock.setdefault(norm(r), set()).add(r["side"])
    PAIR = "Пара (ліва + права)"
    out, seen = [], set()
    for r in rows:
        if r["olx"]: continue
        have = stock.get(norm(r), set())
        if r["side"] in have or PAIR in have or (r["side"] == PAIR and {"Ліва", "Права"} <= have): continue
        k = norm(r) + (r["side"],)
        if k in seen: continue
        seen.add(k)
        side_txt = {"Ліва": "ліва", "Права": "права", PAIR: "ліва / права", "Центральна": "центральна"}.get(r["side"], "")
        model_txt = r["mname"] if r["mname"].startswith(r["brand"]) else r["brand"] + " " + r["mname"]
        name = re.sub(r"\s+", " ", f'{r["kind"]} {side_txt} {model_txt} {r["body"]} {r["years"]} {r["trim"]}').strip()
        out.append(dict(order=1, id="o" + str(len(out)), name=name, brand=r["brand"], mname=r["mname"], model=mslug(r["brand"], r["mname"]),
                        kind=r["kind"], side=r["side"], light=r["trim"], years=r["years"], trim=r["trim"] or "—",
                        slug="pid-zamovlennia-" + slugify(name), price=0, pn="", type="Оригінал"))
    return out

def _bnav(b):
    cy = next((x for x in ALIASES["brands"].get(b, []) if re.search(r"[а-яіїє]", x)), "")
    return f'<a href="/fary/{re.sub(r"[^a-z0-9]+", "-", b.lower()).strip("-")}/">Фари {html.escape(b)}{(" (" + html.escape(cy.capitalize()) + ")") if cy else ""}</a>'
BRAND_NAV = " ".join(_bnav(b) for b in sorted(MODELS))


def page(tpl_name, **kw):
    tpl = (SRC / tpl_name).read_text(encoding="utf-8")
    shell = (SRC / "_shell.html").read_text(encoding="utf-8")
    body = tpl
    for k, v in kw.items():
        body = body.replace("{{" + k + "}}", str(v))
    out = shell.replace("{{body}}", body).replace("{{brand_nav}}", BRAND_NAV)
    for a in ("style.css", "app.js", "config.js", "catalog.js"):
        out = out.replace(f"assets/{a}\"", f"assets/{a}?v={VER}\"")
    for k, v in {**CFG, **kw}.items():
        out = out.replace("{{" + k + "}}", str(v))
    return out.replace("{{head_extra}}", "")

MEDIA_DIR = Path(os.environ.get("AB_MEDIA", Path.home() / "autobeam.com.ua/www/media"))

def pimg(u, size="800x600"):
    """Photo URL in the wanted size. OLX CDN resizes on the fly; own /media files have an optional *_400.jpg thumbnail."""
    if "olxcdn.com" in u: return re.sub(r";s=\d+x\d+(;q=\d+)?", "", u) + f";s={size};q=80"
    if u.startswith("/media/") and int(size.split("x")[0]) <= 400:
        small = re.sub(r"\.(jpe?g|png|webp)$", r"_400.jpg", u)
        if small != u and (MEDIA_DIR / small[len("/media/"):]).exists(): return small
    return u

def aimg(u, size="1200x900"):
    """Absolute photo URL (for og:image, JSON-LD, feeds)."""
    p = pimg(u, size)
    return p if p.startswith("http") else CFG["site_url"] + p

ST_LABEL = {"in": "В наявності", "soon": "Незабаром у наявності", "order": "Під замовлення"}

REDIRECTS = []   # (old pair slug, new slug) — pair pages replaced by single-side cards
HIDDEN = []      # (slug, model slug) — cards hidden because nothing is in stock / on the way (owner 02.12.2026)
PAIR_REPORT = []

def pn_side(brand, num):
    """'L' / 'R' / None from a part number, by the maker's numbering rules (see headlights-reference)."""
    n = re.sub(r"[^0-9A-Z]", "", (num or "").upper())
    n = n[1:] if re.match(r"^P\d{8}", n) else n
    if brand in ("Toyota", "Lexus"):
        if n[:5] in ("81110", "81130", "81140", "81145"): return "R"
        if n[:5] in ("81150", "81170", "81160", "81070", "81185"): return "L"
    elif brand in ("Honda", "Acura"):
        if n.startswith("33100"): return "R"
        if n.startswith("33150"): return "L"
    elif brand in ("Hyundai", "Kia"):
        if n.startswith("92101"): return "L"
        if n.startswith("92102"): return "R"
    elif brand in ("Nissan", "Infiniti"):
        if n.startswith("26010") or n.startswith("26120"): return "R"
        if n.startswith("26060") or n.startswith("26125"): return "L"
    elif brand in ("Volkswagen", "Audi"):
        m = re.search(r"941(\d{3})", n)
        if m: return "L" if int(m.group(1)) % 2 else "R"
    elif brand in ("Ford", "Land Rover"):
        if re.search(r"13(W029|E014|404)", n) or re.search(r"^PR3B13005", n): return "R"   # Mustang S650: 13005 = R, 13006 = L (owner)
        if re.search(r"13(W030|E015|405)", n) or re.search(r"^PR3B13006", n): return "L"
    elif brand in ("Jeep", "Dodge", "Chrysler"):
        m = re.match(r"^(\d{8})", n)
        if m: return "L" if int(m.group(1)) % 2 else "R"
    elif brand == "Mazda":
        if re.search(r"51(030|031|0K0)", n): return "R"
        if re.search(r"51(040|041|0L0)", n): return "L"
    elif brand == "Subaru":
        m = re.match(r"^\d{5}[A-Z]{2}(\d{2})", n)
        if m: return "L" if int(m.group(1)) % 2 else "R"
    elif brand == "Mercedes":
        m = re.match(r"^A?\d{9}(\d)", n)
        if m: return "L" if int(m.group(1)) % 2 else "R"
    return None

GENDER = {"Ліхтар": "m", "Повторювач": "m", "Корпус фари": "m", "Скло фари": "n"}   # Фара, ДХВ: feminine (default)
SIDE_FORMS = {"m": {"Ліва": "Лівий", "Права": "Правий", "Пара": "Лівий / правий"},
              "n": {"Ліва": "Ліве", "Права": "Праве", "Пара": "Ліве / праве"},
              "f": {"Ліва": "Ліва", "Права": "Права", "Пара": "Ліва / права"}}

def side_label(kind, side):
    """Side as shown to people, in the right gender: ліхтар лівий, скло ліве, фара ліва."""
    forms = SIDE_FORMS[GENDER.get(kind, "f")]
    key = "Пара" if (side or "").startswith("Пара") else side
    return forms.get(key, side or "")

def gender_name(it):
    """Fix the side word in the display name (the slug stays as it was, so links do not change)."""
    g = GENDER.get(it["kind"])
    if not g: return it["name"]
    f = SIDE_FORMS[g]
    n = it["name"].replace("ліва / права", f["Пара"].lower(), 1)
    n = re.sub(r"(?<=^" + re.escape(it["kind"]) + r" )ліва\b", f["Ліва"].lower(), n)
    n = re.sub(r"(?<=^" + re.escape(it["kind"]) + r" )права\b", f["Права"].lower(), n)
    return n


def nkey(k):
    """Accounting names are matched loosely: double spaces, "_" and case do not matter (owner types them by hand)."""
    return re.sub(r"\s+", " ", (k or "").replace("_", " ")).strip().lower()

def pair_key(k):
    """'X LH' / 'X RH' -> 'x lh + rh' (the same headlight bought as a pair)."""
    k = nkey(k)
    return re.sub(r"\b(lh|rh)\b(?!.*\b(lh|rh)\b)", "lh + rh", k, count=1) if re.search(r"\b(lh|rh)\b", k) and "lh + rh" not in k else ""

def side_stock(stock, k):
    """Stock of one side: single-side rows + rows where the pair is still complete (1 pair = 1 left + 1 right)."""
    rows = [stock.get(nkey(k)), stock.get(pair_key(k))]
    rows = [r for r in rows if r]
    return [sum(int(r[i]) for r in rows) for i in range(3)] if rows else None

def split_pairs(items, stock, seen):
    """Site shows single-side cards only (owner, 19.11). A pair card is replaced by its left/right singles:
    an existing single card with that side's number is used; otherwise a card is generated from the pair
    (that side's number, the pair's photos). Pairs stay in the admin DB and on OLX."""
    nrm = lambda x: re.sub(r"[^0-9A-Z]", "", (x or "").upper()).lstrip("P") if re.match(r"^P\d{8}", re.sub(r"[^0-9A-Z]", "", (x or "").upper())) else re.sub(r"[^0-9A-Z]", "", (x or "").upper())
    singles = [i for i in items if not i["side"].startswith("Пара")]
    out, redirects = list(singles), []
    for it in items:
        if not it["side"].startswith("Пара"): continue
        nums = [x for x in [it["pn"]] + list(it["pn_alt"]) if x]
        by = {"L": [], "R": []}
        for x in nums:
            sd = pn_side(it["brand"], x)
            if sd and nrm(x) not in [nrm(y) for y in by[sd]]: by[sd].append(x)
        if not by["L"] or not by["R"]:
            out.append(it); PAIR_REPORT.append(f'{it["id"]}: сторону номерів не визначено ({", ".join(nums) or "без номера"}) — лишається парою')
            continue
        target = None
        for sd, label in (("L", "Ліва"), ("R", "Права")):
            want = {nrm(x) for x in by[sd]}
            ex = next((s for s in singles if s["brand"] == it["brand"] and s["model"] == it["model"] and s["kind"] == it["kind"]
                       and want & {nrm(y) for y in [s["pn"]] + list(s["pn_alt"])}), None)
            if ex:
                if not ex["photos"] and it["photos"]: ex["photos"] = list(it["photos"])   # pair photos fit the single side too (owner)
                if ex["st"] == "order" and it["st"] != "order" and not ex.get("status_manual_set"): ex["st"] = it["st"]
                PAIR_REPORT.append(f'{it["id"]} {label.lower()}: вже є {ex["id"]}')
                target = target or ex
                continue
            v = dict(it)
            v["id"] = f'{it["id"]}-{sd}'
            v["side"] = label
            v["pn"], v["pn_alt"] = by[sd][0], by[sd][1:]
            v["avto_code"] = ""   # the pair's avto.pro code may hold the other side's number
            v["name"] = it["name"].replace("ліва / права", label.lower(), 1)
            slug = slugify(v["name"])
            if slug in seen: slug += "-" + v["id"].lower()
            seen.add(slug); v["slug"] = slug
            k = nkey(it.get("key"))
            sk = re.sub(r"\brh\b", "lh", k.replace("lh + rh", "lh")) if sd == "L" else re.sub(r"\blh\b", "rh", k.replace("lh + rh", "rh"))
            q = side_stock(stock, sk) if stock else None
            if not it.get("status_manual_set"):
                v["st"] = ("in" if q[0] > 0 else "soon" if q[1] + q[2] > 0 else "order") if q else ("order" if stock else it["st"])
                v["qty"] = q[0] if q else 0
            v["pair_of"] = it["id"]
            out.append(v); target = target or v
            PAIR_REPORT.append(f'{it["id"]} {label.lower()}: створено {v["id"]} ({v["pn"]})')
        if target: redirects.append((it["slug"], target["slug"]))
    return out, redirects

def load_db():
    """Cards from the admin DB (server) or data/products.json (local) + stock from accounting."""
    import sqlite3, os
    dbf = Path(os.environ.get("AB_DB", Path.home() / "autobeam_data/products.sqlite"))
    if dbf.exists():
        con = sqlite3.connect(str(dbf))
        rows = [json.loads(r[0]) for r in con.execute("SELECT data FROM products ORDER BY id")]
    else:
        rows = json.loads((ROOT / "data" / "products.json").read_text(encoding="utf-8"))
    sf = Path(os.environ.get("AB_STOCK", Path.home() / "autobeam_data/stock.json"))
    raw = json.loads(sf.read_text(encoding="utf-8")) if sf.exists() else {}
    stock = {}
    for k, v in raw.items():   # same name typed with different spaces -> one position
        o = stock.setdefault(nkey(k), [0, 0, 0])
        for i in range(3): o[i] += int(v[i])
    SIDE_TXT = {"Ліва": "ліва", "Права": "права", "Пара (ліва + права)": "ліва / права", "Центральна": "центральна"}
    items, seen = [], set()
    for p in rows:
        if p.get("archived") or not p.get("show") or p.get("status_manual") == "Приховати": continue
        if not p.get("brand"): continue
        sm = p.get("status_manual") or ""
        s = side_stock(stock, p.get("key")) if p.get("key") else None
        if (p.get("side") or "").startswith("Пара") and stock and p.get("key"):
            # pair card: in stock if at least one side is (owner, 19.11) — DATA may hold "X LH + RH", "X LH", "X RH"
            k = nkey(p["key"])
            ks = {k, k.replace("lh + rh", "lh"), k.replace("lh + rh", "rh"), re.sub(r"\blh\b", "rh", k), re.sub(r"\brh\b", "lh", k)}
            hits = [stock[x] for x in ks if x in stock]
            s = [sum(int(h[i]) for h in hits) for i in range(3)] if hits else None
        if sm: st = {"В наявності": "in", "Незабаром у наявності": "soon"}.get(sm, "order")
        elif not stock: st = "in" if p.get("olx_active") else "order"          # stock feed not connected yet
        elif s and int(s[0]) > 0: st = "in"
        elif s and int(s[1]) + int(s[2]) > 0: st = "soon"
        else: st = "order"
        model_txt = p["model"] if p.get("model", "").startswith(p["brand"]) else f'{p["brand"]} {p.get("model", "")}'
        name = re.sub(r"\s+", " ", f'{p["kind"]} {SIDE_TXT.get(p.get("side"), "")} {model_txt} {p.get("body", "")} {p.get("years", "")} {p.get("trim", "")}').strip()
        if p.get("original") == "Аналог":
            name += " — аналог" + (" " + p["avto_maker"] if p.get("avto_maker") else "")
        slug = slugify(name) if st != "order" or p.get("photos") else "pid-zamovlennia-" + slugify(name)
        if slug in seen: slug += "-" + p["id"].lower()
        seen.add(slug)
        price = p.get("price") or 0
        uah_fixed = int(price) if p.get("currency") == "UAH" and price else 0
        items.append(dict(id=p["id"], name=name, title=p.get("title", ""), price=(0 if uah_fixed else int(price or 0)), uah=uah_fixed,
                          pn=p.get("pn", ""), pn_alt=p.get("pn_alt", []), brand=p["brand"], mname=p.get("model", ""),
                          model=mslug(p["brand"], p.get("model", "")) if p.get("model") else "", kind=p["kind"], side=p.get("side", ""),
                          light=p.get("trim", ""), trim=p.get("trim", "") or "—", years=p.get("years", ""), type=p.get("original", "Оригінал"),
                          state=p.get("state", "Вживане"), slug=slug, photos=p.get("photos", []), short=p.get("short", ""),
                          olx=(f'https://www.olx.ua/d/{p["olx_id"]}/' if p.get("olx_id") and p.get("olx_active") else ""), st=st,
                          avto_maker=p.get("avto_maker", ""), avto_code=p.get("avto_code", ""), qty=(int(s[0]) if s else 0), key=p.get("key") or "", status_manual_set=bool(sm)))
    items, REDIRECTS[:] = split_pairs(items, stock, seen)
    for it in items:
        it["name"] = gender_name(it)
        it["sl"] = side_label(it["kind"], it["side"])
    # власник 02.12.2026: на сайті лише те, що є (склад / ремонт / в дорозі); продане й «під замовлення» поки приховуємо.
    # Повернути показ: "show_order": true у config.json.
    if stock and not CFG.get("show_order"):
        HIDDEN[:] = [(i["slug"], i.get("model") or "") for i in items if i["st"] == "order"]
        items = [i for i in items if i["st"] != "order"]
    order_rank = {"in": 0, "soon": 1, "order": 2}
    items.sort(key=lambda x: (order_rank[x["st"]], 0 if x["photos"] else 1, x["brand"], x["name"]))
    return [i for i in items if i["photos"]], [i for i in items if not i["photos"]], bool(stock)

def pprice(it):
    if it.get("uah"): return f'<b class="uah">{sp(it["uah"])} грн</b>'
    if not it["price"]: return '<b class="uah">Ціна за запитом</b>'
    return price_html(it["price"])

MAKER = {"Toyota": "TOYOTA", "Lexus": "TOYOTA", "Volkswagen": "VAG", "Audi": "VAG", "Jeep": "CHRYSLER", "Dodge": "CHRYSLER",
         "Kia": "HYUNDAI", "Hyundai": "HYUNDAI", "Nissan": "NISSAN", "Infiniti": "NISSAN", "Honda": "HONDA", "Acura": "HONDA",
         "Land Rover": "LAND ROVER", "Mazda": "MAZDA", "Ford": "FORD", "Subaru": "SUBARU", "Mercedes": "MERCEDES-BENZ",
         "Tesla": "TESLA", "Chevrolet": "GENERAL MOTORS"}

def describe(it):
    """Product description from card data: plain text paragraphs (for the page) — natural wording, model aliases once."""
    m = it["mname"] or ""
    full = m if m.lower().startswith(it["brand"].lower()) else f'{it["brand"]} {m}'.strip()
    kind = it["kind"]
    masc = kind == "Ліхтар"
    side = {"Ліва": "лівий (з боку водія)" if masc else "ліва (з боку водія)", "Права": "правий (з боку пасажира)" if masc else "права (з боку пасажира)",
            "Пара (ліва + права)": "ліва або права (є обидві сторони)", "Центральна": "центральна"}.get(it["side"], "")
    kind_l = {"Фара": "Фара", "Ліхтар": "Задній ліхтар", "ДХВ": "Денні ходові вогні (ДХВ)"}.get(kind, kind)
    light = it["light"] if it["light"] and it["light"] != "—" else ""
    p1 = f'{kind_l} {side} для {full}' + (f' {it["years"]}' if it["years"] else "") + (f', {light}' if light else "") + "."
    if it["type"] == "Аналог":
        p1 += f' Це аналог {it["avto_maker"] or ""} (не оригінал) для авто з ринку США' + (f', відповідник оригіналу {", ".join(it["pn_alt"][:3])}' if it["pn_alt"] else "") + "."
    elif it["type"] == "Нова деталь":   # скло / корпус / маска фари: нова, не оригінал (слово «аналог» лякає — власник 08.12)
        p1 += " Нова деталь."
    else:
        p1 += " Оригінал з авто для ринку США."
    g = "m" if masc else ("pl" if kind == "ДХВ" else "f")
    if it["type"] != "Нова деталь": p1 += " Стан: " + ({"m": "новий.", "f": "нова.", "pl": "нові."}[g] if it["state"] == "Нове" else {"m": "вживаний, перевірений перед продажем.", "f": "вживана, перевірена перед продажем.", "pl": "вживані, перевірені перед продажем."}[g])
    nums = [it["pn"]] + [x for x in it["pn_alt"] if x != it["pn"]] if it["pn"] else []
    if it["type"] == "Аналог" and nums:
        p2 = f'Номер {it["avto_maker"] or "аналога"}: {nums[0]}. '
    else:
        p2 = (f'Парт-номер: {nums[0]}' + (f' (також {", ".join(nums[1:4])})' if len(nums) > 1 else "") + ". ") if nums else ""
    p2 += "Звірте номер з етикеткою на корпусі або надішліть нам VIN — перевіримо сумісність до оплати."
    p3 = ("Ціна вказана за одну фару; якщо потрібна пара — повідомте, підготуємо обидві. " if it["side"].startswith("Пара") else "") + "Гарантія 14 днів на перевірку працездатності. Відправка Новою поштою по Україні, з наявності — в день замовлення."
    if kind in ("Скло фари", "Корпус фари", "Маска фари"):   # нова деталь для ремонту фари — свій текст (власник 08.12)
        sd = {"Скло фари": ("ліве", "праве"), "Корпус фари": ("лівий", "правий"), "Маска фари": ("ліва", "права")}[kind]
        side_t = {"Ліва": sd[0] + " (з боку водія)", "Права": sd[1] + " (з боку пасажира)"}.get(it["side"], "")
        what = {"Скло фари": "тріснутого чи пошкодженого скла", "Корпус фари": "пошкодженого корпусу", "Маска фари": "пошкодженої маски"}[kind]
        p1 = f'{kind} {side_t} для {full}' + (f' {it["years"]}' if it["years"] else "") + " (авто з ринку США). Нова деталь — ставиться на фару замість " + what + "."
        p2 = "Не впевнені, чи підійде? Надішліть фото своєї фари або VIN — перевіримо до оплати."
        p3 = f"Ціна за 1 шт. Є {sd[0]} і {sd[1]}. Відправка Новою поштою по Україні в день замовлення."
    aka = list(dict.fromkeys(ALIASES["brands"].get(it["brand"], [])[:1] + ALIASES["models"].get(it["brand"] + "|" + m, [])[:3]))
    kw = ALIASES["kinds"].get(kind, [kind.lower()])
    alt = []
    if m:
        bc = ALIASES["brands"].get(it["brand"], [""])[0]
        alt = [f'{kw[0]} {m}', f'{kw[2] if len(kw) > 2 else kw[0]} {full}'] + [f'{kw[0]} {a}' for a in aka[1:]] + \
              ([f'{kw[0]} {bc} {aka[1]}'] if bc and len(aka) > 1 else []) + ([f'{kw[-3]} {full}'] if len(kw) > 3 else [])
    if m and kind in ("Скло фари", "Корпус фари", "Маска фари"):
        # деталь для ремонту фари: люди шукають укр / рос / англ — усі три мови в одному рядку (власник 22.12)
        cyr = lambda x: re.search(r"[а-яіїєё]", x or "")
        ua_kw = [w for w in kw if cyr(w) and not re.search(r"[ыэё]", w)]
        ru_kw = [w for w in kw if cyr(w) and re.search(r"[ыэё]", w)] or ua_kw
        en_kw = [w for w in kw if not cyr(w)] or [kind]
        bc = next((x for x in ALIASES["brands"].get(it["brand"], []) if cyr(x)), "")
        mal = [x for x in ALIASES["models"].get(it["brand"] + "|" + m, []) if cyr(x)]
        ua_m = next((x for x in mal if not re.search(r"[ыэё]", x)), "")
        ru_m = next((x for x in mal if re.search(r"[ыэё]", x)), ua_m)
        cyr_full = lambda mm: " ".join((w.upper() if re.search(r"\d", w) else w.capitalize()) for w in (bc + " " + mm).split()) if bc and mm else ""
        g = {"Корпус фари": 0, "Скло фари": 1, "Маска фари": 2}[kind]
        sides = {"Ліва": (("лівий", "ліве", "ліва"), ("левый", "левое", "левая"), "left"),
                 "Права": (("правий", "праве", "права"), ("правый", "правое", "правая"), "right")}.get(it["side"])
        yrs = it["years"].replace("–", "-") if it["years"] else ""
        alt = [f"{ua_kw[0]} {full}", f"{ua_kw[0]} {cyr_full(ua_m)}", f"{ru_kw[0]} {full}", f"{ru_kw[0]} {cyr_full(ru_m)}",
               f"{ua_kw[0]} {m} {yrs}", f"{ru_kw[0]} {m} {yrs}"]
        if sides:
            alt += [f"{sides[0][g]} {ua_kw[0]} {full}", f"{sides[1][g]} {ru_kw[0]} {full}", f"{full} {sides[2]} {en_kw[0]}"]
        alt += [f"{full} {en_kw[0]}", f"{m} {en_kw[1] if len(en_kw) > 1 else en_kw[0]}", f"{full} {yrs} {en_kw[0]}"]
        alt = [re.sub(r"\s+", " ", x).strip() for x in alt if x.split()[-1] and not x.endswith(" ")]
    p4 = ("Також шукають як: " + ", ".join(dict.fromkeys(alt)) + ".") if alt else ""
    return [x for x in (p1, p2, p3, p4) if x]


def feed_photos(urls):
    """Photo links for avto.pro: only our own .jpg files (avto.pro needs a file extension and splits cells on ';' and ',').
    OLX CDN links are skipped — tools/mirror_photos.py --yes moves them to www/media/<id>/."""
    out = [CFG["site_url"] + u for u in urls if u.startswith("/media/") and u.lower().endswith(".jpg")]
    return out[:5]


def write_feeds(all_items):
    """avto.pro price list (auto-update by URL): Виробник; Код; Ціна; Кількість; Опис; Б/У; Фото.
    In stock -> real quantity; soon (on the way / repair) -> 1 with a note, like before. Prices in USD."""
    import csv, io
    tok = CFG.get("feed_token")
    if not tok: return
    (OUT / "feeds").mkdir(exist_ok=True)
    buf = io.StringIO(); w = csv.writer(buf, delimiter=";")
    w.writerow(["Производитель", "Код", "Цена", "Количество", "Описание", "Б/У", "Реставрация", "Фото"])   # same column order as the current avto.pro mapping (Фото = 8/H)
    seen = set()
    for it in all_items:
        code = it.get("avto_code") or it["pn"]
        if it["st"] not in ("in", "soon") or not code or not (it["price"] or it["uah"]): continue
        key = re.sub(r"[^0-9A-Z]", "", code.upper())
        if key in seen: continue
        seen.add(key)
        price = it["price"] or round(it["uah"] / CFG["rate_fallback"])
        desc = it["short"] or f'{"ОРИГІНАЛ " if it["type"] == "Оригінал" else ""}{it["name"]} США. {"Нове" if it["state"] == "Нове" else "Б/У"}. Номер запчастини: {it["pn"]}. Ціна за 1 шт.'
        if it["st"] == "soon" and "уточнюйте" not in desc: desc += " В дорозі. Термін постачання уточнюйте."
        photos = ",".join(feed_photos(it["photos"]))
        w.writerow([it.get("avto_maker") or MAKER.get(it["brand"], it["brand"].upper()), code, price,
                    max(1, it.get("qty") or 1), desc, "+" if it["state"] != "Нове" else "", "", photos])
    (OUT / "feeds" / f"avtopro-{tok}.csv").write_text("\ufeff" + buf.getvalue(), encoding="utf-8")
    (OUT / "feeds" / "index.html").write_text("", encoding="utf-8")

    # Google Merchant Center feed (RSS 2.0 + g: namespace): only in-stock cards with a price, prices as on the page
    from xml.sax.saxutils import escape as xe
    rows = []
    for it in all_items:
        if it["st"] != "in" or not (it["price"] or it["uah"]) or not it.get("photos"): continue
        if not (it["pn"] or it.get("avto_code")): continue   # no part number anywhere -> no Google traffic (owner, 19.11)
        price = it["uah"] or uah(it["price"])
        imgs = [aimg(u) for u in it["photos"][:11]]
        desc = it["short"] or " ".join(describe(it)[:3])
        g = [("g:id", it["id"]), ("g:title", it["name"][:150]), ("g:description", desc[:5000]),
             ("g:link", f'{CFG["site_url"]}/fary/{it["slug"]}.html'), ("g:image_link", imgs[0]),
             *[("g:additional_image_link", u) for u in imgs[1:]],
             ("g:availability", "in_stock"), ("g:price", f"{price} UAH"),
             ("g:condition", "new" if it["state"] == "Нове" else "used"), ("g:brand", it["avto_maker"] if it["type"] == "Аналог" and it["avto_maker"] else it["brand"]),
             ("g:product_type", f'{it["kind"]} > {it["brand"]}')]
        if it["pn"]: g.append(("g:mpn", it["pn"]))
        else: g.append(("g:identifier_exists", "no"))
        rows.append("<item>" + "".join(f"<{k}>{xe(str(v))}</{k}>" for k, v in g) + "</item>")
    (OUT / "feeds" / "google-merchant.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel>'
        f'<title>AutoBeam</title><link>{CFG["site_url"]}</link><description>Оригінальні фари зі США</description>\n'
        + "\n".join(rows) + "\n</channel></rss>\n", encoding="utf-8")

def bslug(brand):
    return re.sub(r"[^a-z0-9]+", "-", brand.lower()).strip("-")


def model_url(model_slug, base="/"):
    return f"{base}fary/{model_slug}/"


LAT2CYR_BRAND = {}  # filled from aliases (first Cyrillic alias), used for footer names


def _years_list(yrs):
    m = re.match(r"(\d{4})\D+(\d{4})", yrs or "")
    if m:
        a, b = int(m.group(1)), int(m.group(2))
        if 0 <= b - a <= 12: return [str(y) for y in range(a, b + 1)]
    m = re.match(r"(\d{4})", yrs or "")
    return [m.group(1)] if m else []


def query_variants(brand, mname, yrs, lst, limit=200):
    """How people actually type it: ukr/rus/eng/translit/slang, with kind, side, USA, years, part numbers.
    Several groups merged round-robin so every kind of variant gets in under the limit."""
    lat_b = [brand.lower()]
    cyr_b = [a for a in ALIASES["brands"].get(brand, []) if re.search(r"[а-яіїє]", a)]
    m_lat, m_cyr = [], []
    if mname:
        parts = [p.strip() for p in mname.split("/")]
        m_lat = list(dict.fromkeys([p.lower() for p in parts] + [p.lower().replace("-", "") for p in parts] + [p.lower().replace("-", " ") for p in parts]))
        for a in ALIASES["models"].get(brand + "|" + mname, []):
            (m_cyr if re.search(r"[а-яіїє]", a) else m_lat).append(a)
    main = m_lat[0] if m_lat else ""
    kinds = sorted({x.get("kind") for x in lst if x.get("kind")}, key=lambda k: (k != "Фара", k)) or ["Фара"]
    kw_ua = [ALIASES["kinds"].get(k, [k.lower()])[0] for k in kinds]
    kw_all = [w for k in kinds for w in ALIASES["kinds"].get(k, [k.lower()])]
    groups = []
    # 1) brand+model in every script pairing
    pairs = [(b, m) for b in cyr_b + lat_b for m in m_cyr + m_lat] if mname else [(b, "") for b in cyr_b + lat_b]
    groups.append([f"{kw_ua[0]} {b} {m}".strip() for b, m in pairs])
    # 2) kind words (ukr/rus/eng) with the main names
    base = [f"{lat_b[0]} {main}".strip()] + ([f"{cyr_b[0]} {m_cyr[0]}"] if cyr_b and m_cyr else []) + ([m_cyr[0]] if m_cyr else []) + ([main] if main else [])
    groups.append([f"{w} {n}" for n in base for w in kw_all])
    # 3) sides (grammatically matched pairs)
    sides = sorted({x.get("side") for x in lst if x.get("side") in ("Ліва", "Права")}) or ["Ліва", "Права"]
    SIDE_PH = {"Ліва": ["ліва фара", "фара ліва", "левая фара", "фара левая", "левую фару", "фара водійська", "фара водительская"],
               "Права": ["права фара", "фара права", "правая фара", "фара правая", "правую фару", "фара пасажирська", "фара пассажирская"]}
    SIDE_EN = {"Ліва": ["headlight left", "left headlight", "headlight lh", "headlight driver side"],
               "Права": ["headlight right", "right headlight", "headlight rh", "headlight passenger side"]}
    groups.append([f"{ph} {n}" for s in sides for ph in SIDE_PH[s] for n in base[:2]] + [f"{base[0]} {ph}" for s in sides for ph in SIDE_EN[s]])
    # 4) USA / original / used
    groups.append([f"фара {n} {t}" for n in base[:3] for t in ("сша", "usa", "американка", "американская", "американська", "з америки", "из америки",
                                                               "оригінал", "оригинал", "oem", "б/у", "бу", "вживана", "купити", "купить", "ціна", "цена")])
    # 5) years
    groups.append([f"фара {n} {y}" for y in _years_list(yrs) for n in base[:2]] + [f"{base[0]} {y} headlight" for y in _years_list(yrs)])
    # 6) part numbers as typed
    pnl = []
    for x in lst:
        for pn in [x.get("pn")] + list(x.get("pn_alt") or []):
            if pn and len(pn) >= 5: pnl += [pn, re.sub(r"[^0-9A-Za-z]", "", pn), re.sub(r"[^0-9A-Za-z]", " ", pn).strip()]
    groups.append(pnl)
    out, seen = [], set()
    its = [iter(dict.fromkeys(g)) for g in groups]
    while its and len(out) < limit:
        nxt = []
        for it in its:
            v = next(it, None)
            if v is None: continue
            nxt.append(it)
            v = re.sub(r"\s+", " ", v).strip()
            if v and v.lower() not in seen:
                seen.add(v.lower()); out.append(v)
        its = nxt
    return out[:limit]


def variants_block(title, phrases):
    if not phrases: return ""
    return (f'<details class="seo-q"><summary>{esc(title)}</summary><p class="muted small">' + esc(", ".join(phrases)) + "</p></details>")


def build_hubs(items, orders, card, ocard):
    """SEO / catalog hub pages: /fary/<brand>/ and /fary/<brand-model>/ — every model from data/models.json,
    with all cards (in stock → soon → on order), part-number table and generated intro. Returns URLs for the sitemap."""
    site = CFG["site_url"]
    urls = []
    by_model = collections.defaultdict(list)
    for it in items + orders:
        by_model[it.get("model")].append(it)
    order_rank = {"in": 0, "soon": 1, "order": 2}

    def st_of(x): return x.get("st") or ("order" if x.get("order") else "in")

    def crumbs(parts):
        html_ = " / ".join(f'<a href="{u}">{esc(t)}</a>' if u else f"<span>{esc(t)}</span>" for t, u in parts)
        ld = {"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
            {"@type": "ListItem", "position": n + 1, "name": t, **({"item": site + u} if u else {})} for n, (t, u) in enumerate(parts)]}
        return html_, ld

    def lights(lst):
        seen = []
        for x in lst:
            l = (x.get("light") or "").strip()
            if l and l != "—" and l.lower() not in (s.lower() for s in seen): seen.append(l)
        return seen

    def pn_table(lst):
        rows = []
        for x in sorted(lst, key=lambda x: (order_rank[st_of(x)], x.get("years") or "", x.get("sl") or x.get("side") or "")):
            if not x.get("pn"): continue
            alt = [a for a in (x.get("pn_alt") or []) if a and a != x["pn"]][:3]
            rows.append(f'<tr><td><a href="/fary/{x["slug"]}.html">{esc(x["pn"])}</a>{("<br><small class=muted>" + esc(", ".join(alt)) + "</small>") if alt else ""}</td>'
                        f'<td>{esc(x.get("sl") or x.get("side") or "")}</td><td>{esc(x.get("light") or "")}</td><td>{esc(x.get("years") or "")}</td>'
                        f'<td>{ST_LABEL[st_of(x)]}</td></tr>')
        if not rows: return ""
        return ('<h2>Парт-номери</h2><p class="muted small">Номер на етикетці корпусу фари — найточніший спосіб підбору. Не знайшли свій — напишіть нам, перевіримо за VIN.</p>'
                '<div class="tbl-wrap"><table class="specs pn-table"><tr><th>Парт-номер</th><th>Сторона</th><th>Виконання</th><th>Роки</th><th>Наявність</th></tr>'
                + "".join(rows) + "</table></div>")

    def sections(lst):
        out = []
        for st, title in (("in", "В наявності"), ("soon", "Незабаром у наявності"), ("order", "Під замовлення зі США")):
            grp = [x for x in lst if st_of(x) == st]
            if not grp: continue
            cards_ = "\n".join(ocard(x, "/") if x.get("order") or not x.get("photos") else card(x, "/") for x in grp)
            out.append(f'<h2>{title} <span class="muted">({len(grp)})</span></h2><div class="grid">{cards_}</div>')
        return "\n".join(out)

    def stats(lst):
        c = collections.Counter(st_of(x) for x in lst)
        parts = [f'<span class="stat stat-{k}"><b>{c[k]}</b> {ST_LABEL[k].lower()}</span>' for k in ("in", "soon", "order") if c[k]]
        return " ".join(parts)

    def aka(brand, mname=None):
        a = list(ALIASES["brands"].get(brand, []))
        if mname: a += ALIASES["models"].get(brand + "|" + mname, [])
        return a

    # ---- model pages
    brand_models = collections.defaultdict(list)
    for b in sorted(MODELS):
        for mname, rx, yrs in MODELS[b]:
            sl = mslug(b, mname)
            lst = sorted(by_model.get(sl, []), key=lambda x: (order_rank[st_of(x)], x.get("years") or ""))
            brand_models[b].append((mname, sl, yrs, lst))
            full = f"{b} {mname}"
            c_in = sum(st_of(x) == "in" for x in lst)
            lt = lights(lst)
            sides = sorted({(x.get("sl") or x.get("side") or "").lower() for x in lst if x.get("sl") or x.get("side")})
            pns = [x["pn"] for x in lst if x.get("pn")]
            intro = [f"Оригінальні фари {esc(full)} {esc(yrs)} американської версії (США) — б/в у робочому стані та після ремонту, з перевіркою перед відправкою."]
            if lst:
                intro.append(("Зараз <b>в наявності " + str(c_in) + " шт.</b>" if c_in else "Зараз в наявності немає — привеземо під замовлення зі США (~3 тижні)") +
                             (f"; варіанти: {esc(', '.join(lt))}" if lt else "") + (f"; сторони: {esc(', '.join(s for s in sides if s))}" if sides else "") + ".")
            else:
                intro.append("Привеземо під замовлення зі США: підберемо за VIN або парт-номером і назвемо ціну та термін (зазвичай ~3 тижні).")
            if any(x.get("type") == "Аналог" for x in lst):
                intro.append("Є також нові аналоги — вони чітко позначені «аналог» у назві й не видаються за оригінал.")
            intro.append("Гарантія 14 днів з моменту отримання на перевірку працездатності, відправка Новою поштою по всій Україні, працюємо офіційно (ФОП).")
            al = aka(b, mname)
            if al: intro.append(f'<span class="muted small">Також шукають як: {esc(", ".join(dict.fromkeys(al + [full.lower()])))}.</span>')
            parts = [("Головна", "/"), ("Каталог", "/#catalog"), (b, f"/fary/{bslug(b)}/"), (mname, None)]
            ch, ld_bc = crumbs(parts)
            ld = {"@context": "https://schema.org", "@graph": [ld_bc, {"@type": "ItemList", "name": f"Фари {full} (США)", "numberOfItems": len(lst),
                  "itemListElement": [{"@type": "ListItem", "position": n + 1, "url": f"{site}/fary/{x['slug']}.html"} for n, x in enumerate(lst[:50])]}]}
            title = f"Фари {full} {yrs} США — оригінал" + (", в наявності" if c_in else ", під замовлення") + " | AutoBeam"
            desc = (f"Оригінальні фари {full} {yrs} (США): " + (f"{c_in} в наявності, " if c_in else "") + (f"{', '.join(lt[:3])}. " if lt else "") +
                    (f"Парт-номери {', '.join(pns[:3])}. " if pns else "") + "Підбір за VIN, гарантія 14 днів, доставка по Україні.")
            siblings = [f'<a class="chip" href="/fary/{s2}/">{esc(m2)}</a>' for m2, s2, _ in [(m, mslug(b, m), y) for m, r, y in MODELS[b]] if s2 != sl]
            more = (f'<h2>Інші моделі {esc(b)}</h2><div class="chips chips-wrap">{"".join(siblings)}</div>' if siblings else "") + \
                   f'<p><a href="/fary/{bslug(b)}/">Усі фари {esc(b)} →</a> · <a href="/#catalog">Увесь каталог →</a></p>'
            html_ = page("listing.html", base="/", title=esc(title), description=esc(desc), canonical=f"{site}/fary/{sl}/",
                         og_image=(aimg(next((x["photos"][0] for x in lst if x.get("photos")), "")) if any(x.get("photos") for x in lst) else site + "/assets/og.png?v=2"),
                         jsonld=json.dumps(ld, ensure_ascii=False), crumbs_html=ch, eyebrow=f"{esc(b)} · оригінал США", h1=f"Фари {esc(full)} {esc(yrs)} (США)",
                         intro="".join(f"<p>{p}</p>" for p in intro), stats=stats(lst), req_part=esc(f"Фара {full}"), cta=contact_buttons("listing"),
                         models_block="", sections=sections(lst) or '<p class="muted">Зараз немає на складі — напишіть, привеземо під замовлення.</p>',
                         pn_block=pn_table(lst), more=more + variants_block(f"Як ще шукають фари {full}", query_variants(b, mname, yrs, lst)))
            (OUT / "fary" / sl).mkdir(parents=True, exist_ok=True)
            (OUT / "fary" / sl / "index.html").write_text(html_, encoding="utf-8")
            urls.append(f"{site}/fary/{sl}/")

    # ---- brand pages
    for b, mods in brand_models.items():
        allx = [x for _, _, _, lst in mods for x in lst]
        c_in = sum(st_of(x) == "in" for x in allx)
        chips = "".join(f'<a class="chip" href="/fary/{sl}/">{esc(m)} <span>{yrs}{(" · " + str(sum(st_of(x) == "in" for x in lst)) + " в наявн.") if any(st_of(x) == "in" for x in lst) else ""}</span></a>'
                        for m, sl, yrs, lst in mods)
        names = ", ".join(m for m, _, _, _ in mods)
        intro = [f"Оригінальні фари {esc(b)} американської версії (США): {esc(names)}.",
                 (f"Зараз <b>в наявності {c_in} шт.</b>, решту привеземо під замовлення зі США (~3 тижні)." if c_in else "Привеземо під замовлення зі США (~3 тижні)."),
                 "Підбір за VIN або парт-номером, гарантія 14 днів на перевірку працездатності, доставка Новою поштою по Україні."]
        al = aka(b)
        if al: intro.append(f'<span class="muted small">Також шукають як: {esc(", ".join(al))}.</span>')
        parts = [("Головна", "/"), ("Каталог", "/#catalog"), (b, None)]
        ch, ld_bc = crumbs(parts)
        ld = {"@context": "https://schema.org", "@graph": [ld_bc, {"@type": "ItemList", "name": f"Фари {b} (США)",
              "itemListElement": [{"@type": "ListItem", "position": n + 1, "url": f"{site}/fary/{sl}/"} for n, (_, sl, _, _) in enumerate(mods)]}]}
        instock = [x for x in allx if st_of(x) == "in"]
        sec = (f'<h2>В наявності <span class="muted">({len(instock)})</span></h2><div class="grid">' + "\n".join(ocard(x, "/") if x.get("order") or not x.get("photos") else card(x, "/") for x in instock) + "</div>") if instock else ""
        html_ = page("listing.html", base="/", title=esc(f"Фари {b} США — оригінал, в наявності та під замовлення | AutoBeam"),
                     description=esc(f"Оригінальні фари {b} (США): {names}. " + (f"{c_in} в наявності. " if c_in else "") + "Підбір за VIN, гарантія 14 днів, доставка по Україні."),
                     canonical=f"{site}/fary/{bslug(b)}/", og_image=site + "/assets/og.png?v=2", jsonld=json.dumps(ld, ensure_ascii=False),
                     crumbs_html=ch, eyebrow="Оригінал США", h1=f"Фари {esc(b)} (США)", intro="".join(f"<p>{p}</p>" for p in intro), stats=stats(allx),
                     req_part=esc(f"Фара {b}"), cta=contact_buttons("listing"),
                     models_block=f'<h2>Моделі</h2><div class="chips chips-wrap">{chips}</div>', sections=sec,
                     pn_block=variants_block(f"Як ще шукають фари {b}", query_variants(b, "", "", allx, 60) + [f"фара {a2} {m2.lower()}" for a2 in ([b.lower()] + ALIASES["brands"].get(b, []))[:3] for m2, _, _, _ in mods]),
                     more='<p><a href="/#catalog">Увесь каталог →</a></p>')
        (OUT / "fary" / bslug(b)).mkdir(parents=True, exist_ok=True)
        (OUT / "fary" / bslug(b) / "index.html").write_text(html_, encoding="utf-8")
        urls.insert(0, f"{site}/fary/{bslug(b)}/")
    return urls


def main():
    items, orders, have_stock = load_db()
    for o in orders: o["order"] = 1
    if OUT.exists(): shutil.rmtree(OUT)
    (OUT / "fary").mkdir(parents=True)
    shutil.copytree(SRC / "assets", OUT / "assets")
    shutil.copy(SRC / "assets" / "favicon.ico", OUT / "favicon.ico")   # Google looks for /favicon.ico (48px multiple)
    shutil.copytree(SRC / "api", OUT / "api")
    shutil.copytree(SRC / "admin", OUT / "admin")

    # catalog for client-side filtering
    keys = ("id", "name", "price", "uah", "pn", "brand", "model", "kind", "side", "light", "years", "type", "slug", "st", "sl")
    def pnorm(x):
        x = re.sub(r"[^0-9a-z]", "", x.lower())
        return x[1:] if re.match(r"^p\d{8}", x) else x
    pns = lambda it: sorted({pnorm(x) for x in [it["pn"]] + list(it.get("pn_alt") or []) + [it.get("avto_code") or ""] if len(pnorm(x)) >= 5})
    slim = [dict({k: it.get(k, "") for k in keys}, img=pimg(it["photos"][0], "400x300"), pns=pns(it)) for it in items]
    slim += [dict({k: o.get(k, "") for k in keys}, order=1, pns=pns(o)) for o in orders]
    (OUT / "assets" / "config.js").write_text("window.AB_CONFIG=" + json.dumps(CFG, ensure_ascii=False) + ";", encoding="utf-8")

    # left sidebar: all brands/models ever handled (data/models.json) with in-stock counts
    side = ['<button class="side-all active" data-brand="" data-model="">Усі фари <span>%d</span></button>' % (len(items) + len(orders))]
    models_js = {}
    for b in sorted(MODELS):
        bc = sum(x["brand"] == b and x["st"] == "in" for x in items)
        lis = []
        for mname, rx, yrs in MODELS[b]:
            sl = mslug(b, mname); c = sum(x["model"] == sl and x["st"] == "in" for x in items); oc = sum(o["model"] == sl for o in orders)
            sc = sum(x["model"] == sl and x["st"] == "soon" for x in items)
            models_js[sl] = {"brand": b, "name": mname, "years": yrs, "aka": " ".join(ALIASES["brands"].get(b, []) + ALIASES["models"].get(b + "|" + mname, []))}
            if (HIDDEN or not CFG.get("show_order")) and not any(x["model"] == sl for x in items + orders): continue   # модель без карток — не показуємо в меню (власник 06.12)
            lis.append(f'<li><button class="side-model{"" if c else " none"}" data-brand="{esc(b)}" data-model="{sl}">'
                       f'<b>{esc(mname)}</b><small>{yrs}</small><span>{str(c) + " в наявн." if c else ("незабаром" if sc else "під замовлення")}</span></button></li>')
        if not lis: continue
        side.append(f'<details class="side-brand" data-brand="{esc(b)}"><summary><b>{esc(b)}</b><span>{bc or ""}</span></summary><ul>{"".join(lis)}</ul></details>')
    sidebar = "\n".join(side)
    (OUT / "assets" / "catalog.js").write_text("window.CATALOG=" + json.dumps(slim, ensure_ascii=False) + ";window.MODELS=" + json.dumps(models_js, ensure_ascii=False) + ";window.SYN=" + json.dumps({"kinds": ALIASES["kinds"], "sides": ALIASES["sides"]}, ensure_ascii=False) + ";", encoding="utf-8")

    # SSR cards (SEO + no-JS), JS re-renders on filter
    def facts(*xs):
        xs = [x for x in xs if x]
        return ('<ul class="card-facts">' + "".join(f"<li>{esc(x)}</li>" for x in xs) + "</ul>") if xs else ""

    def stag(st, qty=0):
        t = ST_LABEL[st]  # тільки є / немає, кількість не показуємо
        return f'<span class="tag tag-{st}">{t}</span>'

    # SSR cards (SEO + no-JS), JS re-renders on filter — markup must match card() in app.js
    def card(it, base=""):
        return f'''<a class="card" href="{base}fary/{it['slug']}.html">
  <div class="card-img"><img loading="lazy" src="{pimg(it['photos'][0], '400x300')}" alt="{esc(it['name'])}">{stag(it["st"], it.get("qty") or 0)}</div>
  <div class="card-body"><h3>{esc(it['name'])}</h3>{facts(it.get("sl") or it["side"], it["light"], it["years"])}
  {f'<div class="card-pn">№ {esc(it["pn"])}</div>' if it['pn'] else ''}
  <div class="card-price"{f' data-usd="{it["price"]}"' if it["price"] else ''}>{pprice(it)}</div></div></a>'''

    def ocard(o, base=""):
        return f'''<a class="card card-order" href="{base}fary/{o['slug']}.html">
  <div class="card-img ph"><span class="ph-brand">{esc(o['brand'])}</span><span class="ph-model">{esc(o['mname'])}</span>{stag(o.get('st', 'order'))}</div>
  <div class="card-body"><h3>{esc(o['name'])}</h3>{facts(o['side'], o['years'])}
  <div class="card-price card-price-order">{pprice(o) if (o.get('price') or o.get('uah')) else 'Ціна за запитом'}</div></div></a>'''

    ld_org = json.dumps({"@context": "https://schema.org", "@type": "AutoPartsStore", "name": "AutoBeam",
        "url": CFG["site_url"], "telephone": CFG["phone_intl"], "areaServed": "UA",
        "sameAs": [CFG["telegram"]]}, ensure_ascii=False)

    # site name in Google results ("AutoBeam" instead of the bare domain): WebSite markup on the home page only
    ld_home = json.dumps({"@context": "https://schema.org", "@graph": [
        {"@type": "WebSite", "@id": CFG["site_url"] + "/#website", "name": "AutoBeam", "alternateName": ["Auto Beam", "Автобім", "Автобим"],
         "url": CFG["site_url"] + "/", "inLanguage": "uk"},
        {"@type": "AutoPartsStore", "@id": CFG["site_url"] + "/#store", "name": "AutoBeam", "url": CFG["site_url"] + "/",
         "logo": CFG["site_url"] + "/assets/icon-512.png", "image": CFG["site_url"] + "/assets/og.png?v=2",
         "telephone": CFG["phone_intl"], "areaServed": "UA", "sameAs": [CFG["telegram"]]}]}, ensure_ascii=False)

    idx = page("index.html", base="", title="AutoBeam — оригінальна оптика зі США для вашого авто",
               description=f"Оригінальні фари, ліхтарі та ДХВ зі США для Toyota, Mazda, Ford, Jeep, Nissan, VW та інших. Великий вибір в наявності, підбір за VIN і привезення під замовлення. Пошук за парт-номером, доставка по Україні.",
               canonical=CFG["site_url"] + "/", og_image=CFG["site_url"] + "/assets/og.png?v=2", jsonld=ld_home,
               count=len(items), sidebar=sidebar, model_count=len(models_js), brand_count=len(MODELS), cards="\n".join([card(i) for i in items] + [ocard(o) for o in orders]), order_count=sum(i["st"] == "order" for i in items + orders),
               stock_count=sum(i["st"] == "in" for i in items), soon_count=sum(i["st"] == "soon" for i in items + orders),
               cta_hero=contact_buttons("hero"), cta_request=contact_buttons("request", "center"), cta_contacts=contact_buttons("contacts"))
    (OUT / "index.html").write_text(idx, encoding="utf-8")

    for it in items:
        rel = [x for x in items if x["brand"] == it["brand"] and x["id"] != it["id"] and x["st"] == "in"][:4]
        thumbs = "".join(f'<button class="thumb{" active" if n==0 else ""}" data-src="{pimg(p, "1200x900")}"><img src="{pimg(p, "200x150")}" alt=""></button>' for n, p in enumerate(it["photos"]))
        specs = [("Наявність", ST_LABEL[it["st"]]), *((("Номер " + (it["avto_maker"] or "аналога"), it["pn"]), ("Відповідник оригіналу", ", ".join(it["pn_alt"]))) if it["type"] == "Аналог" else
                   (("Парт-номер", ", ".join([it["pn"]] + it["pn_alt"]) if it["pn"] else ""),)), ("Марка", it["brand"]), ("Тип", it["kind"]), ("Сторона", (it.get("sl", "").lower() + " — ціна за 1 шт.") if it["side"].startswith("Пара") else it.get("sl") or it["side"]),
                 ("Світло", it["light"]), ("Роки", it["years"]), ("Стан", it["state"]), ("Походження", ("Аналог " + it["avto_maker"] + ", для авто з ринку США").replace("  ", " ") if it["type"] == "Аналог" else ("Нова деталь" if it["type"] == "Нова деталь" else "Оригінал, США"))]
        spec_html = "".join(f"<tr><th>{k}</th><td>{esc(v)}</td></tr>" for k, v in specs if v)
        ld = json.dumps({"@context": "https://schema.org", "@type": "Product", "name": it["name"], "sku": it["pn"] or str(it["id"]),
            "mpn": it["pn"] or None, "brand": {"@type": "Brand", "name": it["brand"]}, "image": [aimg(p) for p in it["photos"]],
            "offers": {"@type": "Offer", "priceCurrency": "UAH", "price": it["uah"] or uah(it["price"]) or None,
                       "availability": {"in": "https://schema.org/InStock", "soon": "https://schema.org/PreOrder", "order": "https://schema.org/BackOrder"}[it["st"]],
                       "itemCondition": "https://schema.org/UsedCondition" if it["state"] == "Вживане" else "https://schema.org/NewCondition",
                       "url": f"{CFG['site_url']}/fary/{it['slug']}.html"}}, ensure_ascii=False)
        p = page("product.html", base="../", title=f"{it['name']} — купити | AutoBeam",
                 description=f"{it['name']}. {('Парт-номер ' + it['pn'] + '. ') if it['pn'] else ''}{ST_LABEL[it['st']]}. {('Аналог ' + it['avto_maker'] + ' (не оригінал)') if it['type'] == 'Аналог' else ('Нова деталь' if it['type'] == 'Нова деталь' else 'Оригінал зі США')}, гарантія 14 днів. Доставка по Україні.",
                 canonical=f"{CFG['site_url']}/fary/{it['slug']}.html", og_image=aimg(it["photos"][0]), jsonld=ld,
                 name=esc(it["name"]), brand=esc(it["brand"]), kind=esc(it["kind"]), price_usd=it["price"], price_html=pprice(it), model=it["model"],
                 price_attr=(f'data-usd="{it["price"]}"' if it["price"] else ""), status_html=stag(it["st"], it.get("qty") or 0).replace('class="tag', 'class="p-status tag'),
                 book_html=(f'<button class="btn btn-book" type="button" data-req="book" data-part="{esc(it["name"] + (" (" + it["pn"] + ")" if it["pn"] else ""))}">Забронювати</button>'
                            if it["st"] in ("in", "soon") else f'<button class="btn btn-book" type="button" data-req="price" data-part="{esc(it["name"] + (" (" + it["pn"] + ")" if it["pn"] else ""))}">Дізнатися ціну й термін</button>'),
                 olx_html=(f'<a class="olx-link" href="{it["olx"]}" target="_blank" rel="noopener" data-track="olx" data-ctx="product">Це оголошення на OLX →</a>' if it["olx"] else ""),
                 origin_tag=(f'Аналог {esc(it["avto_maker"])}' if it["type"] == "Аналог" else ("Нова деталь" if it["type"] == "Нова деталь" else "Оригінал зі США")), model_label=esc(it["brand"] + " " + next((m for m, rx, _ in MODELS.get(it["brand"], []) if mslug(it["brand"], m) == it["model"]), "")), pn=esc(it["pn"] or "—"),
                 main_img=pimg(it["photos"][0], "1200x900"), thumbs=thumbs, specs=spec_html, olx_url=it["olx"],
                 cta=contact_buttons("product"), related="\n".join(card(r, "../") for r in rel), pn_raw=esc(it["pn"]), pid=it["id"],
                 desc="".join(("<p class='muted small'>" if t.startswith("Також шукають") else "<p>") + esc(t) + "</p>" for t in describe(it)))
        (OUT / "fary" / f"{it['slug']}.html").write_text(p, encoding="utf-8")

    for o in orders:
        rel = [x for x in items if x["model"] == o["model"] and x["st"] == "in"][:4] or [x for x in items if x["brand"] == o["brand"] and x["st"] == "in"][:4]
        ld = json.dumps({"@context": "https://schema.org", "@type": "Product", "name": o["name"], "brand": {"@type": "Brand", "name": o["brand"]},
            "offers": {"@type": "Offer", "priceCurrency": "UAH", "availability": {"in": "https://schema.org/InStock", "soon": "https://schema.org/PreOrder", "order": "https://schema.org/BackOrder"}[o.get("st", "order")], "url": f"{CFG['site_url']}/fary/{o['slug']}.html"}}, ensure_ascii=False)
        st_txt = ST_LABEL[o.get("st", "order")]
        p = page("product_order.html", base="../", title=f"{o['name']} — {st_txt.lower()} | AutoBeam",
                 description=f"{o['name']} — оригінал зі США, {st_txt.lower()}. Підбір за VIN або парт-номером, гарантія 14 днів, доставка по Україні.", status=st_txt,
                 canonical=f"{CFG['site_url']}/fary/{o['slug']}.html", og_image=CFG["site_url"] + "/assets/og.png?v=2", jsonld=ld,
                 # своїх фото немає — не даємо Google брати в прев'ю фото інших років зі «Схожих»
                 head_extra='<meta name="robots" content="max-image-preview:none">',
                 name=esc(o["name"]), brand=esc(o["brand"]), mname=esc(o["mname"]), kind=esc(o["kind"]), years=esc(o["years"]), trim=esc(o["trim"]),
                 side=esc(o["side"] or "—"), model=o["model"], cta=contact_buttons("order"), pid=o["id"],
                 book_html=f'<button class="btn btn-book" type="button" data-req="price" data-part="{esc(o["name"])}">Дізнатися ціну й термін</button>',
                 related_title=("В наявності для " + esc(o["brand"] + " " + o["mname"])) if any(x["model"] == o["model"] and x["st"] == "in" for x in items) else ("В наявності для " + esc(o["brand"])),
                 related="\n".join(card(r, "../") for r in rel) or '<p class="muted">Зараз немає — привеземо під замовлення.</p>')
        (OUT / "fary" / f"{o['slug']}.html").write_text(p, encoding="utf-8")

    hub_urls = build_hubs(items, orders, card, ocard)

    # Service pages (delivery, warranty, contacts, privacy)
    fop = CFG.get("fop_name", "")
    seller_html = f'<p><b>Продавець:</b> ФОП {esc(fop)}</p>' if fop else ""
    seller_inline = f" Власник сайту й оператор даних — ФОП {esc(fop)}." if fop else ""
    INFO = [("dostavka-oplata", "Доставка й оплата", "Доставка Новою поштою по Україні, оплата при отриманні або на рахунок ФОП, строки відправки й під замовлення зі США."),
            ("garantiia-povernennia", "Гарантія й повернення", "Гарантія 14 днів з дня отримання, безкоштовне повернення через «Легке повернення» Нової пошти у разі дефекту."),
            ("kontakty", "Контакти", "Телефон, Telegram, Viber і графік роботи AutoBeam — оригінальні фари зі США."),
            ("privacy", "Політика конфіденційності", "Які дані збирає сайт AutoBeam, навіщо й як їх видалити.")]
    for slug, ttl, desc in INFO:
        content = (SRC / "pages" / f"{slug}.html").read_text(encoding="utf-8")
        content = content.replace("{{cta}}", contact_buttons("info")).replace("{{seller_html}}", seller_html).replace("{{seller_inline}}", seller_inline)
        html = page("info.html", base="", title=f"{ttl} | AutoBeam", description=desc, canonical=f"{CFG['site_url']}/{slug}.html",
                    og_image=CFG["site_url"] + "/assets/og.png?v=2", jsonld=ld_org, crumb=esc(ttl), content=content)
        (OUT / f"{slug}.html").write_text(html, encoding="utf-8")

    # приховані картки: стара адреса веде на сторінку моделі (або на головну), щоб не було 404 з Google / OLX
    for old, model in HIDDEN:
        if (OUT / "fary" / f"{old}.html").exists(): continue
        dest = f"{model}/" if model and (OUT / "fary" / model / "index.html").exists() else "../"
        (OUT / "fary" / f"{old}.html").write_text(
            f'<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex">'
            f'<meta http-equiv="refresh" content="0;url={dest}"><script>location.replace("{dest}")</script>'
            f'<a href="{dest}">Перейти</a>', encoding="utf-8")
    for x in items + orders:   # старі адреси (halohen, ksenon, analoh, dkhv/dkho) -> нові
        old = x["slug"]
        for en, ua in OLD_LATIN.items(): old = old.replace(en, ua)
        if old.startswith("drl-") or "-drl-" in old:
            nm = (x.get("name") or "").lower()
            if "дхв" in nm or "дхо" in nm: old = re.sub(r"(^|-)drl(-|$)", r"\1" + ("dkhv" if "дхв" in nm else "dkho") + r"\2", old, count=1)
        if old != x["slug"]: REDIRECTS.append((old, x["slug"]))
    rf = ROOT / "data" / "redirects.json"   # ручні переадресації: стара адреса картки -> нова (зміна років тощо)
    if rf.exists():
        REDIRECTS.extend((o, n) for o, n in json.loads(rf.read_text(encoding="utf-8")).items() if not o.startswith("_"))
    for old, new in REDIRECTS:
        if (OUT / "fary" / f"{old}.html").exists(): continue
        (OUT / "fary" / f"{old}.html").write_text(
            f'<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><link rel="canonical" href="{CFG["site_url"]}/fary/{new}.html">'
            f'<meta http-equiv="refresh" content="0;url={new}.html"><script>location.replace("{new}.html"+location.search)</script>'
            f'<a href="{new}.html">Перейти</a>', encoding="utf-8")
    # ── Жодних 404 на старі адреси (Google Ads відхиляє оголошення «Неробоча цільова сторінка»).
    # Кожна адреса картки, що колись існувала, запам'ятовується; якщо картка зникла / змінила адресу —
    # стара адреса веде на найближчу живу картку (той самий тип і сторона, та сама модель), інакше на сторінку моделі.
    hist_file = (Path(os.environ["AB_DB"]).parent if os.environ.get("AB_DB") else ROOT / "data") / "slug_history.json"
    try: hist = set(json.loads(hist_file.read_text(encoding="utf-8")))
    except Exception: hist = set()
    lf = ROOT / "data" / "legacy_slugs.json"
    if lf.exists(): hist |= set(json.loads(lf.read_text(encoding="utf-8")).get("slugs", []))
    live = [i["slug"] for i in items + orders]
    hubs = sorted((d.name for d in (OUT / "fary").iterdir() if d.is_dir() and (d / "index.html").exists()), key=len, reverse=True)
    def _norm(sl):
        # однаково для старих і живих адрес: без «під замовлення», без -ab-0000, halohen=halogen, dkhv=drl, escape-kuga=escape
        sl = sl[len("pid-zamovlennia-"):] if sl.startswith("pid-zamovlennia-") else sl
        sl = re.sub(r"-ab-\d{4}(-[lr])?$", "", sl).replace("escape-kuga", "escape")
        for en, ua in OLD_LATIN.items(): sl = sl.replace(ua, en)
        return sl.replace("dkhv", "drl")
    def _years(a):
        y = [int(x) for x in re.findall(r"(?<!\d)20[12]\d(?!\d)", a)]
        return (y[0], y[1] if len(y) > 1 else 2099) if y else None
    def _overlap(a, b2):
        ya, yb = _years(a), _years(b2)
        if not ya or not yb: return True
        return max(ya[0], yb[0]) < min(ya[1], yb[1]) or ya == yb
    def _closest(old):
        old = _norm(old)
        t = old.split("-")
        model = next((h for h in hubs if "-" + h + "-" in "-" + old + "-"), "")
        best, score = "", 0.0
        for s2 in live:
            n2 = _norm(s2)
            if model and "-" + model + "-" not in "-" + n2 + "-": continue
            u = n2.split("-")
            if u[0] != t[0]: continue                      # fara / likhtar / sklo / korpus / dkhv — тип той самий
            side_old = {"liva", "prava"} & set(t); side_new = {"liva", "prava"} & set(u)
            if side_old and side_new and not (side_old & side_new): continue
            if not _overlap(old, n2): continue             # інше покоління — краще сторінка моделі
            sc = len(set(t) & set(u)) / len(set(t) | set(u))
            if sc > score: best, score = s2, sc
        if best and score >= 0.5: return best + ".html"
        return (model + "/") if model else "../"
    made = 0
    for old in sorted(hist):
        if not old or "/" in old or (OUT / "fary" / f"{old}.html").exists(): continue
        dest = _closest(old)
        (OUT / "fary" / f"{old}.html").write_text(
            f'<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>AutoBeam</title>'
            f'<meta http-equiv="refresh" content="0;url={dest}"><script>location.replace("{dest}"+location.search)</script>'
            f'<a href="{dest}">Перейти</a>', encoding="utf-8")
        made += 1
    # сторінки моделей (/fary/<model>/) так само: стара модель -> найближча жива
    hubh = {h[4:] for h in hist if h.startswith("hub/")} | {"ford-escape-kuga"}
    for old in sorted(hubh):
        if not old or (OUT / "fary" / old / "index.html").exists(): continue
        t = set(old.split("-"))
        best = max(hubs, key=lambda h: len(t & set(h.split("-"))) / len(t | set(h.split("-")))) if hubs else ""
        dest = f"../{best}/" if best and len(t & set(best.split("-"))) >= 2 else "../../"
        (OUT / "fary" / old).mkdir(parents=True, exist_ok=True)
        (OUT / "fary" / old / "index.html").write_text(
            f'<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>AutoBeam</title>'
            f'<meta http-equiv="refresh" content="0;url={dest}"><script>location.replace("{dest}"+location.search)</script>'
            f'<a href="{dest}">Перейти</a>', encoding="utf-8")
    hist |= {"hub/" + h for h in hubs}
    try:
        hist_file.write_text(json.dumps(sorted(hist | set(live)), ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass
    print(f"old addresses kept alive: {made}", file=sys.stderr)
    # обкладинки парних оголошень OLX (data/olx_pairs/<olx_id>/*.jpg) -> /olx/<olx_id>/ на сайті, звідки їх бере OLX
    for d in (ROOT / "data" / "olx_pairs").glob("*"):
        if d.is_dir():
            (OUT / "olx" / d.name).mkdir(parents=True, exist_ok=True)
            for f in d.glob("*.jpg"): shutil.copyfile(f, OUT / "olx" / d.name / f.name)
    if PAIR_REPORT:   # private: outside the web root on the server
        rp = Path(os.environ.get("AB_REPORTS", Path.home() / "autobeam_data")) if (Path.home() / "autobeam_data").exists() else ROOT
        (rp / "pairs_report.txt").write_text("\n".join(PAIR_REPORT) + "\n", encoding="utf-8")
    write_feeds(items + orders)
    today = datetime.date.today().isoformat()
    urls = [CFG["site_url"] + "/"] + hub_urls + [f"{CFG['site_url']}/{s}.html" for s in ("dostavka-oplata", "garantiia-povernennia", "kontakty", "privacy")] + [f"{CFG['site_url']}/fary/{i['slug']}.html" for i in items + orders]
    (OUT / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
        "\n".join(f"<url><loc>{u}</loc><lastmod>{today}</lastmod></url>" for u in urls) + "\n</urlset>\n", encoding="utf-8")
    (OUT / "robots.txt").write_text(f"User-agent: *\nDisallow: /admin/\nAllow: /\nSitemap: {CFG['site_url']}/sitemap.xml\n", encoding="utf-8")
    c = collections.Counter(i["st"] for i in items + orders)
    print(f"Built {len(items)} cards with photos + {len(orders)} without; in={c['in']} soon={c['soon']} order={c['order']}; hidden={len(HIDDEN)}; stock feed={'yes' if have_stock else 'no'} -> {OUT}")

if __name__ == "__main__":
    main()
