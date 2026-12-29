#!/usr/bin/env python3
"""Karten aus dem Archiv auf eBay einstellen (Schritt 3, zunächst Einzelkarten).

  python3 -I worker/ebay.py offen              Karten mit Status „Wird eingestellt“ anzeigen
  python3 -I worker/ebay.py einstellen [<id>]  diese Karten auf eBay einstellen (Sofortkauf oder Auktion)
  python3 -I worker/ebay.py probe <id>         Angebot nur als Entwurf anlegen, prüfen und wieder löschen
  python3 -I worker/ebay.py beenden            Einzelangebote beenden, bei denen in der App der Haken „Verkaufen“ entfernt wurde
  python3 -I worker/ebay.py importieren <thema> <eBay-Nr> …  von Hand eingestellte Angebote als Karten ins Archiv
                                               (Fotos aus dem Angebot, Status „Wird ausgewertet“, Verkauf „Online“)
  python3 -I worker/ebay.py zahlen             Aufrufe, Beobachter, Gebote und Ende aller laufenden Angebote holen (auch von Hand eingestellte)
                                               und bei eBay geänderte Preise in die App übernehmen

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
    "toppschrome": {"label": "Topps Chrome", "category": "261328",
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


ANALYTICS = "https://api.ebay.com/oauth/api_scope/sell.analytics.readonly"
_token = None
has_analytics = False


def token():
    global _token, has_analytics
    if _token:
        return _token
    rows = sb("GET", "/rest/v1/ebay_connection?id=eq.1&select=client_id,client_secret,refresh_token")
    if not rows or not rows[0].get("refresh_token"):
        raise EbayError("Die App ist noch nicht mit eBay verbunden.")
    c = rows[0]
    basic = base64.b64encode(f"{c['client_id']}:{c['client_secret']}".encode()).decode()
    def get(scopes):
        return http("POST", EBAY + "/identity/v1/oauth2/token",
                    {"grant_type": "refresh_token", "refresh_token": c["refresh_token"], "scope": scopes},
                    {"Authorization": "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded"}, form=True)
    try:  # Aufrufzahlen gibt es erst nach erneutem Verbinden (005_ebay_zahlen.sql)
        t = get(SCOPES + " " + ANALYTICS)
        has_analytics = True
    except EbayError:
        t = get(SCOPES)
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
    if c.get("theme") in ("matchattax", "toppschrome") and club(c.get("name")):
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


def trading(call, inner):
    x = (f'<?xml version="1.0" encoding="utf-8"?><{call}Request xmlns="urn:ebay:apis:eBLBaseComponents">'
         f'{inner}</{call}Request>')
    r = urllib.request.Request(EBAY + "/ws/api.dll", data=x.encode(), method="POST", headers={
        "X-EBAY-API-IAF-TOKEN": token(), "X-EBAY-API-SITEID": "77", "X-EBAY-API-COMPATIBILITY-LEVEL": "1349",
        "X-EBAY-API-CALL-NAME": call, "Content-Type": "text/xml"})
    with urllib.request.urlopen(r, timeout=60) as resp:
        return resp.read().decode()


def tag(xml, name):
    m = re.search(f"<{name}[^>]*>([^<]*)</{name}>", xml)
    return m.group(1) if m else None


def views_of(ids):
    """Aufrufe je Angebot seit dem Einstellen (Analytics API, nur mit Lesezugriff)."""
    if not ids or not has_analytics:
        return {}
    import datetime
    import zoneinfo
    # eBay rechnet in US-Westküstenzeit: bis 9 Uhr deutscher Zeit ist „heute“ dort noch Zukunft
    today = datetime.datetime.now(zoneinfo.ZoneInfo("America/Los_Angeles")).date()
    start = today - datetime.timedelta(days=89)
    out = {}
    for i in range(0, len(ids), 200):
        part = ids[i:i + 200]
        f = (f"marketplace_ids:{{{MARKET}}},date_range:[{start:%Y%m%d}..{today:%Y%m%d}],"
             f"listing_ids:{{{'|'.join(part)}}}")
        try:
            r = ebay("GET", "/sell/analytics/v1/traffic_report?dimension=LISTING&metric=LISTING_VIEWS_TOTAL&filter="
                     + urllib.parse.quote(f))
        except EbayError as e:
            print("Aufrufe nicht verfügbar:", e)
            return None
        for rec in r.get("records", []):
            lid = rec["dimensionValues"][0]["value"]
            v = rec["metricValues"][0].get("value")
            out[lid] = int(v) if v is not None else None
    return out


def cmd_beenden():
    """Haken „Verkaufen“ entfernt bei laufendem Einzelangebot -> bei eBay beenden.
    Auktionen mit Geboten werden nicht beendet. Wurde schon verkauft, gilt der Verkauf."""
    cards = sb("GET", "/rest/v1/cards?select=*&sale_status=eq.online&for_sale=eq.false&listing_id=is.null")
    for c in cards:
        lid = c.get("ebay_listing_id")
        try:
            x = trading("GetItem", f"<ItemID>{lid}</ItemID><OutputSelector>SellingStatus</OutputSelector>"
                        "<OutputSelector>ListingType</OutputSelector>") if lid else ""
            sold = int(tag(x, "QuantitySold") or 0) if x else 0
            bids = int(tag(x, "BidCount") or 0) if x and tag(x, "ListingType") == "Chinese" else 0
            if sold:
                update_card(c["id"], {"sale_status": "verkauft", "for_sale": False, "sold_at": "now()",
                                      "sold_price_eur": float(tag(x, "CurrentPrice") or 0) or None, "sale_error": None})
                print(f"schon verkauft: {c['name']}")
                continue
            if bids:
                update_card(c["id"], {"for_sale": True, "sale_error": "Nicht beendet: Auf die Auktion wurde schon geboten."})
                print(f"nicht beendet (Gebote): {c['name']}")
                continue
            if tag(x, "ListingStatus") in ("Active", None) and c.get("ebay_offer_id"):
                ebay("POST", f"/sell/inventory/v1/offer/{c['ebay_offer_id']}/withdraw")
            elif tag(x, "ListingStatus") == "Active":  # von Hand bei eBay eingestellt
                call = "EndItem" if tag(x, "ListingType") == "Chinese" else "EndFixedPriceItem"
                r = trading(call, f"<ItemID>{lid}</ItemID><EndingReason>NotAvailable</EndingReason>")
                if tag(r, "Ack") not in ("Success", "Warning"):
                    raise EbayError(tag(r, "LongMessage") or "Beenden abgelehnt")
            update_card(c["id"], {"sale_status": "beendet", "sale_error": None})
            print(f"beendet: {c['name']}")
        except EbayError as e:
            update_card(c["id"], {"sale_error": f"Beenden bei eBay fehlgeschlagen: {e}"[:500]})
            print(f"fehler beim Beenden: {c.get('name')}: {e}")


ADMIN_ID = "18a320de-7d5a-43cd-ba7a-d21ecc0f0f0c"  # Ralf (rajaa@kartenarchiv.app)


def cmd_importieren(theme, ids):
    import uuid
    import time
    for lid in ids:
        if sb("GET", f"/rest/v1/cards?select=id&ebay_listing_id=eq.{lid}"):
            print("schon im Archiv verknüpft:", lid)
            continue
        x = trading("GetItem", f"<ItemID>{lid}</ItemID><DetailLevel>ReturnAll</DetailLevel>")
        if tag(x, "Ack") not in ("Success", "Warning"):
            print("GetItem fehlgeschlagen:", lid, tag(x, "LongMessage"))
            continue
        pics = re.findall(r"<PictureURL>([^<]+)</PictureURL>", x)
        cid = str(uuid.uuid4())
        paths = {}
        for side, url in zip(["front", "back"], pics[:2]):
            url = re.sub(r"s-l\d+\.", "s-l1600.", url.replace("&amp;", "&"))
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=60) as r:
                data = r.read()
            path = f"{cid}/{side}-{int(time.time())}.jpg"
            up = urllib.request.Request(f"{SB}/storage/v1/object/karten/{path}", data=data, method="POST",
                                        headers={"apikey": SB_KEY, "Content-Type": "image/jpeg"})
            urllib.request.urlopen(up, timeout=60).read()
            paths[f"{side}_path"] = path
        title = (tag(x, "Title") or "").replace("&amp;", "&")
        auction = tag(x, "ListingType") == "Chinese"
        row = {"id": cid, "created_by": ADMIN_ID, "status": "neu", "theme": theme, **paths,
               "notes": f"Aus eBay übernommen (Angebot {lid}): {title}",
               "for_sale": True, "sale_status": "online", "sale_platform": "ebay",
               "sale_format": "auktion" if auction else "festpreis",
               "sale_price_eur": float(tag(x, "StartPrice") or tag(x, "CurrentPrice") or 0) or None,
               "ebay_listing_id": lid, "listed_at": tag(x, "StartTime")}
        sb("POST", "/rest/v1/cards", row, {"Prefer": "return=minimal"})
        print("importiert:", lid, title, f"({len(paths)} Fotos)")


CARD_CATEGORIES = {"183454", "183455", "261328", "183050", "261329", "2536"}  # Sammelkarten


def active_listings():
    """Alle laufenden Angebote im eBay-Konto (auch von Hand eingestellte)."""
    import datetime
    out, page = [], 1
    while True:
        x = trading("GetMyeBaySelling", "<ActiveList><Include>true</Include><Pagination><EntriesPerPage>200</EntriesPerPage>"
                    f"<PageNumber>{page}</PageNumber></Pagination></ActiveList><DetailLevel>ReturnAll</DetailLevel>")
        if tag(x, "Ack") not in ("Success", "Warning"):
            raise EbayError("GetMyeBaySelling: " + (tag(x, "LongMessage") or "Fehler"))
        for it in re.findall(r"<Item>(.*?)</Item>", x, re.S):
            cat = re.search(r"category=(\d+)", it)
            left = re.match(r"P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", tag(it, "TimeLeft") or "")
            end = None
            if left and any(left.groups()):
                d, hh, mm, ss = (int(v or 0) for v in left.groups())
                end = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=d, hours=hh, minutes=mm, seconds=ss)).isoformat()
            out.append({"ebay_listing_id": tag(it, "ItemID"), "title": tag(it, "Title"), "image_url": tag(it, "GalleryURL"),
                        "start_at": tag(it, "StartTime"), "listing_type": tag(it, "ListingType"),
                        "category_id": cat.group(1) if cat else None, "watchers": int(tag(it, "WatchCount") or 0),
                        "bids": int(tag(it, "BidCount") or 0) if tag(it, "ListingType") == "Chinese" else None,
                        "current_price_eur": float(tag(it, "CurrentPrice") or 0) or None,
                        "end_at": end if tag(it, "ListingType") == "Chinese" else None, "ebay_status": "Active"})
        pages = int(tag(x, "TotalNumberOfPages") or 1)
        if page >= pages:
            return out
        page += 1


def preise_uebernehmen(rows):
    """Preis bei eBay geändert? Dann in der App übernehmen (nur Einzelkarten mit Sofortkauf).

    eBay gilt: Der Preis in der App wird überschrieben, bei eBay ändert sich nichts."""
    prices = {r["ebay_listing_id"]: r["current_price_eur"] for r in rows
              if r["listing_type"] != "Chinese" and r["current_price_eur"]}
    cards = sb("GET", "/rest/v1/cards?select=id,name,sale_price_eur,ebay_listing_id&sale_status=eq.online"
                      "&sale_format=eq.festpreis&listing_id=is.null&ebay_listing_id=not.is.null")
    for c in cards:
        new, old = prices.get(c["ebay_listing_id"]), c.get("sale_price_eur")
        if new is None or (old is not None and abs(float(old) - new) < 0.005):
            continue
        sb("PATCH", f"/rest/v1/cards?id=eq.{c['id']}&sale_status=eq.online&ebay_listing_id=eq.{c['ebay_listing_id']}",
           {"sale_price_eur": new}, {"Prefer": "return=minimal"})
        print(f"Preis übernommen: {c['name']}: {old} -> {new} EUR")


def cmd_zahlen():
    rows = [r for r in active_listings() if r["category_id"] in CARD_CATEGORIES or r["category_id"] is None]
    views = views_of([r["ebay_listing_id"] for r in rows])
    for r in rows:
        if views is not None:  # bei einem Fehler die zuletzt gespeicherten Aufrufe behalten
            r["views"] = views.get(r["ebay_listing_id"], 0) if has_analytics else None
        r["title"] = (r["title"] or "").replace("&amp;", "&")
        r["updated_at"] = "now()"
    try:
        if rows:
            sb("POST", "/rest/v1/ebay_stats?on_conflict=ebay_listing_id", rows,
               {"Prefer": "resolution=merge-duplicates,return=minimal"})
        # Nicht mehr laufende Angebote als beendet markieren (Verkauf/Ende kommt in Schritt 4)
        ids = ",".join(r["ebay_listing_id"] for r in rows) or "0"
        sb("PATCH", f"/rest/v1/ebay_stats?ebay_status=eq.Active&ebay_listing_id=not.in.({ids})",
           {"ebay_status": "Ended", "updated_at": "now()"}, {"Prefer": "return=minimal"})
    except EbayError as e:
        if "PGRST205" in str(e) or "PGRST204" in str(e):
            print("Tabelle ebay_stats fehlt noch oder ist alt (supabase/005_ebay_zahlen.sql).")
            return
        raise
    preise_uebernehmen(rows)
    print(f"{len(rows)} laufende Angebote aktualisiert" + ("" if has_analytics else " (ohne Aufrufe: bitte neu mit eBay verbinden)"))


if __name__ == "__main__":
    a = sys.argv[1:]
    if not a or a[0] not in ("offen", "einstellen", "probe", "zahlen", "beenden", "importieren"):
        print(__doc__)
        sys.exit(1)
    {"offen": lambda: cmd_offen(), "einstellen": lambda: cmd_einstellen(a[1] if len(a) > 1 else None),
     "probe": lambda: cmd_probe(a[1]), "zahlen": lambda: cmd_zahlen(), "beenden": lambda: cmd_beenden(),
     "importieren": lambda: cmd_importieren(a[1], a[2:])}[a[0]]()
