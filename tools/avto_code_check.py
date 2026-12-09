#!/usr/bin/env python3
"""Read-only: cards whose old avto.pro code differs from the part number and other numbers. Python 3.6.
The avto.pro feed sends avto_code when it is set, otherwise the part number."""
import json, re, sqlite3
from pathlib import Path
n = lambda s: re.sub(r"[^0-9A-Z]", "", str(s or "").upper())
con = sqlite3.connect(str(Path.home() / "autobeam_data/products.sqlite"))
k = 0
for cid, d in con.execute("SELECT id, data FROM products ORDER BY id"):
    p = json.loads(d)
    if p.get("archived") or not p.get("avto_code"): continue
    if n(p["avto_code"]) in {n(p.get("pn"))} | {n(x) for x in p.get("pn_alt") or []}: continue
    k += 1
    print("%s | %s | avto.pro: %s | номер: %s" % (cid, p.get("key"), p["avto_code"], p.get("pn") or "—"))
print("разом: %d" % k)
