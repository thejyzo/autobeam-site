#!/usr/bin/env python3
"""Compact list of cards for checking / migrating keys. Python 3.6.
Usage: python3 tools/cards_list.py "RAV4|Camry|Highlander"      (regex over key, case-insensitive)
Prints: id | key | pn (+alt) | side | photos | OLX | show/archived"""
import json, os, re, sqlite3, sys
from pathlib import Path
DB = os.environ.get("AB_DB", str(Path.home() / "autobeam_data/products.sqlite"))
rx = re.compile(sys.argv[1] if len(sys.argv) > 1 else ".", re.I)
rows = [json.loads(d) for (d,) in sqlite3.connect(DB).execute("SELECT data FROM products ORDER BY id")]
for p in rows:
    k = p.get("key") or ""
    if not rx.search(k): continue
    pns = " / ".join(x for x in [p.get("pn") or ""] + list(p.get("pn_alt") or []) if x) or "-"
    flags = ("" if p.get("show", True) else " HIDE") + (" ARCH" if p.get("archived") else "")
    print("{} | {} | {} | {} | ф{} | {}{}".format(p.get("id"), k, pns, p.get("side") or "-", len(p.get("photos") or []),
          "OLX" if p.get("olx_id") and p.get("olx_active") else "-", flags))
