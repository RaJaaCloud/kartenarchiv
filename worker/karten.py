#!/usr/bin/env python3
"""Hilfsskript für den Auswertungslauf.

  python3 -I worker/karten.py neu [--limit N]    neue Karten auflisten und Fotos nach /tmp/karten/<id>/ laden
  python3 -I worker/karten.py update <id> <json>  Felder einer Karte setzen (JSON-Datei oder JSON-Text)
  python3 -I worker/karten.py stats               Überblick über den Bestand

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
    "outlook_note", "notes",
}


def req(method, path, body=None, extra=None, raw=False):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(URL + path, data=data, method=method, headers={**HEADERS, **(extra or {})})
    with urllib.request.urlopen(r, timeout=60) as resp:
        out = resp.read()
    return out if raw else (json.loads(out) if out else None)


def cmd_neu(limit):
    cards = req("GET", f"/rest/v1/cards?status=eq.neu&order=created_at.asc&limit={limit}&select=*")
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
    print(f"\n{len(cards)} neue Karte(n).", file=sys.stderr)


def cmd_update(card_id, payload):
    fields = json.load(open(payload)) if os.path.exists(payload) else json.loads(payload)
    bad = set(fields) - ALLOWED
    if bad:
        sys.exit(f"Unbekannte Felder: {sorted(bad)}")
    out = req("PATCH", f"/rest/v1/cards?id=eq.{card_id}", fields, {"Prefer": "return=representation"})
    print(json.dumps(out[0] if out else None, ensure_ascii=False, indent=1))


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
    elif a[0] == "stats":
        cmd_stats()
    else:
        sys.exit(__doc__)
