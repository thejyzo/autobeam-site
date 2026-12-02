#!/usr/bin/env python3
"""Rename / split cards by DATA key — cards matched by key (+ part number), never by AB id. Python 3.6.
Usage:  python3 tools/cards_split.py data/fixes/<file>.json          # dry run: before -> after
        python3 tools/cards_split.py data/fixes/<file>.json --yes    # apply (history + publish)
JSON: [{"match": {"key": "...", "pn": "..."}, "set": {...}},                  # change an existing card
       {"clone": {"key": "...", "pn": "..."}, "set": {"key": "...", ...}},   # new card copied from one (no photos/OLX/avto.pro)
       {"match": {"id": "AB-0129", "key": "..."}, "archive": true}]          # hide a duplicate (archived, off the site)
"id" may be given together with "key" (both must match — the live server numbering). Archived cards are never matched.
A step is skipped if its target key already has a card (safe to re-run).
"""
import json, os, re, sqlite3, sys, time
from pathlib import Path

DB = os.environ.get("AB_DB", str(Path.home() / "autobeam_data/products.sqlite"))
norm = lambda s: re.sub(r"[^0-9A-Z]", "", str(s or "").upper())
nkey = lambda s: re.sub(r"\s+", " ", str(s or "").replace("_", " ")).strip().lower()

def find(cards, m):
    hit = [c for c in cards if nkey(c.get("key")) == nkey(m["key"]) and c.get("show", True) and not c.get("archived")]
    if m.get("id"):
        hit = [c for c in hit if c.get("id") == m["id"]]
    if m.get("pn"):
        hit = [c for c in hit if norm(m["pn"]) in {norm(c.get("pn"))} | {norm(x) for x in c.get("pn_alt") or []}]
    return hit

def main():
    if len(sys.argv) < 2: sys.exit(__doc__)
    steps = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    apply = "--yes" in sys.argv
    con = sqlite3.connect(DB)
    load = lambda: [json.loads(r[0]) for r in con.execute("SELECT data FROM products")]
    for st in steps:
        cards = load()
        if st.get("archive"): st.setdefault("set", {}).update(archived=True)
        tgt = st["set"].get("key")
        if tgt and find(cards, {"key": tgt}):
            print("== вже є картка на «{}» — пропускаю".format(tgt)); continue
        src = st.get("match") or st.get("clone")
        hit = find(cards, src)
        if len(hit) != 1:
            print("!! {}«{}»{}: знайдено {} карток — пропускаю".format(src.get("id", "") + " " if src.get("id") else "", src["key"], " / " + src["pn"] if src.get("pn") else "", len(hit))); continue
        old = hit[0]
        if "match" in st:
            new = dict(old); new.update(st["set"]); cid = old["id"]
            print("{} {}  {}".format("x" if st.get("archive") else "~", cid, old.get("key")))
        else:
            cid = "AB-%04d" % (max(int(c["id"][3:]) for c in cards) + 1)
            new = dict(old, id=cid, photos=[], olx_id="", olx_active=False, olx_dupes=[], note="розділено з " + old["id"])
            new.update(st["set"])
            print("+ {}  (копія {})".format(cid, old["id"]))
        for k in sorted(set(old) | set(new)):
            if old.get(k) != new.get(k) and k not in ("note",):
                print("    {}: {!r} -> {!r}".format(k, old.get(k) if "match" in st else "", new.get(k)))
        if apply:
            now = int(time.time())
            if "match" in st:
                con.execute("UPDATE products SET data=?, updated=? WHERE id=?", (json.dumps(new, ensure_ascii=False), now, cid))
            else:
                con.execute("INSERT INTO products (id,data,updated) VALUES (?,?,?)", (cid, json.dumps(new, ensure_ascii=False), now))
            try:
                con.execute("INSERT INTO history (id, ts, data) VALUES (?,?,?)", (cid, now, json.dumps(old, ensure_ascii=False)))
            except sqlite3.Error:
                pass
            con.commit()
    if apply:
        (Path(DB).parent / "publish").touch(); print("✓ застосовано, сайт перебудується протягом 15 хв")
    else:
        print("(пробний запуск — нічого не змінено; додайте --yes)")

main()
