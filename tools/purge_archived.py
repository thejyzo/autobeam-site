#!/usr/bin/env python3
"""Delete old archived cards for good (owner 09.12.2026: «видали взагалі копії старі»). Python 3.6.
Usage:  python3 tools/purge_archived.py          # preview: what will be deleted
        python3 tools/purge_archived.py --yes    # delete: archived cards, their edit history and photo folders
Before deleting, one copy of the whole database is saved next to it (products.before-purge.sqlite) —
delete that file by hand once the site has been checked."""
import json, shutil, sqlite3, sys
from pathlib import Path

DATA = Path.home() / "autobeam_data"
DB = DATA / "products.sqlite"
con = sqlite3.connect(str(DB))
rows = [(i, json.loads(d)) for i, d in con.execute("SELECT id, data FROM products ORDER BY id")]
old = [(i, p) for i, p in rows if p.get("archived")]
live = [i for i, p in rows if not p.get("archived")]
print("Живих карток (лишаються): %d" % len(live))
print("Старих архівних карток (видаляються назавжди): %d" % len(old))
for i, p in old:
    print("  - %s  %s" % (i, p.get("key") or p.get("title") or ""))
if "--yes" not in sys.argv:
    print("\nЦе попередній перегляд, нічого не видалено. Видалити: python3 tools/purge_archived.py --yes"); sys.exit()
shutil.copy2(str(DB), str(DATA / "products.before-purge.sqlite"))
ids = [i for i, _ in old]
con.executemany("DELETE FROM products WHERE id=?", [(i,) for i in ids])
con.executemany("DELETE FROM history WHERE id=?", [(i,) for i in ids])
con.commit()
con.execute("VACUUM")
MEDIA = Path.home() / "autobeam.com.ua/www/media"
for i in ids:
    if (MEDIA / i).is_dir(): shutil.rmtree(str(MEDIA / i))
(DATA / "publish").touch()
print("\nВидалено карток: %d. Копія бази до видалення: %s" % (len(ids), DATA / "products.before-purge.sqlite"))
