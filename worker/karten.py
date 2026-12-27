#!/usr/bin/env python3
"""Hilfsskript für den Auswertungslauf.

  python3 -I worker/karten.py neu [--limit N]    neue Karten auflisten und Fotos nach /tmp/karten/<id>/ laden
  python3 -I worker/karten.py update <id> <json>  Felder einer Karte setzen (JSON-Datei oder JSON-Text)
  python3 -I worker/karten.py stats               Überblick über den Bestand
  python3 -I worker/karten.py zuschnitt <id>      Vorschläge: <seite>-auto.jpg und <seite>-raster.jpg in /tmp/karten/<id>/
  python3 -I worker/karten.py zuschnitt <id> <front|back> auto|"x1 y1 x2 y2 x3 y3 x4 y4"
                                                  zugeschnittenes Foto hochladen und an der Karte speichern
                                                  (Ecken in Prozent: oben-links, oben-rechts, unten-rechts, unten-links)

Der Schlüssel wird nicht im Code gespeichert: In der Cloud-Umgebung setzt der
Netzwerk-Proxy den Header "apikey" automatisch. Lokal: SUPABASE_KEY setzen.
"""
import json
import os
import sys
import urllib.request

URL = os.environ.get("SUPABASE_URL", "https://gowdyoksfbolpjqagegx.supabase.co")
KEY = os.environ.get("SUPABASE_KEY", "sb_secret_wird_vom_proxy_ersetzt")
HEADERS = {"apikey": KEY, "Content-Type": "application/json"}
PHOTO_DIR = "/tmp/karten"

ALLOWED = {
    "status", "question", "theme", "name", "set_name", "set_code", "card_number", "number_sort",
    "year", "rarity", "variant", "language", "condition", "identification_confidence",
    "value_eur", "value_low_eur", "value_high_eur", "value_sources", "valued_at",
    "authenticity_pct", "authenticity_note", "grading_recommendation", "grading_expected_grade",
    "grading_value_after_eur", "grading_note", "outlook_5y", "outlook_10y", "outlook_20y",
    "outlook_note", "notes", "todo_hinweis",
}


def req(method, path, body=None, extra=None, raw=False):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(URL + path, data=data, method=method, headers={**HEADERS, **(extra or {})})
    with urllib.request.urlopen(r, timeout=60) as resp:
        out = resp.read()
    return out if raw else (json.loads(out) if out else None)


def cmd_neu(limit):
    cards = req("GET", f"/rest/v1/cards?status=eq.neu&order=created_at.asc&limit={limit}&select=*")
    for c in req("GET", "/rest/v1/cards?status=neq.neu&select=*&or=(front_path.not.like.*zugeschnitten*,back_path.not.like.*zugeschnitten*)"):
        if len(cards) >= limit:
            break
        c["_nur_zuschnitt"] = True  # Foto wurde ersetzt: nur zuschneiden, nicht neu bewerten
        cards.append(c)
    for c in cards:
        d = os.path.join(PHOTO_DIR, c["id"])
        os.makedirs(d, exist_ok=True)
        c["_fotos"] = {}
        for k in ("front", "back", "pack", "receipt"):
            p = c.get(f"{k}_path")
            if not p:
                continue
            f = os.path.join(d, f"{k}.jpg")
            with open(f, "wb") as fh:
                fh.write(req("GET", f"/storage/v1/object/karten/{p}", raw=True))
            c["_fotos"][k] = f
    # Bestehende, bewertete Karten mit gleicher Nummer als Hinweis für Duplikate
    print(json.dumps(cards, ensure_ascii=False, indent=1))
    print(f"\n{len(cards)} Karte(n), davon {sum(1 for c in cards if c.get('_nur_zuschnitt'))} nur zum Zuschneiden.", file=sys.stderr)


def cmd_update(card_id, payload):
    fields = json.load(open(payload)) if os.path.exists(payload) else json.loads(payload)
    bad = set(fields) - ALLOWED
    if bad:
        sys.exit(f"Unbekannte Felder: {sorted(bad)}")
    out = req("PATCH", f"/rest/v1/cards?id=eq.{card_id}", fields, {"Prefer": "return=representation"})
    print(json.dumps(out[0] if out else None, ensure_ascii=False, indent=1))


def _original(card, side):
    import re
    cur = card.get(f"{side}_path")
    m = re.search(rf"Originalfoto {side}: (\S+)", card.get("notes") or "")
    p = cur if (cur and "zugeschnitten" not in cur) or not m else m.group(1)
    if not p:
        return None, None
    return p, req("GET", f"/storage/v1/object/karten/{p}", raw=True)


def cmd_zuschnitt(card_id, side=None, spec=None):
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import zuschnitt as z
    card = req("GET", f"/rest/v1/cards?id=eq.{card_id}&select=*")[0]
    d = os.path.join(PHOTO_DIR, card_id)
    os.makedirs(d, exist_ok=True)
    if side is None:
        for sd in ("front", "back"):
            p, data = _original(card, sd)
            if not data:
                continue
            if "zugeschnitten" in (card.get(f"{sd}_path") or ""):
                print(f"{sd}: schon zugeschnitten ({p})")
                continue
            z.grid_preview(data, os.path.join(d, f"{sd}-raster.jpg"))
            out = z.crop_card(data)
            if out:
                open(os.path.join(d, f"{sd}-auto.jpg"), "wb").write(out)
                print(f"{sd}: Vorschlag {d}/{sd}-auto.jpg, Raster {d}/{sd}-raster.jpg")
            else:
                print(f"{sd}: keine Karte automatisch gefunden, Raster {d}/{sd}-raster.jpg")
        return
    p, data = _original(card, side)
    out = z.crop_card(data) if spec == "auto" else z.crop_with_corners(data, [float(x) for x in spec.replace(",", " ").split()])
    if not out:
        sys.exit("Zuschnitt fehlgeschlagen")
    import time
    new = f"{card_id}/{side}-zugeschnitten-{int(time.time())}.jpg"
    r = urllib.request.Request(URL + f"/storage/v1/object/karten/{new}", data=out, method="POST",
                               headers={"apikey": KEY, "Content-Type": "image/jpeg"})
    urllib.request.urlopen(r, timeout=60).read()
    import re
    notes = re.sub(rf"\n?Originalfoto {side}: \S+", "", card.get("notes") or "").strip("\n")
    marker = f"Originalfoto {side}: {p}"
    fields = {f"{side}_path": new, "notes": (notes + "\n" if notes else "") + marker}
    req("PATCH", f"/rest/v1/cards?id=eq.{card_id}", fields)
    print(f"{side}: gespeichert als {new} (Original bleibt erhalten)")


def cmd_stats():
    cards = req("GET", "/rest/v1/cards?select=status,theme,value_eur")
    from collections import Counter
    print("Karten:", len(cards))
    print("Status:", dict(Counter(c["status"] for c in cards)))
    print("Themen:", dict(Counter(c["theme"] for c in cards)))
    print("Gesamtwert:", round(sum(float(c["value_eur"] or 0) for c in cards), 2), "EUR")


if __name__ == "__main__":
    a = sys.argv[1:]
    if not a:
        sys.exit(__doc__)
    if a[0] == "neu":
        cmd_neu(int(a[2]) if len(a) > 2 and a[1] == "--limit" else 25)
    elif a[0] == "update" and len(a) == 3:
        cmd_update(a[1], a[2])
    elif a[0] == "zuschnitt" and len(a) in (2, 4):
        cmd_zuschnitt(a[1], *(a[2:4] if len(a) == 4 else []))
    elif a[0] == "stats":
        cmd_stats()
    else:
        sys.exit(__doc__)
