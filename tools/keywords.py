#!/usr/bin/env python3
"""Блок ключових слів для опису фари (сайт + OLX), українською, російською, англійською, з варіантами написання.
Правило власника (30.11, 14.12.2026): у кожному оголошенні — максимально широкий блок ключовиків усіма мовами
і всіма варіантами написання (марка, модель, роки, сторона, тип світла, номери), без заголовка, через порожній рядок
після тексту. Опис разом з блоком — до 9000 символів (ліміт OLX).

Використання:
  python3 tools/keywords.py data/cards/<spec>.json      # надрукувати блок для картки зі специфікації
  у publish_card.py: якщо в description є {KEYWORDS} — підставляється цей блок автоматично.

Написання моделей/марок: data/keywords.json ("brands", "models") — доповнювати при кожній новій моделі."""
import json, re, sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
KW = json.loads((REPO / "data" / "keywords.json").read_text(encoding="utf-8"))
LIMIT = 9000

PART = {  # що це за деталь
    "Фара": ["фара", "передня фара", "фара головного світла", "головна фара", "оптика", "автофара",
             "передняя фара", "фара головного света", "headlight", "headlamp", "head light", "head lamp",
             "front light", "headlight assembly", "headlamp assembly"],
    "Ліхтар": ["ліхтар", "задній ліхтар", "стоп", "фонарь", "задний фонарь", "стоп-сигнал",
               "tail light", "taillight", "tail lamp", "rear light"],
}
SIDE = {
    "Права": (["права", "правая", "правий", "правый", "пасажирська", "пассажирская", "справа"],
              ["right", "RH", "passenger side", "right side"]),
    "Ліва": (["ліва", "левая", "лівий", "левый", "водійська", "водительская", "зліва", "слева"],
             ["left", "LH", "driver side", "left side"]),
}
LIGHT = {  # ключі шукаються в trim/title (без регістру)
    "full led": ["Full LED", "фул лед", "full-led", "повністю LED", "полностью LED"],
    "led": ["LED", "лед", "світлодіодна", "светодиодная", "діодна", "диодная"],
    "reflector": ["рефлектор", "рефлекторна", "рефлекторная", "reflector", "без лінзи", "без линзы"],
    "projector": ["лінза", "лінзована", "линза", "линзованная", "projector"],
    "halogen": ["галоген", "галогенна", "галогенная", "halogen"],
    "xenon": ["ксенон", "ксенонова", "ксеноновая", "xenon", "HID"],
    "afs": ["AFS", "адаптивна", "адаптивная", "адаптив", "поворотна", "поворотная", "adaptive"],
    "drl": ["ДХО", "ДХВ", "DRL", "денні ходові вогні", "дневные ходовые огни"],
}
COMMON = ["оригінал", "оригинал", "OEM", "genuine", "original", "б/в", "б/у", "бу", "вживана", "used",
          "USA", "США", "з США", "из США", "US spec", "американська", "американская",
          "розборка", "разборка", "авторозборка", "авторазборка", "шрот", "запчастини", "запчасти", "auto parts",
          "купити", "купить", "ціна", "цена", "Україна", "Украина", "доставка Нова Пошта"]


def pn_variants(pns):
    out = []
    for p in pns:
        p = str(p or "").strip()
        if not p:
            continue
        flat = re.sub(r"[^0-9A-Za-z]", "", p).upper()
        parts = [x for x in re.split(r"[^0-9A-Za-z]+", p.upper()) if x]
        for v in (p.upper(), flat, " ".join(parts), "-".join(parts), flat.lower()):
            if v and v not in out:
                out.append(v)
    return out


def year_list(years):
    ys = [int(y) for y in re.findall(r"(20\d\d)", years or "")]
    if not ys:
        return [], []
    a, b = ys[0], ys[-1] if len(ys) > 1 else ys[0]
    if "+" in (years or "") and len(ys) == 1:
        b = a + 1
    each = list(range(a, b + 1))
    ranges = ["%d-%d" % (a, b), "%d–%d" % (a, b), "%02d-%02d" % (a % 100, b % 100), "%d %d" % (a, b)] if b > a else []
    return each, ranges


def build(card):
    """Групи ключовиків через порожній рядок (формат найкращих старих оголошень OLX, модернізований)."""
    brand, model = card.get("brand", ""), card.get("model", "")
    bm = "%s|%s" % (brand, model)
    b = KW.get("brands", {}).get(brand, [brand])
    m = KW.get("models", {}).get(bm, [model])
    full = KW.get("full", {}).get(bm, ["%s %s" % (brand, model)])
    trims = KW.get("trims", {}).get(bm, [])
    extra = KW.get("extra", {}).get(bm, [])
    f0, m0 = full[0], m[0]
    s_ua, s_en = SIDE.get(card.get("side", ""), ([], []))
    text = " ".join([card.get("trim", ""), card.get("title", ""), card.get("key", "")]).lower()
    light = [v for k, vs in LIGHT.items() if k in text for v in vs]
    adj = lambda x: x not in ("лінза", "линза") and (x[-1] in "аяі" or x in ("LED", "лед", "Full LED", "AFS", "DRL", "ДХО", "ДХВ"))
    fem = [x for x in s_ua if x[-1] in "аяі"]          # «права фара», не «правий фара»
    each, ranges = year_list(card.get("years", ""))
    pns = pn_variants([card.get("pn")] + list(card.get("pn_alt") or []))
    seen = set()

    def grp(items):
        out = []
        for x in items:
            x = (x or "").strip()
            if x and x.lower() not in seen:
                seen.add(x.lower()); out.append(x)
        return ", ".join(out)

    G = []
    G.append(grp(full + b + m + [f0 + " USA", m0 + " USA", f0.lower(), m0.lower()] + extra))
    G.append(grp(["%s %s" % (f, y) for f in full[:4] for y in each] + ["%s %s" % (f0, r) for r in ranges]
                 + ["%s %s" % (m0.lower(), y) for y in each]))
    if trims:
        G.append(grp(["%s %s" % (f0, t) for t in trims]))
    part = PART.get(card.get("kind") or "Фара", PART["Фара"])
    G.append(grp(["%s %s" % (p, f) for p in part[:6] for f in full[:4]]
                 + ["%s %s %s" % (sd, p, f0) for sd in fem[:2] for p in ("фара", "передня фара" if sd == fem[0] else "передняя фара")]
                 + ["%s фара %s" % (sd, f) for sd in fem for f in (m0.lower(), full[2] if len(full) > 2 else m0)]
                 + ["фара %s %s %s" % (f0, y, fem[0]) for y in each if fem]
                 + ["фара %s %s %s" % (m0, y, fem[1]) for y in each if len(fem) > 1]))
    if light:
        G.append(grp(["%s фара %s" % (l, f) for l in light if adj(l) for f in (f0, m0)]
                     + ["фара %s %s" % (f0, l) for l in light if not adj(l)]))
    G.append(grp(["%s %s %s" % (f, sd, h) for f in (f0, m0) for sd in s_en[:4] for h in ("headlight", "headlamp")]
                 + ["%s %s" % (f0, h) for h in ("LED headlight", "headlight assembly", "front lamp", "OEM headlight", "genuine headlight", "headlight USA")]
                 + ["%s headlight %d" % (m0.lower(), y) for y in each]))
    G.append(grp(["оригінал " + f0, "оригинал " + f0, "OEM " + f0, "автофара " + f0, "оптика " + f0, "головне світло " + f0,
                  "головной свет " + f0, "заміна фари " + f0, "замена фары " + f0, "фара після ДТП " + m0, "фара после ДТП " + m0,
                  "розборка " + f0, "разборка " + f0, "авторозборка " + f0, "шрот " + m0, "фара США " + f0, "фара з США " + f0,
                  "фара из США " + f0, "американська фара " + b[0], "американская фара " + b[0], "фара " + f0 + " купити",
                  "фара " + f0 + " купить", "б/в фара " + m0, "б/у фара " + m0]
                 + s_ua + s_en + light + COMMON))
    if pns:
        G.append("\n".join(pns + ["фара " + pns[0], "headlight " + pns[0], pns[0] + " " + f0]))
    return "\n\n".join(g for g in G if g)


def attach(description, card):
    """Підставити блок замість {KEYWORDS}, обрізавши під ліміт OLX."""
    if "{KEYWORDS}" not in (description or ""):
        return description
    room = LIMIT - len(description.replace("{KEYWORDS}", ""))
    block = build(card)
    while len(block) > room and "\n\n" in block:      # забагато — відкидаємо найменш важливі групи з кінця (крім номерів)
        parts = block.split("\n\n"); parts.pop(-2 if len(parts) > 2 else -1); block = "\n\n".join(parts)
    return description.replace("{KEYWORDS}", block)


if __name__ == "__main__":
    spec = json.loads((REPO / sys.argv[1]).read_text(encoding="utf-8"))
    card = dict(spec.get("set", {}), key=spec.get("key", ""))
    out = attach(card.get("description", "{KEYWORDS}"), card)
    print(out)
    print("\n— символів: %d (ліміт %d)" % (len(out), LIMIT), file=sys.stderr)
