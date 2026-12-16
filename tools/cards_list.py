#!/usr/bin/env python3
"""Compact list of cards for checking / migrating keys. Python 3.6.
Usage: python3 tools/cards_list.py "RAV4|Camry|Highlander"      (regex over key, case-insensitive)
Prints: id | key | pn (+alt) | side | photos | OLX | show/archived"""
import json, os, re, sqlite3, sys
from pathlib import Path
DB = os.environ.get("AB_DB", str(Path.home() / "autobeam_data/products.sqlite"))
args = [a for a in sys.argv[1:] if not a.startswith("--")]
rx = re.compile(args[0] if args else ".", re.I)
TEXT = "--text" in sys.argv   # + назва, модель, короткий опис і рядки опису з «Kuga/Куга» (для правок тексту)
rows = [json.loads(d) for (d,) in sqlite3.connect(DB).execute("SELECT data FROM products ORDER BY id")]
for p in rows:
    k = p.get("key") or ""
    if not rx.search(k): continue
    pns = " / ".join(x for x in [p.get("pn") or ""] + list(p.get("pn_alt") or []) if x) or "-"
    flags = ("" if p.get("show", True) else " HIDE") + (" ARCH" if p.get("archived") else "")
    print("{} | {} | {} | {} | ф{} | {}{}".format(p.get("id"), k, pns, p.get("side") or "-", len(p.get("photos") or []),
          "OLX" if p.get("olx_id") and p.get("olx_active") else "-", flags))
    if TEXT and not p.get("archived"):
        print("    model: {} | title: {} | short: {}".format(p.get("model"), p.get("title"), p.get("short")))
        for ln in (p.get("description") or "").split("\n"):
            if re.search(r"kuga|куга", ln, re.I): print("    desc: " + ln[:400])
