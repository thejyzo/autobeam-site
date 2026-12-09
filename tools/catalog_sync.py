#!/usr/bin/env python3
"""«Каталог» (Google Sheets, AutoBeam — БД остатків) -> cards: part number, other numbers, price ($), DATA position. Python 3.6.
Usage:  python3 tools/catalog_sync.py          # preview: what would change
        python3 tools/catalog_sync.py data/catalog_….csv --exact [--yes]   # cards = «Каталог» exactly: other numbers as in the sheet (empty clears), old avto.pro code removed
        python3 tools/catalog_sync.py --yes    # apply (history kept, site rebuilds)
deploy.sh runs it with --yes every 15 min once ~/autobeam_data/catalog_sync.on exists (owner switches it on after a preview).

Source: the published CSV of the «Каталог» tab. URL: ~/autobeam_data/catalog_url.txt, otherwise the stock CSV URL
(~/autobeam_data/stock_url.txt) with gid=100. Only rows whose ID is a live card are used; empty cells change nothing.
Photos and texts are never touched here — they live in the admin.
"""
import csv, io, json, os, re, sqlite3, sys, time, urllib.request
from pathlib import Path

HOME = Path.home()
DATA = HOME / "autobeam_data"
sys.path.insert(0, str(Path(__file__).resolve().parent))
import make_db as m

DB = os.environ.get("AB_DB", str(DATA / "products.sqlite"))
npn = lambda s: re.sub(r"[^0-9A-Z]", "", str(s or "").upper())


def url():
    f = DATA / "catalog_url.txt"
    if f.exists() and f.read_text().strip():
        return f.read_text().strip()
    s = (DATA / "stock_url.txt").read_text().strip() if (DATA / "stock_url.txt").exists() else ""
    return re.sub(r"gid=\d+", "gid=100", s) if "gid=" in s else ""


def main():
    apply = "--yes" in sys.argv
    exact = "--exact" in sys.argv
    nopn = []
    unmatched = []
    fa = [a for a in sys.argv[1:] if a.endswith(".csv")]
    if fa:                                   # разово з файлу: python3 tools/catalog_sync.py data/catalog_….csv [--yes]
        raw = open(fa[0], encoding="utf-8-sig").read()
    else:
        u = url()
        if not u:
            sys.exit("catalog: немає адреси CSV (~/autobeam_data/catalog_url.txt)")
        try:
            raw = urllib.request.urlopen(u, timeout=30).read().decode("utf-8")
        except Exception as e:
            sys.exit("catalog: не вдалося завантажити CSV: %s (вкладку «Каталог» треба опублікувати як CSV, адресу — у ~/autobeam_data/catalog_url.txt)" % e)
    rows = list(csv.reader(io.StringIO(raw)))
    if not rows or "Позиція" not in ",".join(rows[0]):
        sys.exit("catalog: це не вкладка «Каталог» (перевірте gid у catalog_url.txt)")
    H = {h.strip(): i for i, h in enumerate(rows[0])}
    col = lambda r, name: (r[H[name]].strip() if name in H and H[name] < len(r) else "")
    con = sqlite3.connect(DB)
    cards = {r[0]: json.loads(r[1]) for r in con.execute("SELECT id, data FROM products")}
    nk = lambda s: re.sub(r"\s+", " ", str(s or "")).strip().lower()
    bykey = {}
    for i, c in cards.items():
        if not c.get("archived") and c.get("key"): bykey.setdefault(nk(c["key"]), []).append(i)
    # рядок без ID: шукаємо живу картку з тією ж позицією (одну) — нові картки ще не мають ID у таблиці
    data = []
    for r in rows[1:]:
        cid = col(r, "ID")
        if not cid.startswith("AB-"):
            hit = bykey.get(nk(col(r, "Позиція (DATA)")), [])
            if len(hit) != 1:
                if exact: unmatched.append("%s (карток з такою позицією: %d)" % (col(r, "Позиція (DATA)"), len(hit)))
                continue
            cid = hit[0]
        data.append((cid, r))
    if len(data) < 20:
        sys.exit("catalog: підозріло мало рядків (%d) — нічого не змінюю" % len(data))

    changed = 0
    for cid, r in data:
        c = cards.get(cid)
        if not c or c.get("archived"):
            print("!! %s: немає такої живої картки" % cid); continue
        new = dict(c)
        key = re.sub(r"\s+", " ", col(r, "Позиція (DATA)"))
        if key and key != c.get("key"):
            f = m.parse_acc(key)
            new.update(key=key, kind=f["kind"], brand=f["brand"], model=f["mname"], body=f["body"], years=f["years"], side=f["side"], trim=f["trim"])
        pn = col(r, "Парт-номер")
        if pn:
            new["pn"] = pn
        alt_raw = col(r, "Інші номери")
        if exact:                            # «Каталог» = єдине джерело: інші номери рівно як у таблиці, старий код avto.pro прибрати
            alt = [a.strip() for a in re.split(r"[,;]", re.sub(r"\s*\(.*?\)\s*", " ", alt_raw))] if alt_raw else []
            new["pn_alt"] = [a for a in dict.fromkeys(alt) if a and npn(a) != npn(new.get("pn"))]
            new["avto_code"] = ""
            if not pn and c.get("pn"):
                nopn.append("%s %s: %s прибираю (у «Каталозі» порожньо)" % (cid, c.get("key"), c["pn"]))
                new["pn"] = ""
        elif alt_raw:
            alt = [a.strip() for a in re.split(r"[,;]", re.sub(r"\s*\(.*?\)\s*", " ", alt_raw))]   # спершу прибрати (примітки, з комами), потім ділити
            new["pn_alt"] = [a for a in dict.fromkeys(alt) if a and npn(a) != npn(new.get("pn"))]
        price = re.sub(r"[^\d.]", "", col(r, "Ціна, $").replace(",", "."))
        if price and c.get("currency") == "UAH" and c.get("price"):
            pass                             # фіксована ціна в гривнях (скло, корпуси, маски — як на OLX) — $ з таблиці її не замінює
        elif price:
            p = float(price)
            new["price"], new["currency"] = (int(p) if p.is_integer() else p), "USD"
        diff = [k for k in sorted(set(c) | set(new)) if c.get(k) != new.get(k)]
        if not diff:
            continue
        print("~ %s  %s" % (cid, new.get("key")))
        for k in diff:
            print("    %s: %r -> %r" % (k, c.get(k), new.get(k)))
        changed += 1
        if apply:
            now = int(time.time())
            con.execute("INSERT INTO history (id,data,ts,ip) VALUES (?,?,?,?)", (cid, json.dumps(c, ensure_ascii=False), now, "catalog_sync"))
            con.execute("UPDATE products SET data=?, updated=? WHERE id=?", (json.dumps(new, ensure_ascii=False), now, cid))
    if exact:
        inrows = {cid for cid, _ in data}
        extra = sorted(i for i, c in cards.items() if not c.get("archived") and i not in inrows)
        print("\nРядки «Каталогу» без картки на сайті: %d" % len(unmatched))
        for x in unmatched: print("  " + x)
        print("Живі картки, яких немає в «Каталозі»: %d" % len(extra))
        for i in extra: print("  %s %s" % (i, cards[i].get("key")))
    if nopn:
        print("\nНомер був лише в картці, у «Каталозі» порожньо — прибираю:")
        for x in nopn: print("  " + x)
    if apply and changed:
        con.commit()
        (DATA / "publish").touch()
        print("catalog: оновлено карток: %d" % changed)
    elif not apply:
        print("\nКарток зі змінами: %d. Це попередній перегляд. Застосувати: python3 tools/catalog_sync.py %s --yes" % (changed, " ".join(a for a in sys.argv[1:] if a != "--yes")))


main()
