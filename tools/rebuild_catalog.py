#!/usr/bin/env python3
"""Rebuild the site catalog from the owner's reconciliation (tab «Позиції»). Python 3.6.
Usage:  php tools/olx_fetch.php data/fixes/<file>.json                 # 1) read the linked OLX adverts (read-only)
        python3 tools/rebuild_catalog.py data/fixes/<file>.json         # 2) preview: what changes on every card
        python3 tools/rebuild_catalog.py data/fixes/<file>.json --yes   # 3) apply (history kept, site rebuilds within 15 min)

File: [{"key": "<DATA position, as in Общая>", "card": "AB-0014" | "" (new card), "olx": "<advert id or IDxxxx>" | "", "pair": true|false}]
Rules (owner, 06.12.2026):
  * one listed position = one single-side card (left or right, never a pair card);
  * "pair": true — the OLX advert is a pair advert; the card links to it and uses its photos, but stays one side;
  * card fields (brand, model, years, side, trim…) are re-derived from the DATA position, the site text is built from them;
  * photos come from the OLX advert when the card has none or its photos belong to another advert; then mirror_photos.py copies them;
  * part number / price are taken from OLX only when the card has none;
  * only positions with an OLX advert go into the clean base now (photos and type are known); the rest wait for photos;
  * every other card is archived (off the site and the admin list; history kept, can be restored). OLX untouched.
  * later a sold position keeps its card: the site shows it «під замовлення» with the photos already in place.
"""
import json, os, re, sqlite3, sys, time
from pathlib import Path

HOME = Path.home()
sys.path.insert(0, str(Path(__file__).resolve().parent))
import make_db as m          # parse_acc: DATA position -> brand/model/years/side/trim
from audit import npn, pn_side

DB = os.environ.get("AB_DB", str(HOME / "autobeam_data/products.sqlite"))
FETCH = HOME / "autobeam_data/olx_fetch.json"
nkey = lambda s: re.sub(r"\s+", " ", str(s or "").replace("_", " ")).strip().lower()
SIDE = {"Ліва": "L", "Права": "R"}


def pick_pn(part_num, side):
    toks = [t for t in re.split(r"[\s,;/|]+", part_num or "") if len(npn(t)) >= 6]
    if not toks: return "", []
    own = [t for t in toks if pn_side(t) == side]
    if own: return own[0], [t for t in toks if t != own[0] and pn_side(t) != ("L" if side == "R" else "R")]
    return (toks[0], []) if len(toks) == 1 else ("", [])


def main():
    if len(sys.argv) < 2: sys.exit(__doc__)
    plan = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    apply = "--yes" in sys.argv
    olx = json.loads(FETCH.read_text(encoding="utf-8")) if FETCH.exists() else {}
    need = {p["olx"] for p in plan if p.get("olx")}
    miss = sorted(need - set(olx))
    if miss:
        print("!! Немає даних OLX для: " + ", ".join(miss) + "\n   Спершу: php tools/olx_fetch.php " + sys.argv[1] + "\n")
    con = sqlite3.connect(DB)
    cards = {r[0]: json.loads(r[1]) for r in con.execute("SELECT id, data FROM products")}
    nxt = max(int(i[3:7]) for i in cards) + 1
    keys, used, out = {}, set(), []
    skipped = []
    for p in plan:
        if not p.get("olx"):          # власник 06.12: у чисту базу — лише зрозумілі фари з оголошенням OLX (фото, тип відомі)
            skipped.append(p["key"]); continue
        k = nkey(p["key"])
        if k in keys: print("!! Позиція двічі у файлі: " + p["key"]); continue
        keys[k] = 1
        f = m.parse_acc(re.sub(r"\s+", " ", p["key"]).strip())
        a = olx.get(p.get("olx") or "")
        cid = p.get("card") or ""
        if cid and cid not in cards:
            print("!! {} немає в базі — буде створено нову картку для «{}»".format(cid, p["key"])); cid = ""
        if not cid:
            # картка з такою ж позицією вже є (жива чи в архіві) — беремо найстарішу, а не створюємо дубль (08.12: так наплодилось AB-0399…0518)
            same = sorted((i for i, x in cards.items() if nkey(x.get("key") or "") == k),
                          key=lambda i: ("звірка" not in (cards[i].get("note") or ""), i))
            if same:
                cid = same[0]
        if not cid:
            cid = "AB-%04d" % nxt; nxt += 1
            old = None
            c = dict(id=cid, pn="", pn_alt=[], title="", description="", short="", price="", currency="USD", state="Вживане", original="Оригінал",
                     photos=[], olx_id="", olx_active=False, olx_dupes=[], status_manual="", note="створено 06.12.2026 (звірка)")
        else:
            old = cards[cid]; c = dict(old)
        used.add(cid)
        c.update(key=re.sub(r"\s+", " ", p["key"]).strip(), kind=f["kind"], brand=f["brand"], model=f["mname"], body=f["body"],
                 years=f["years"], side=f["side"], trim=f["trim"], show=True)
        if f["kind"] in ("Скло фари", "Корпус фари", "Маска фари") and not c.get("status_manual"):
            c["status_manual"] = "В наявності"      # власник 06.12: скло й корпуси завжди в наявності, поки не нова партія
        if f["kind"] in ("Скло фари", "Корпус фари", "Маска фари"):
            c.setdefault("original", "Нова деталь"); c.setdefault("state", "Нове")   # нова, не оригінал; без слова «аналог» (власник 08.12)
        if c.get("archived"): c["archived"] = False
        if c.get("olx_dupes"): c["olx_dupes"] = []
        if c.get("status_manual") == "Приховати": c["status_manual"] = ""
        if a:
            same_ad = str(old.get("olx_id") or "") == a["id"] if old else False
            c["olx_id"], c["olx_active"] = a["id"], a.get("status") == "active"
            if a["images"] and (not c.get("photos") or not same_ad):
                c["photos"] = list(a["images"])
            if not c.get("pn"):
                pn, alt = pick_pn(a.get("part_num"), SIDE.get(f["side"], ""))
                if pn: c["pn"] = pn; c["pn_alt"] = [x for x in (c.get("pn_alt") or []) + alt if npn(x) != npn(pn)]
            if not c.get("price") and a.get("price"):
                c["price"], c["currency"] = a["price"], a.get("currency") or "USD"
        out.append((cid, old, c))
    hide = [c for i, c in cards.items() if i not in used and c.get("show", True) and not c.get("archived")]

    for cid, old, c in out:
        if old is None:
            print("+ {}  {}  · OLX {} · фото {}".format(cid, c["key"], c.get("olx_id") or "—", len(c.get("photos") or [])))
            continue
        d = [k for k in sorted(set(old) | set(c)) if old.get(k) != c.get(k) and k != "note"]
        if not d: print("= {}  {}".format(cid, c["key"])); continue
        print("~ {}  {}".format(cid, c["key"]))
        for k in d:
            a_, b_ = old.get(k), c.get(k)
            if k == "photos": a_, b_ = "%d шт." % len(a_ or []), "%d шт. (з OLX)" % len(b_ or [])
            print("    {}: {!r} -> {!r}".format(k, a_, b_))
    print("\nПоки не додаються (немає оголошення OLX / фото — додамо пізніше): {}".format(len(skipped)))
    print("  " + "; ".join(skipped))
    print("\nУсі інші картки — в архів (зникають із сайту й адмінки; історія лишається, можна повернути; OLX не чіпаємо): {}".format(len(hide)))
    print("  " + ", ".join(sorted(c["id"] for c in hide)))
    no_ph = [cid for cid, _, c in out if not c.get("photos")]
    print("\nНа сайті буде позицій: {} · без фото: {} ({})".format(len(out), len(no_ph), ", ".join(no_ph)))

    if not apply:
        print("\nЦе попередній перегляд, нічого не змінено. Щоб застосувати, додайте --yes"); return
    now = int(time.time())
    for cid, old, c in out:
        if old is None:
            con.execute("INSERT INTO products (id,data,updated) VALUES (?,?,?)", (cid, json.dumps(c, ensure_ascii=False), now))
        elif old != c:
            con.execute("INSERT INTO history (id,data,ts,ip) VALUES (?,?,?,?)", (cid, json.dumps(old, ensure_ascii=False), now, "rebuild_catalog"))
            con.execute("UPDATE products SET data=?, updated=? WHERE id=?", (json.dumps(c, ensure_ascii=False), now, cid))
    for c in hide:
        con.execute("INSERT INTO history (id,data,ts,ip) VALUES (?,?,?,?)", (c["id"], json.dumps(c, ensure_ascii=False), now, "rebuild_catalog"))
        h = dict(c, show=False, archived=True)
        con.execute("UPDATE products SET data=?, updated=? WHERE id=?", (json.dumps(h, ensure_ascii=False), now, c["id"]))
    con.commit()
    (Path(DB).parent / "publish").touch()
    print("\n✓ Застосовано. Далі: python3 tools/mirror_photos.py --yes  (копіює фото з OLX на сайт), потім ./deploy.sh force")


main()
