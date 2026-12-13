#!/usr/bin/env python3
"""Copy OLX-hosted card photos to our server as .jpg, for the avto.pro feed. Python 3.6.
avto.pro takes photo links only with a file extension (jpg/png) and splits a cell on ';' and ','.
OLX CDN links (".../image;s=1200x900;q=80") have neither an extension nor are ';'-free, so avto.pro
never attached them. Each OLX link is stored once as www/media/olx/<md5 of link>.jpg; build.py uses it.
Run from deploy.sh (only new links are downloaded). Usage: python3 tools/mirror_photos.py [--max N]"""
import hashlib, json, os, sqlite3, sys, urllib.request
from pathlib import Path

DB = os.environ.get("AB_DB", str(Path.home() / "autobeam_data/products.sqlite"))
MEDIA = Path(os.environ.get("AB_MEDIA", str(Path.home() / "autobeam.com.ua/www/media")))
PER_CARD = 5            # the feed sends at most 5 photos


def name(url):
    return hashlib.md5(url.encode("utf-8")).hexdigest() + ".jpg"


def main():
    limit = int(sys.argv[sys.argv.index("--max") + 1]) if "--max" in sys.argv else 400
    out = MEDIA / "olx"
    out.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(DB)
    got = bad = 0
    for (raw,) in con.execute("SELECT data FROM products"):
        p = json.loads(raw)
        for u in [x for x in p.get("photos") or [] if "olxcdn.com" in x][:PER_CARD]:
            f = out / name(u)
            if f.exists() or got >= limit:
                continue
            try:
                req = urllib.request.Request(u, headers={"Accept": "image/jpeg,image/*;q=0.5", "User-Agent": "Mozilla/5.0 AutoBeam"})
                data = urllib.request.urlopen(req, timeout=20).read()
            except Exception as e:
                bad += 1
                print("помилка", p.get("id"), u[:60], e)
                continue
            if data[:3] != b"\xff\xd8\xff":          # not a JPEG (e.g. webp) -> skip, avto.pro wants one extension
                bad += 1
                print("не jpg", p.get("id"), u[:60])
                continue
            tmp = f.with_suffix(".part")
            tmp.write_bytes(data)
            tmp.rename(f)
            got += 1
    print("Фото OLX скопійовано: {}, помилок: {}, усього в {}: {}".format(got, bad, out, len(list(out.glob("*.jpg")))))


if __name__ == "__main__":
    main()
