#!/usr/bin/env python3
"""Replace all photos of ONE existing card. Python 3.6.
Usage:  python3 tools/replace_photos.py data/cards/<name>.json          # preview: which card, old -> new photos
        python3 tools/replace_photos.py data/cards/<name>.json --yes    # apply

Spec: {"match": {"key": "<DATA position>", "pn": "<part number>"}, "photos_dir": "data/cards/<dir>"}
The card is found by key + part number (pn or pn_alt, dashes/spaces ignored); exactly one live card must match,
otherwise nothing is changed. Old photos are backed up to ~/autobeam_data/photo_backup/<id>-<time>/ and the
card history keeps the old list. New files get a fresh name prefix so browsers, OLX and avto.pro do not show
cached old pictures. After --yes: sh ~/autobeam_repo/deploy.sh (site + avto.pro feed), then
php tools/olx_publish.php <id> (preview) and --yes to update the OLX listing."""
import json, os, re, shutil, sqlite3, sys, time
from pathlib import Path

HOME = Path.home()
REPO = Path(__file__).resolve().parent.parent
DB = os.environ.get("AB_DB", str(HOME / "autobeam_data/products.sqlite"))
MEDIA = Path(os.environ.get("AB_MEDIA", str(HOME / "autobeam.com.ua/www/media")))
BACKUP = HOME / "autobeam_data/photo_backup"


def npn(s):
    s = re.sub(r"[^0-9A-Z]", "", str(s or "").upper())
    return s[1:] if re.match(r"^P\d{8}", s) else s


def nkey(k):
    return re.sub(r"\s+", " ", (k or "").replace("_", " ")).strip().lower()


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    arg = Path(sys.argv[1])
    spec = json.loads((arg if arg.is_absolute() else REPO / arg).read_text(encoding="utf-8"))
    apply = "--yes" in sys.argv
    key, pn = nkey(spec["match"]["key"]), npn(spec["match"]["pn"])
    con = sqlite3.connect(DB)
    rows = [(pid, json.loads(raw)) for pid, raw in con.execute("SELECT id, data FROM products ORDER BY id")]
    hits = [(pid, p) for pid, p in rows if not p.get("archived") and nkey(p.get("key")) == key
            and pn in [npn(p.get("pn"))] + [npn(x) for x in p.get("pn_alt") or []]]
    if len(hits) != 1:
        print("Знайдено карток: {} ({}) — має бути рівно одна, нічого не змінюю.".format(
            len(hits), ", ".join(pid for pid, _ in hits) or "жодної"))
        return
    cid, old = hits[0]
    pdir = REPO / spec["photos_dir"]
    pics = sorted(f for f in pdir.glob("*.jpg") if not f.name.endswith("_400.jpg"))
    if not pics:
        print("У {} немає фото.".format(pdir)); return
    tag = time.strftime("%y%m%d%H%M")
    urls = ["/media/{}/{}_{}".format(cid, tag, f.name) for f in pics]
    print("Картка {}: {} · {} · ціна {} · OLX {}".format(cid, old.get("key"), old.get("pn"), old.get("price"), old.get("olx_id") or "—"))
    print("   було фото: {}".format(len(old.get("photos") or [])))
    print("   стане фото: {} (з {})".format(len(pics), spec["photos_dir"]))
    if not apply:
        print("\nЦе попередній перегляд. Щоб застосувати, додайте --yes"); return

    dest = MEDIA / cid
    dest.mkdir(parents=True, exist_ok=True)
    bdir = BACKUP / "{}-{}".format(cid, tag)
    bdir.mkdir(parents=True, exist_ok=True)
    for f in dest.glob("*"):
        if f.is_file():
            shutil.move(str(f), str(bdir / f.name))
    for f in pics:
        shutil.copyfile(str(f), str(dest / "{}_{}".format(tag, f.name)))
        th = f.with_name(f.stem + "_400.jpg")
        if th.exists():
            shutil.copyfile(str(th), str(dest / "{}_{}".format(tag, th.name)))
    p = dict(old)
    p["photos"] = urls
    now = int(time.time())
    con.execute("INSERT INTO history (id,data,ts,ip) VALUES (?,?,?,?)", (cid, json.dumps(old, ensure_ascii=False), now, "replace_photos"))
    con.execute("UPDATE products SET data=?, updated=? WHERE id=?", (json.dumps(p, ensure_ascii=False), now, cid))
    con.commit()
    (Path(DB).parent / "publish").touch()
    print("Готово: {} — {} нових фото, старі збережено в {}".format(cid, len(pics), bdir))
    print("Далі: sh ~/autobeam_repo/deploy.sh force && php ~/autobeam_repo/tools/olx_publish.php {}".format(npn(old.get("pn")) or cid))


main()
