#!/usr/bin/env python3
"""Rename a DATA position on all its cards (key) and fix texts — e.g. wrong years. Python 3.6.
Usage:  python3 tools/rename_position.py data/fixes/<file>.json          # dry run: before -> after
        python3 tools/rename_position.py data/fixes/<file>.json --yes    # apply (history + publish)
JSON: [{"old_key": "...", "new_key": "...", "set": {"years": "..."},
        "replace": [["regex", "replacement"], ...]}]        # applied to title, short, description
Every live card whose key == old_key (case/spaces ignored) is changed; none found -> step is reported and skipped.
Old page addresses: add "old slug": "new slug" to data/redirects.json so links from Google / avto.pro keep working.
"""
import json, os, re, sqlite3, sys, time
from pathlib import Path

DB = os.environ.get("AB_DB", str(Path.home() / "autobeam_data/products.sqlite"))
nkey = lambda s: re.sub(r"\s+", " ", str(s or "").replace("_", " ")).strip().lower()
TEXT = ("title", "short", "description")


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    steps = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    apply = "--yes" in sys.argv
    con = sqlite3.connect(DB)
    n = 0
    for st in steps:
        rows = [(pid, json.loads(raw)) for pid, raw in con.execute("SELECT id, data FROM products")]
        hit = [(pid, p) for pid, p in rows if nkey(p.get("key")) == nkey(st["old_key"]) and not p.get("archived")]
        if not hit:
            print("-- «{}»: карток немає".format(st["old_key"])); continue
        for pid, old in hit:
            p = dict(old)
            p["key"] = st["new_key"]
            p.update(st.get("set", {}))
            for fld in TEXT:
                for rx, rep in st.get("replace", []):
                    p[fld] = re.sub(rx, rep, p.get(fld) or "")
            print("~ {}  «{}» -> «{}»".format(pid, old.get("key"), p["key"]))
            for k in sorted(set(old) | set(p)):
                if old.get(k) != p.get(k) and k != "key":
                    a, b = str(old.get(k)), str(p.get(k))
                    print("    {}: {!r} -> {!r}".format(k, a[:150], b[:150]))
            if apply:
                now = int(time.time())
                con.execute("UPDATE products SET data=?, updated=? WHERE id=?", (json.dumps(p, ensure_ascii=False), now, pid))
                try:
                    con.execute("INSERT INTO history (id, ts, data) VALUES (?,?,?)", (pid, now, json.dumps(old, ensure_ascii=False)))
                except sqlite3.Error:
                    pass
                con.commit()
            n += 1
    if apply and n:
        (Path(DB).parent / "publish").touch()
        print("✓ застосовано ({} карток), сайт перебудується — або одразу: sh ~/autobeam_repo/deploy.sh".format(n))
    elif not apply:
        print("(пробний запуск — нічого не змінено; додайте --yes)")


main()
