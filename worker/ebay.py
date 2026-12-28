#!/usr/bin/env python3
"""Karten aus dem Archiv auf eBay einstellen (Schritt 3, zunächst Einzelkarten).

  python3 -I worker/ebay.py offen              Karten mit Status „Wird eingestellt“ anzeigen
  python3 -I worker/ebay.py einstellen [<id>]  diese Karten auf eBay einstellen (Sofortkauf oder Auktion)
  python3 -I worker/ebay.py probe <id>         Angebot nur als Entwurf anlegen, prüfen und wieder löschen

Die Schlüssel stehen geschützt in der Tabelle ebay_connection (nur service_role).
In der Cloud-Umgebung setzt der Netzwerk-Proxy den Supabase-Header "apikey" automatisch.
Die Rahmenbedingungen (Versand, Zahlung, Rücknahme) und der Artikelstandort sind im
eBay-Konto angelegt und werden hier über ihre Namen gefunden.
"""
import base64
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

SB = os.environ.get("SUPABASE_URL", "https://gowdyoksfbolpjqagegx.supabase.co")
SB_KEY = os.environ.get("SUPABASE_KEY", "sb_secret_wird_vom_proxy_ersetzt")
EBAY = "https://api.ebay.com"
MARKET = "EBAY_DE"
LOCATION = "kartenarchiv"
SCOPES = " ".join("https://api.ebay.com/oauth/api_scope" + s for s in
                  ["", "/sell.inventory", "/sell.account", "/sell.fulfillment"])

# Versandvorlagen (Ralf, 28.12.2026): unter 20 € Brief, ab 20 € DHL Paket, über 500 € einzeln wählen
POLICY_BRIEF = "Kartenarchiv Brief Einzelkarte"
POLICY_GROSSBRIEF = "Kartenarchiv Großbrief Kartenpaket"
POLICY_PAKET = "Kartenarchiv DHL Paket ab 20 Euro"
POLICY_ZAHLUNG = "Kartenarchiv Zahlung"
POLICY_RUECKNAHME = "Kartenarchiv keine Rücknahme"

THEMES = {
    "pokemon": {"label": "Pokémon", "category": "183454",
                "aspects": {"Spiel": "Pokémon TCG", "Hersteller": "The Pokémon Company"}},
    "onepiece": {"label": "One Piece", "category": "183454",
                 "aspects": {"Spiel": "One Piece Card Game", "Hersteller": "Bandai"}},
    "matchattax": {"label": "Match Attax", "category": "261328",
                   "aspects": {"Sportart": "Fußball", "Hersteller": "Topps"}},
}
LANGS = {"de": "Deutsch", "en": "Englisch", "ja": "Japanisch", "zh": "Chinesisch", "fr": "Französisch",
         "it": "Italienisch", "es": "Spanisch"}
# Zustand -> eBay-Kartenzustand (Kategorie „Nicht bewertet“, Merkmal 40001)
CONDITION_IDS = [("mint", "400010"), ("near mint", "400010"), ("excellent", "400015"),
                 ("light played", "400016"), ("good", "400016"), ("played", "400017"), ("poor", "400017")]
CONDITION_TEXT = {"400010": "Nahezu neuwertig oder besser", "400015": "Leicht bespielt (Exzellent)",
                  "400016": "Gebraucht (Sehr gut)", "400017": "Stark bespielt",
                  "400011": "Exzellent", "400012": "Sehr gut", "400013": "Minderwertig"}
# Sportkarten (Match Attax, Kategorie 261328) haben andere Werte für dieselben Stufen
SPORT_CONDITION = {"400010": "400010", "400015": "400011", "400016": "400012", "400017": "400013"}


class EbayError(Exception):
    pass


def http(method, url, body=None, headers=None, form=False):
    data = None
    if body is not None:
        data = urllib.parse.urlencode(body).encode() if form else json.dumps(body).encode()
    r = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(r, timeout=60) as resp:
            out = resp.read()
            return json.loads(out) if out else None
    except urllib.error.HTTPError as e:
        text = e.read().decode(errors="replace")
        try:
            errs = json.loads(text).get("errors") or []
            text = "; ".join(x.get("longMessage") or x.get("message") or "" for x in errs) or text
        except ValueError:
            pass
        raise EbayError(f"{e.code}: {text[:500]}") from None


def sb(method, path, body=None, extra=None):
    return http(method, SB + path, body, {"apikey": SB_KEY, "Content-Type": "application/json", **(extra or {})})


_token = None


def token():
    global _token
    if _token:
        return _token
    rows = sb("GET", "/rest/v1/ebay_connection?id=eq.1&select=client_id,client_secret,refresh_token")
    if not rows or not rows[0].get("refresh_token"):
        raise EbayError("Die App ist noch nicht mit eBay verbunden.")
    c = rows[0]
    basic = base64.b64encode(f"{c['client_id']}:{c['client_secret']}".encode()).decode()
    t = http("POST", EBAY + "/identity/v1/oauth2/token",
             {"grant_type": "refresh_token", "refresh_token": c["refresh_token"], "scope": SCOPES},
             {"Authorization": "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded"}, form=True)
    _token = t["access_token"]
    return _token


def ebay(method, path, body=None):
    return http(method, EBAY + path, body, {"Authorization": "Bearer " + token(), "Content-Type": "application/json",
                                            "Content-Language": "de-DE", "Accept-Language": "de-DE"})


_policies = None


def policies():
    global _policies
    if _policies is None:
        _policies = {}
        for kind, key in [("fulfillment", "fulfillmentPolicyId"), ("payment", "paymentPolicyId"), ("return", "returnPolicyId")]:
            for p in ebay("GET", f"/sell/account/v1/{kind}_policy?marketplace_id={MARKET}").get(f"{kind}Policies", []):
                _policies[p["name"]] = p[key]
    return _policies


def policy(name):
    pid = policies().get(name)
    if not pid:
        raise EbayError(f"Rahmenbedingung „{name}“ fehlt im eBay-Konto.")
    return pid


def photo_url(path):
    """Kopie des Fotos in den öffentlichen Bucket „ebay“ legen (eBay holt die Bilder dort ab).
    Signierte Adressen sind für eBay zu lang (max. 500 Zeichen)."""
    req = urllib.request.Request(f"{SB}/storage/v1/object/karten/{urllib.parse.quote(path)}", headers={"apikey": SB_KEY})
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = resp.read()
    up = urllib.request.Request(f"{SB}/storage/v1/object/ebay/{urllib.parse.quote(path)}", data=data, method="POST",
                                headers={"apikey": SB_KEY, "Content-Type": "image/jpeg", "x-upsert": "true"})
    urllib.request.urlopen(up, timeout=60).read()
    return f"{SB}/storage/v1/object/public/ebay/{urllib.parse.quote(path)}"


def condition_id(c):
    text = (c.get("condition") or "").lower()
    for prefix, cid in CONDITION_IDS:
        if text.startswith(prefix):
            return cid
    return "400016"


def club(name):
    m = re.search(r"\(([^)]+)\)\s*$", name or "")
    return m.group(1) if m else None


def title_of(c, theme):
    parts = [c.get("name"), c.get("card_number"), c.get("set_code") or c.get("set_name"), theme["label"],
             LANGS.get(c.get("language"), "")]
    t = " ".join(p for p in parts if p)
    if len(t) > 80:
        t = " ".join(p for p in [c.get("name"), c.get("card_number"), theme["label"], LANGS.get(c.get("language"), "")] if p)
    return t[:80]


def esc(s):
    return (str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;"))


def description(c, theme, cond):
    rows = [("Karte", c.get("name")), ("Spiel", theme["label"]), ("Set", c.get("set_name")),
            ("Nummer", c.get("card_number")), ("Seltenheit", c.get("rarity")), ("Variante", c.get("variant")),
            ("Sprache", LANGS.get(c.get("language"))), ("Zustand", CONDITION_TEXT[cond]), ("Jahr", c.get("year"))]
    lis = "".join(f"<li><b>{esc(k)}:</b> {esc(v)}</li>" for k, v in rows if v)
    return (f"<p>{esc(c.get('name') or 'Sammelkarte')}</p><ul>{lis}</ul>"
            "<p>Die Fotos zeigen genau die Karte, die Du bekommst. Versand in Kartenhülle und Toploader.</p>"
            "<p>Privatverkauf aus unserer Familiensammlung, daher keine Rücknahme und keine Garantie.</p>")


def shipping_policy(price):
    if price > 500:
        raise EbayError("Karte über 500 €: Versand bitte einzeln festlegen (noch nicht automatisch).")
    return policy(POLICY_PAKET if price >= 20 else POLICY_BRIEF)


def build(c):
    theme = THEMES.get(c.get("theme"))
    if not theme:
        raise EbayError("Thema fehlt (Pokémon, One Piece oder Match Attax).")
    if not c.get("name"):
        raise EbayError("Name der Karte fehlt.")
    price = c.get("sale_price_eur")
    if price is None or float(price) <= 0:
        raise EbayError("Verkaufspreis fehlt.")
    price = float(price)
    imgs = [photo_url(p) for p in [c.get("front_path"), c.get("back_path")] if p]
    if not imgs:
        raise EbayError("Foto fehlt.")
    cond = condition_id(c)
    if theme["category"] == "261328":
        cond = SPORT_CONDITION[cond]
    aspects = {k: [v] for k, v in theme["aspects"].items()}
    if c.get("name"):
        aspects["Kartenname"] = [c["name"]]
    if c.get("set_name"):
        aspects["Set"] = [c["set_name"][:65]]
    if c.get("card_number"):
        aspects["Kartennummer"] = [c["card_number"]]
    if LANGS.get(c.get("language")):
        aspects["Sprache"] = [LANGS[c["language"]]]
    if c.get("theme") == "matchattax" and club(c.get("name")):
        aspects["Mannschaft"] = [club(c["name"])]
    if c.get("year"):
        aspects["Erscheinungsjahr"] = [str(c["year"])]
    item = {
        "availability": {"shipToLocationAvailability": {"quantity": 1}},
        "condition": "USED_VERY_GOOD",
        "conditionDescriptors": [{"name": "40001", "values": [cond]}],
        "product": {"title": title_of(c, theme), "description": description(c, theme, cond),
                    "aspects": aspects, "imageUrls": imgs},
    }
    auction = c.get("sale_format") == "auktion"
    lp = {"fulfillmentPolicyId": shipping_policy(price), "paymentPolicyId": policy(POLICY_ZAHLUNG),
          "returnPolicyId": policy(POLICY_RUECKNAHME)}
    if c.get("best_offer") and not auction:
        terms = {"bestOfferEnabled": True}
        if c.get("best_offer_min_eur"):
            terms["autoDeclinePrice"] = {"value": f"{float(c['best_offer_min_eur']):.2f}", "currency": "EUR"}
        lp["bestOfferTerms"] = terms
    money = {"value": f"{price:.2f}", "currency": "EUR"}
    offer = {
        "sku": sku(c), "marketplaceId": MARKET, "format": "AUCTION" if auction else "FIXED_PRICE",
        "availableQuantity": 1, "categoryId": theme["category"], "merchantLocationKey": LOCATION,
        "listingDescription": item["product"]["description"], "listingPolicies": lp,
        "listingDuration": "DAYS_7" if auction else "GTC",
        "pricingSummary": {"auctionStartPrice": money} if auction else {"price": money},
    }
    return item, offer


def sku(c):
    return "KA-" + c["id"]


def get_offers(sku_):
    try:
        return ebay("GET", f"/sell/inventory/v1/offer?sku={sku_}&marketplace_id={MARKET}")
    except EbayError as e:
        if str(e).startswith("404"):
            return {}
        raise


def card_query(card_id=None):
    q = "/rest/v1/cards?select=*&sale_status=eq.wird_eingestellt&listing_id=is.null"
    if card_id:
        q = f"/rest/v1/cards?select=*&id=eq.{card_id}"
    return sb("GET", q)


def update_card(cid, fields):
    sb("PATCH", f"/rest/v1/cards?id=eq.{cid}", fields, {"Prefer": "return=minimal"})


def cmd_offen():
    for c in card_query():
        print(json.dumps({k: c.get(k) for k in ["id", "name", "theme", "sale_price_eur", "sale_format", "best_offer"]},
                         ensure_ascii=False))


def cmd_einstellen(card_id=None):
    cards = card_query(card_id)
    if card_id and cards and cards[0].get("sale_status") != "wird_eingestellt":
        print("Karte hat nicht den Status „Wird eingestellt“.")
        return
    for c in cards:
        if c.get("sale_platform") not in (None, "ebay"):
            continue
        try:
            item, _ = build(c)
            ebay("PUT", f"/sell/inventory/v1/inventory_item/{sku(c)}", item)
            _, offer = build(c)
            old = [o for o in get_offers(sku(c)).get("offers", []) if o.get("status") == "UNPUBLISHED"]
            if old:
                oid = old[0]["offerId"]
                ebay("PUT", f"/sell/inventory/v1/offer/{oid}", offer)
            else:
                oid = ebay("POST", "/sell/inventory/v1/offer", offer)["offerId"]
            pub = ebay("POST", f"/sell/inventory/v1/offer/{oid}/publish")
            update_card(c["id"], {"sale_status": "online", "ebay_offer_id": oid, "ebay_listing_id": pub["listingId"],
                                  "listed_at": "now()", "sale_error": None})
            print(f"online: {c['name']} -> https://www.ebay.de/itm/{pub['listingId']}")
        except EbayError as e:
            update_card(c["id"], {"sale_status": "fehler", "sale_error": f"eBay: {e}"[:500]})
            print(f"fehler: {c.get('name')}: {e}")


def cmd_probe(card_id):
    c = sb("GET", f"/rest/v1/cards?select=*&id=eq.{card_id}")[0]
    c = {**c, "sale_price_eur": max(1.0, float(c.get("sale_price_eur") or c.get("value_eur") or 1))}
    s = "KA-PROBE-" + c["id"][:8]
    item, offer = build(c)
    offer["sku"] = s
    ebay("PUT", f"/sell/inventory/v1/inventory_item/{s}", item)
    oid = None
    try:
        oid = ebay("POST", "/sell/inventory/v1/offer", offer)["offerId"]
        fees = ebay("POST", "/sell/inventory/v1/offer/get_listing_fees", {"offers": [{"offerId": oid}]})
        print("Entwurf ok:", item["product"]["title"])
        print("Gebühren:", json.dumps(fees, ensure_ascii=False)[:800])
    finally:
        if oid:
            ebay("DELETE", f"/sell/inventory/v1/offer/{oid}")
        ebay("DELETE", f"/sell/inventory/v1/inventory_item/{s}")
        paths = [p for p in [c.get("front_path"), c.get("back_path")] if p]
        sb("DELETE", "/storage/v1/object/ebay", {"prefixes": paths})  # Probe-Kopien wieder entfernen


if __name__ == "__main__":
    a = sys.argv[1:]
    if not a or a[0] not in ("offen", "einstellen", "probe"):
        print(__doc__)
        sys.exit(1)
    {"offen": lambda: cmd_offen(), "einstellen": lambda: cmd_einstellen(a[1] if len(a) > 1 else None),
     "probe": lambda: cmd_probe(a[1])}[a[0]]()
