#!/usr/bin/env python3
"""AutoBeam: звірка наявності «таблиця (DATA / Наявність для сайту) ↔ сайт ↔ OLX». Лише читання, нічого не змінює.
Запуск на сервері:  cd ~/autobeam_repo && python3 tools/stock_audit.py
  (спершу сам оновлює список оголошень OLX через tools/olx_ads_dump.php; --no-olx = взяти збережений)
Звіт: ~/autobeam_data/stock_audit.txt (і коротко на екран).
"""
import json, re, subprocess, sys, collections
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import build  # noqa: E402

HOME = Path.home()
DATA = HOME / "autobeam_data"
SITE = build.CFG["site_url"]

if "--no-olx" not in sys.argv:
    r = subprocess.run(["php", str(ROOT / "tools" / "olx_ads_dump.php")], stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
    print((r.stdout + r.stderr).strip())
ads = {a["id"]: a for a in json.loads((DATA / "olx_ads.json").read_text(encoding="utf-8"))} if (DATA / "olx_ads.json").exists() else {}

# усі картки з тим самим розрахунком статусу, що й на сайті (включно з «під замовлення», які зараз приховані)
build.CFG["show_order"] = True
with_photos, no_photos, have_stock = build.load_db()
items = with_photos + no_photos
if not have_stock:
    sys.exit("Немає ~/autobeam_data/stock.json (наявність з таблиці) — звірка неможлива")

import sqlite3  # noqa: E402
con = sqlite3.connect(str(DATA / "products.sqlite"))
db = {r[0]: json.loads(r[1]) for r in con.execute("SELECT id, data FROM products")}

raw = json.loads((DATA / "stock.json").read_text(encoding="utf-8"))
stock = {}
for k, v in raw.items():
    o = stock.setdefault(build.nkey(k), [0, 0, 0, k])
    for i in range(3): o[i] += int(v[i])

def card_db(it):
    return db.get(it.get("pair_of") or it["id"], {})

def olx_ids(p):
    ids = [str(p["olx_id"])] if p.get("olx_id") else []
    return ids + [str(x) for x in p.get("olx_dupes", []) if str(x) not in ids]

def olx_state(p):
    ids = olx_ids(p)
    if not ids: return "немає оголошення", []
    sts = [(i, ads.get(i, {}).get("status", "не знайдено в акаунті")) for i in ids]
    return ("активне" if any(s == "active" for _, s in sts) else "неактивне"), sts

ST = {"in": "в наявності", "soon": "незабаром", "order": "немає (приховано)"}
L = collections.defaultdict(list)

# 1) позиції таблиці з залишком, для яких немає жодної картки
covered = set()
for it in items:
    k = build.nkey(it.get("key"))
    if not k: continue
    covered |= {k, build.pair_key(k)}
    if "lh + rh" in k:
        covered |= {k.replace("lh + rh", "lh"), k.replace("lh + rh", "rh")}
    covered |= {re.sub(r"\brh\b", "lh + rh", k), re.sub(r"\blh\b", "lh + rh", k)}
for k, (s, rp, tr, orig) in sorted(stock.items()):
    if s + rp + tr > 0 and k not in covered:
        L["table_no_card"].append("  {}  (склад {}, ремонт {}, в дорозі {})".format(orig, s, rp, tr))

# 2) картки: сайт ↔ OLX
by_key = collections.defaultdict(list)
linked = set()
for it in sorted(items, key=lambda x: (x["brand"], x["name"])):
    p = card_db(it)
    for i in olx_ids(p): linked.add(i)
    if it.get("key"): by_key[build.nkey(it["key"])].append(it)
    ost, sts = olx_state(p)
    olx_txt = ", ".join("{} {}".format(i, s) for i, s in sts) or "—"
    line = "  {} | {} | {} | сайт: {} | OLX: {}".format(it["id"], it["name"], it.get("key") or "без позиції DATA", ST[it["st"]], olx_txt)
    if it["st"] == "in" and ost != "активне":
        L["in_not_olx"].append(line)
    elif it["st"] == "order" and ost == "активне":
        L["olx_active_not_stock"].append(line)
    if it["st"] in ("in", "soon") and not it.get("photos"):
        L["no_photos"].append(line)
    if it["st"] in ("in", "soon") and not it.get("key"):
        L["no_key"].append(line)
    # сторона картки не збігається зі стороною позиції DATA (статус береться не з тієї фари)
    k = build.nkey(it.get("key"))
    if k and "lh + rh" not in k and it["side"] in ("Ліва", "Права"):
        want = "lh" if it["side"] == "Ліва" else "rh"
        if re.search(r"\b(lh|rh)\b", k) and not re.search(r"\b" + want + r"\b", k):
            L["side_mismatch"].append(line)

# 3) кілька карток на сайті на одну позицію DATA (одна з них, можливо, зайва або це різні комплектації)
for k, its in sorted(by_key.items()):
    vis = [x for x in its if x["st"] != "order"]
    # ліва і права, згенеровані з однієї парної картки, — не дублі
    if len({x.get("pair_of") or x["id"] for x in vis}) > 1:
        L["dup_key"].append("  {}: {}".format(stock.get(k, [0, 0, 0, k])[3], ", ".join("{} ({})".format(x["id"], ST[x["st"]]) for x in vis)))

# 4) активні оголошення OLX, не прив'язані до жодної картки (у т.ч. архівної)
for p in db.values():
    for i in olx_ids(p): linked.add(i)
for i, a in sorted(ads.items(), key=lambda x: x[1]["title"]):
    if a["status"] == "active" and i not in linked:
        L["olx_unlinked"].append("  {} | {} | {} {}".format(i, a["title"], a.get("price") or "", a.get("currency") or ""))

# 5) ціна / сторона картки ≠ прив'язане оголошення OLX (23.12: після звірки 06.12 карткам лишились ціни зі старих оголошень)
def _num(x):
    try: return float(str(x).replace(" ", "").replace(",", "."))
    except Exception: return None
def _sides(t):
    t = (t or "").lower()
    l = bool(re.search(r"лів|лев|\blh\b|left|водія|водителя", t)); r = bool(re.search(r"прав|\brh\b|right|пасажир", t))
    return l, r
for cid, p in sorted(db.items()):
    if p.get("archived") or not p.get("olx_id"): continue
    a = ads.get(str(p["olx_id"]))
    if not a:
        if p.get("show", True): L["olx_missing"].append("  {} | {} | OLX {} — немає в акаунті (видалене?)".format(cid, p.get("key"), p["olx_id"]))
        continue
    cp, ap = _num(p.get("price")), _num(a.get("price"))
    cc, ac = (p.get("currency") or "USD").upper(), (a.get("currency") or "").upper()
    if ap is not None and (cp is None or abs(cp - ap) > 0.5 or (ac and cc != ac)):
        L["price_mismatch"].append("  {} | {} | картка: {} {} | OLX {} ({}): {} {} | {}".format(
            cid, p.get("key"), p.get("price") or "—", cc, a["id"], a.get("status"), a.get("price"), ac, a.get("title")))
    l, r = _sides(a.get("title"))
    side = p.get("side") or ""
    if (side == "Ліва" and r and not l) or (side == "Права" and l and not r):
        L["side_ad"].append("  {} | {} | картка: {} | OLX {}: {}".format(cid, p.get("key"), side, a["id"], a.get("title")))

# 6) картка ↔ оголошення: модель, роки, тип світла, номер, пара (23.12: Jetta склеїлась з чужим оголошенням)
def _years(t):
    m = re.search(r"(20\d\d)\s*[-–—/]\s*(20\d\d|\d\d)\b", t or "") or re.search(r"\b(20\d\d)\s*\+", t or "") or re.search(r"\b(20\d\d)\b", t or "")
    return int(m.group(1)) if m else None
def _pns(t):
    out = set()
    for x in re.findall(r"[0-9A-Z]+(?:-[0-9A-Z]+)*", (t or "").upper()):
        n = x.replace("-", "")
        if len(n) >= 8 and re.search(r"\d", n) and re.search(r"[A-Z]", n) and not re.match(r"^(19|20)\d\d", n):
            out.add(n)
    return out
pair_cards = collections.defaultdict(list)
for cid, p in db.items():
    if not p.get("archived") and p.get("olx_id"): pair_cards[str(p["olx_id"])].append(cid)
for cid, p in sorted(db.items()):
    if p.get("archived") or not p.get("olx_id"): continue
    a = ads.get(str(p["olx_id"]))
    if not a: continue
    t = a.get("title") or ""; tl = t.lower(); issues = []
    mdl = (p.get("model") or "").split("/")[0].strip().lower()
    if mdl and mdl not in tl and mdl.replace("-", " ") not in tl and mdl.replace("-", "") not in tl.replace("-", ""):
        issues.append("модель «{}» не в назві".format(p.get("model")))
    cy, ay = _years(p.get("years") or p.get("key")), _years(t)
    if cy and ay and abs(cy - ay) >= 2:
        issues.append("роки картки {} / в оголошенні {}".format(p.get("years"), ay))
    trim = (p.get("trim") or p.get("key") or "").lower()
    if "full led" in tl and "full" not in trim and "full" not in (p.get("key") or "").lower(): issues.append("в оголошенні Full LED, у картці ні")
    if re.search(r"галоген|halogen", tl) and not re.search(r"halogen|галоген", (p.get("key") or "").lower()): issues.append("в оголошенні галоген, у картці ні")
    if re.search(r"ксенон|xenon", tl) and not re.search(r"xenon|ксенон", (p.get("key") or "").lower()): issues.append("в оголошенні ксенон, у картці ні")
    cp = {re.sub(r"[^0-9A-Z]", "", str(x).upper()) for x in [p.get("pn")] + list(p.get("pn_alt") or []) if x}
    blob = re.sub(r"[^0-9A-Z]", "", (t + " " + (a.get("desc") or "") + " " + (a.get("pn") or "")).upper())
    ap = _pns(t) | _pns(a.get("pn")) | _pns(a.get("desc"))
    if cp and ap and not any(x and x in blob for x in cp):
        issues.append("номер картки {} / в оголошенні {}".format(p.get("pn"), ", ".join(sorted(ap)[:4])))
    l, r = _sides(t)
    if (l and r or re.search(r"\bфари\b|\bфары\b|пара", tl)) and len(pair_cards[str(p["olx_id"])]) < 2 and "Фара" == p.get("kind"):
        issues.append("оголошення парне, а картка до нього одна")
    if issues:
        L["card_vs_ad"].append("  {} | {} | OLX {} «{}» | {}".format(cid, p.get("key"), a["id"], t, "; ".join(issues)))

SECTIONS = [
    ("table_no_card", "Є в таблиці (склад / ремонт / дорога), але НЕМАЄ картки на сайті"),
    ("in_not_olx", "На сайті «в наявності», але на OLX оголошення неактивне або немає"),
    ("olx_active_not_stock", "OLX активне, а за таблицею залишку немає (продано? не та позиція DATA?)"),
    ("olx_unlinked", "Активні оголошення OLX без картки на сайті"),
    ("side_mismatch", "Сторона картки ≠ сторона позиції DATA (наявність береться з іншої фари)"),
    ("dup_key", "Кілька карток на сайті на одну позицію DATA"),
    ("no_key", "Картка показується, але без позиції DATA (статус вручну)"),
    ("no_photos", "Показується без фото"),
    ("price_mismatch", "Ціна картки ≠ ціна прив'язаного оголошення OLX"),
    ("side_ad", "Сторона картки ≠ сторона в назві прив'язаного оголошення OLX"),
    ("card_vs_ad", "Картка не збігається з прив'язаним оголошенням OLX (модель / роки / тип / номер / пара)"),
    ("olx_missing", "Картка прив'язана до оголошення, якого немає в акаунті OLX (ціну не звірити)"),
]
c = collections.Counter(i["st"] for i in items)
head = "Звірка наявності: сайт {} в наявності / {} незабаром / {} приховано; позицій у таблиці {}; оголошень OLX {} (активних {})".format(
    c["in"], c["soon"], c["order"], len(stock), len(ads), sum(1 for a in ads.values() if a["status"] == "active"))
out = [head, ""]
for k, title in SECTIONS:
    out.append("== {} — {} ==".format(title, len(L[k])))
    out += L[k] or ["  —"]
    out.append("")
txt = "\n".join(out)
(DATA / "stock_audit.txt").write_text(txt, encoding="utf-8")
print(head)
for k, title in SECTIONS: print("  {}: {}".format(title, len(L[k])))
print("Повний звіт: ~/autobeam_data/stock_audit.txt")
if "--full" in sys.argv:
    print("\n" + txt)
