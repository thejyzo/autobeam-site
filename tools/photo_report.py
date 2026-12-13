#!/usr/bin/env python3
"""Read-only report: where card photos live and what the avto.pro feed sends. Python 3.6. Changes nothing.
Usage: python3 tools/photo_report.py"""
import csv, glob, io, json, os, sqlite3, time
from pathlib import Path

HOME = Path.home()
DB = os.environ.get("AB_DB", str(HOME / "autobeam_data/products.sqlite"))
WWW = HOME / "autobeam.com.ua/www"

rows = [(pid, json.loads(raw)) for pid, raw in sqlite3.connect(DB).execute("SELECT id, data FROM products ORDER BY id")]
live = [(pid, p) for pid, p in rows if p.get("show") and not p.get("archived")]
def kind(p):
    ph = p.get("photos") or []
    if not ph: return "без фото"
    olx = sum("olxcdn" in u for u in ph); own = sum(u.startswith("/media/") for u in ph)
    if olx and own: return "змішано"
    if olx: return "лише OLX"
    if own: return "лише свої"
    return "інше"
print("1) КАРТКИ: усього {}, видимих на сайті {}".format(len(rows), len(live)))
for name, sel in (("видимі", live), ("усі", rows)):
    c = {}
    for _, p in sel: c[kind(p)] = c.get(kind(p), 0) + 1
    print("   {}: {}".format(name, ", ".join("{} {}".format(k, v) for k, v in sorted(c.items()))))
olx_ids = [pid for pid, p in live if kind(p) in ("лише OLX", "змішано")]
print("   видимі з фото OLX:", " ".join(olx_ids[:40]) + (" …" if len(olx_ids) > 40 else ""))

miss = [(pid, u) for pid, p in live for u in p.get("photos") or [] if u.startswith("/media/") and not (WWW / u.lstrip("/")).exists()]
print("2) СВОЇ ФОТО, яких НЕМАЄ на диску: {}".format(len(miss)), "; ".join("{} {}".format(a, b) for a, b in miss[:10]))

feeds = glob.glob(str(WWW / "feeds" / "avtopro-*.csv"))
print("3) ФІД avto.pro:", "не знайдено" if not feeds else "")
for f in feeds:
    age = (time.time() - os.path.getmtime(f)) / 3600
    data = list(csv.reader(io.StringIO(Path(f).read_text(encoding="utf-8-sig")), delimiter=";"))
    head, body = data[0], data[1:]
    ph = head.index("Фото") if "Фото" in head else -1
    withp = [r for r in body if ph >= 0 and len(r) > ph and r[ph].strip()]
    olx = [r for r in withp if "olxcdn" in r[ph]]
    print("   оновлено {:.1f} год тому; колонки: {}".format(age, " | ".join(head)))
    print("   рядків {}, з фото {}, з посиланнями OLX {}, фото колонка №{}".format(len(body), len(withp), len(olx), ph + 1))
    if withp: print("   приклад фото:", withp[0][ph][:160])
    if olx: print("   приклад OLX:", olx[0][1], olx[0][ph][:120])

log = HOME / "deploy.log"
if log.exists():
    print("4) ОСТАННІ ЗБІРКИ:"); print("   " + "   ".join(log.read_text(encoding="utf-8", errors="replace").splitlines(True)[-4:]))
