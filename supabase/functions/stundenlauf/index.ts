// Supabase Edge Function "stundenlauf"
// Stündliche Arbeit ohne KI, aufgerufen von der Datenbank (pg_cron, siehe supabase/009_stundenlauf.sql):
//   1. Gibt es neue Karten? Nur dann die KI-Auswertung bei Claude starten.
//   2. eBay: vorgemerkte Einzelkarten einstellen, abgewählte beenden,
//      Aufrufe/Beobachter/Gebote holen und bei eBay geänderte Preise übernehmen.
// Die eBay-Schritte entsprechen worker/ebay.py (einstellen, beenden, zahlen). Regeln immer an beiden Stellen ändern.
//
// Einrichtung im Supabase-Dashboard:
//   Edge Functions -> Deploy a new function -> Via Editor, Name "stundenlauf", diesen Text einfügen, Deploy.
//   In den Einstellungen der Funktion "Verify JWT" ausschalten (sie prüft selbst ein eigenes Kennwort).
//   Edge Functions -> Secrets: CLAUDE_FIRE_TOKEN = Token der geplanten Aufgabe bei Claude.
// Hier stehen keine Zugangsdaten, der Code ist öffentlich.

const env = (k: string) => Deno.env.get(k) || "";
const SB = "https://gowdyoksfbolpjqagegx.supabase.co";
function serverKey() {
  try {
    const k = JSON.parse(env("SUPABASE_SECRET_KEYS")).default;
    if (k) return k as string;
  } catch { /* älteres Projekt: siehe nächste Zeile */ }
  return env("SUPABASE_SERVICE_ROLE_KEY");
}
const SB_KEY = serverKey();
const SB_HEADERS: Record<string, string> = SB_KEY.startsWith("sb_")
  ? { apikey: SB_KEY }
  : { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY };

const FIRE_URL = "https://api.anthropic.com/v1/claude_code/routines/trig_01WtWHdAkkmaCTDaTZ5QpnLp/fire";
const MAX_KARTEN = 100; // so viele Karten schafft ein KI-Lauf höchstens
const ERNEUT_NACH_H = 3; // liegen gemeldete Karten danach immer noch da, noch einmal starten
const EINSTELLEN_BIS_MS = 80_000; // Supabase beendet die Funktion nach 150 Sekunden

const EBAY = "https://api.ebay.com";
const MARKET = "EBAY_DE";
const LOCATION = "kartenarchiv";
const SCOPE = "https://api.ebay.com/oauth/api_scope";
const SCOPES = ["", "/sell.inventory", "/sell.account", "/sell.fulfillment"].map((s) => SCOPE + s).join(" ");
const ANALYTICS = SCOPE + "/sell.analytics.readonly";

const POLICY_BRIEF = "Kartenarchiv Brief Einzelkarte";
const POLICY_PAKET = "Kartenarchiv DHL Paket ab 20 Euro";
const POLICY_ZAHLUNG = "Kartenarchiv Zahlung";
const POLICY_RUECKNAHME = "Kartenarchiv keine Rücknahme";

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;

const THEMES: Record<string, { label: string; category: string; aspects: Record<string, string> }> = {
  pokemon: { label: "Pokémon", category: "183454", aspects: { Spiel: "Pokémon TCG", Hersteller: "The Pokémon Company" } },
  onepiece: { label: "One Piece", category: "183454", aspects: { Spiel: "One Piece Card Game", Hersteller: "Bandai" } },
  matchattax: { label: "Match Attax", category: "261328", aspects: { Sportart: "Fußball", Hersteller: "Topps" } },
  toppschrome: { label: "Topps Chrome", category: "261328", aspects: { Sportart: "Fußball", Hersteller: "Topps" } },
};
const LANGS: Record<string, string> = {
  de: "Deutsch", en: "Englisch", ja: "Japanisch", zh: "Chinesisch", fr: "Französisch", it: "Italienisch", es: "Spanisch",
};
const CONDITION_IDS = [["mint", "400010"], ["near mint", "400010"], ["excellent", "400015"],
  ["light played", "400016"], ["good", "400016"], ["played", "400017"], ["poor", "400017"]];
const CONDITION_TEXT: Record<string, string> = {
  "400010": "Nahezu neuwertig oder besser", "400015": "Leicht bespielt (Exzellent)", "400016": "Gebraucht (Sehr gut)",
  "400017": "Stark bespielt", "400011": "Exzellent", "400012": "Sehr gut", "400013": "Minderwertig",
};
const SPORT_CONDITION: Record<string, string> = { "400010": "400010", "400015": "400011", "400016": "400012", "400017": "400013" };
const CARD_CATEGORIES = new Set(["183454", "183455", "261328", "183050", "261329", "2536"]);

// ---------- Hilfen ----------
const msg = (e: unknown) => String((e as Error)?.message || e);
const cut = (s: string, n: number) => [...s].slice(0, n).join("");

async function http(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : body instanceof URLSearchParams ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  let text = await r.text();
  if (r.ok) return text ? JSON.parse(text) : null;
  try {
    const errs = (JSON.parse(text).errors || []) as Obj[];
    text = errs.map((x) => x.longMessage || x.message || "").join("; ") || text;
  } catch { /* Text lassen */ }
  throw new Error(`${r.status}: ${cut(text, 500)}`);
}

const sb = (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) =>
  http(method, SB + path, body, { ...SB_HEADERS, "Content-Type": "application/json", ...extra });
const updateCard = (id: string, fields: Obj) =>
  sb("PATCH", `/rest/v1/cards?id=eq.${id}`, fields, { Prefer: "return=minimal" });

// ---------- 1. Neue Karten ----------
/** Was muss gemeldet werden? offen = alles Unerledigte, gemeldet = schon an die KI übergeben. */
export function planen(offen: string[], gemeldet: string[], gestartetAt: string | null, jetzt: number) {
  const bekannt = gemeldet.filter((k) => offen.includes(k)); // Erledigtes vergessen
  const frisch = offen.filter((k) => !bekannt.includes(k));
  const alt = !gestartetAt || jetzt - Date.parse(gestartetAt) > ERNEUT_NACH_H * 3600_000;
  const liegengeblieben = alt && bekannt.some((k) => k.startsWith("neu:"));
  return { bekannt, frisch, starten: frisch.length > 0 || liegengeblieben };
}

/** Neue Karten und ausgetauschte, noch nicht zugeschnittene Fotos. */
export async function offeneKarten() {
  const neu = await sb("GET", `/rest/v1/cards?select=id&status=eq.neu&order=created_at.asc&limit=${MAX_KARTEN}`) as Obj[];
  const roh = await sb("GET", "/rest/v1/cards?select=front_path,back_path&status=neq.neu" +
    "&or=(front_path.not.like.*zugeschnitten*,back_path.not.like.*zugeschnitten*)") as Obj[];
  const bilder = roh.flatMap((c) => [c.front_path, c.back_path]).filter((p) => p && !p.includes("zugeschnitten"));
  return [...neu.map((c) => "neu:" + c.id), ...bilder.map((p) => "bild:" + p)];
}

async function kartenPruefen(stand: Obj, probe: boolean) {
  const offen = await offeneKarten();
  const p = planen(offen, stand.gemeldet || [], stand.gestartet_at, Date.now());
  const neu = offen.filter((k) => k.startsWith("neu:")).length;
  if (probe) return `${neu} neue Karten, KI-Lauf ${p.starten ? "nötig" : "nicht nötig"} (nur Probe)`;
  const merken = (f: Obj) => sb("PATCH", "/rest/v1/stundenlauf?id=eq.1", f, { Prefer: "return=minimal" });
  if (!p.starten) {
    if (p.bekannt.length !== (stand.gemeldet || []).length) await merken({ gemeldet: p.bekannt });
    return `${neu} neue Karten, kein KI-Lauf nötig`;
  }
  await kiStarten();
  await merken({ gemeldet: offen, gestartet_at: new Date().toISOString() });
  return `${neu} neue Karten, KI-Lauf gestartet`;
}

async function kiStarten() {
  const token = env("CLAUDE_FIRE_TOKEN").trim();
  if (!token) throw new Error("CLAUDE_FIRE_TOKEN fehlt (Edge Functions -> Secrets)");
  await http("POST", FIRE_URL, {}, {
    Authorization: "Bearer " + token, "anthropic-version": "2023-06-01", "Content-Type": "application/json",
  });
}

// ---------- 2. eBay ----------
let ebayToken = "";
let hasAnalytics = false;
let policyIds: Record<string, string> | null = null;

async function anmelden() {
  ebayToken = "";
  policyIds = null;
  const c = (await sb("GET", "/rest/v1/ebay_connection?id=eq.1&select=client_id,client_secret,refresh_token") as Obj[])[0];
  if (!c?.refresh_token) return false;
  const get = (scope: string) =>
    http("POST", EBAY + "/identity/v1/oauth2/token",
      new URLSearchParams({ grant_type: "refresh_token", refresh_token: c.refresh_token, scope }),
      { Authorization: "Basic " + btoa(`${c.client_id}:${c.client_secret}`), "Content-Type": "application/x-www-form-urlencoded" });
  let t;
  try {
    t = await get(SCOPES + " " + ANALYTICS);
    hasAnalytics = true;
  } catch {
    t = await get(SCOPES);
    hasAnalytics = false;
  }
  ebayToken = t.access_token;
  return true;
}

const ebay = (method: string, path: string, body?: unknown) =>
  http(method, EBAY + path, body, {
    Authorization: "Bearer " + ebayToken, "Content-Type": "application/json", "Content-Language": "de-DE", "Accept-Language": "de-DE",
  });

async function trading(call: string, inner: string) {
  const r = await fetch(EBAY + "/ws/api.dll", {
    method: "POST",
    headers: {
      "X-EBAY-API-IAF-TOKEN": ebayToken, "X-EBAY-API-SITEID": "77", "X-EBAY-API-COMPATIBILITY-LEVEL": "1349",
      "X-EBAY-API-CALL-NAME": call, "Content-Type": "text/xml",
    },
    body: `<?xml version="1.0" encoding="utf-8"?><${call}Request xmlns="urn:ebay:apis:eBLBaseComponents">${inner}</${call}Request>`,
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) throw new Error(`${call}: HTTP ${r.status}`);
  return await r.text();
}
const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}[^>]*>([^<]*)</${name}>`))?.[1] ?? null;

async function policy(name: string) {
  if (!policyIds) {
    const all: Record<string, string> = {};
    for (const [kind, key] of [["fulfillment", "fulfillmentPolicyId"], ["payment", "paymentPolicyId"], ["return", "returnPolicyId"]]) {
      const r = await ebay("GET", `/sell/account/v1/${kind}_policy?marketplace_id=${MARKET}`);
      for (const p of r[`${kind}Policies`] || []) all[p.name] = p[key];
    }
    policyIds = all;
  }
  if (!policyIds[name]) throw new Error(`Rahmenbedingung „${name}“ fehlt im eBay-Konto.`);
  return policyIds[name];
}

/** Kopie des Fotos in den öffentlichen Bucket „ebay“ legen, eBay holt es dort ab. */
async function photoUrl(path: string) {
  const p = path.split("/").map(encodeURIComponent).join("/");
  const src = await fetch(`${SB}/storage/v1/object/karten/${p}`, { headers: SB_HEADERS, signal: AbortSignal.timeout(30_000) });
  if (!src.ok) throw new Error(`Foto nicht lesbar (${src.status})`);
  const up = await fetch(`${SB}/storage/v1/object/ebay/${p}`, {
    method: "POST", headers: { ...SB_HEADERS, "Content-Type": "image/jpeg", "x-upsert": "true" },
    body: await src.arrayBuffer(), signal: AbortSignal.timeout(30_000),
  });
  if (!up.ok) throw new Error(`Foto-Kopie fehlgeschlagen (${up.status})`);
  await up.text();
  return `${SB}/storage/v1/object/public/ebay/${p}`;
}

function titleOf(c: Obj, label: string) {
  const lang = LANGS[c.language] || "";
  const join = (a: unknown[]) => a.filter(Boolean).join(" ");
  let t = join([c.name, c.card_number, c.set_code || c.set_name, label, lang]);
  if ([...t].length > 80) t = join([c.name, c.card_number, label, lang]);
  return cut(t, 80);
}
const esc = (s: unknown) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function description(c: Obj, label: string, cond: string) {
  const rows = [["Karte", c.name], ["Spiel", label], ["Set", c.set_name], ["Nummer", c.card_number], ["Seltenheit", c.rarity],
    ["Variante", c.variant], ["Sprache", LANGS[c.language]], ["Zustand", CONDITION_TEXT[cond]], ["Jahr", c.year]];
  const lis = rows.filter(([, v]) => v).map(([k, v]) => `<li><b>${esc(k)}:</b> ${esc(v)}</li>`).join("");
  return `<p>${esc(c.name || "Sammelkarte")}</p><ul>${lis}</ul>` +
    "<p>Die Fotos zeigen genau die Karte, die Du bekommst. Versand in Kartenhülle und Toploader.</p>" +
    "<p>Privatverkauf aus unserer Familiensammlung, daher keine Rücknahme und keine Garantie.</p>";
}

export async function build(c: Obj, foto = photoUrl, regel = policy) {
  const theme = THEMES[c.theme];
  if (!theme) throw new Error("Thema fehlt (Pokémon, One Piece oder Match Attax).");
  if (!c.name) throw new Error("Name der Karte fehlt.");
  const price = Number(c.sale_price_eur ?? 0);
  if (!(price > 0)) throw new Error("Verkaufspreis fehlt.");
  if (price > 500) throw new Error("Karte über 500 €: Versand bitte einzeln festlegen (noch nicht automatisch).");
  const imgs: string[] = [];
  for (const p of [c.front_path, c.back_path]) if (p) imgs.push(await foto(p));
  if (!imgs.length) throw new Error("Foto fehlt.");
  const text = (c.condition || "").toLowerCase();
  let cond = CONDITION_IDS.find(([prefix]) => text.startsWith(prefix))?.[1] || "400016";
  if (theme.category === "261328") cond = SPORT_CONDITION[cond];

  const aspects: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(theme.aspects)) aspects[k] = [v];
  aspects["Kartenname"] = [c.name];
  if (c.set_name) aspects["Set"] = [cut(c.set_name, 65)];
  if (c.card_number) aspects["Kartennummer"] = [c.card_number];
  if (LANGS[c.language]) aspects["Sprache"] = [LANGS[c.language]];
  const club = c.name.match(/\(([^)]+)\)\s*$/)?.[1];
  if (theme.category === "261328" && club) aspects["Mannschaft"] = [club];
  if (c.year) aspects["Erscheinungsjahr"] = [String(c.year)];

  const item = {
    availability: { shipToLocationAvailability: { quantity: 1 } },
    condition: "USED_VERY_GOOD",
    conditionDescriptors: [{ name: "40001", values: [cond] }],
    product: { title: titleOf(c, theme.label), description: description(c, theme.label, cond), aspects, imageUrls: imgs },
  };
  const auction = c.sale_format === "auktion";
  const lp: Obj = {
    fulfillmentPolicyId: await regel(price >= 20 ? POLICY_PAKET : POLICY_BRIEF),
    paymentPolicyId: await regel(POLICY_ZAHLUNG),
    returnPolicyId: await regel(POLICY_RUECKNAHME),
  };
  if (c.best_offer && !auction) {
    lp.bestOfferTerms = { bestOfferEnabled: true };
    if (c.best_offer_min_eur) lp.bestOfferTerms.autoDeclinePrice = { value: Number(c.best_offer_min_eur).toFixed(2), currency: "EUR" };
  }
  const money = { value: price.toFixed(2), currency: "EUR" };
  const offer = {
    sku: "KA-" + c.id, marketplaceId: MARKET, format: auction ? "AUCTION" : "FIXED_PRICE",
    availableQuantity: 1, categoryId: theme.category, merchantLocationKey: LOCATION,
    listingDescription: item.product.description, listingPolicies: lp,
    listingDuration: auction ? "DAYS_7" : "GTC",
    pricingSummary: auction ? { auctionStartPrice: money } : { price: money },
  };
  return { item, offer };
}

async function einstellen(probe: boolean, start: number) {
  const cards = (await sb("GET", "/rest/v1/cards?select=*&sale_status=eq.wird_eingestellt&listing_id=is.null") as Obj[])
    .filter((c) => !c.sale_platform || c.sale_platform === "ebay");
  if (probe) return `${cards.length} Karten zum Einstellen`;
  let ok = 0, fehler = 0;
  for (const c of cards) {
    if (Date.now() - start > EINSTELLEN_BIS_MS) break; // Rest in der nächsten Stunde
    try {
      const { item, offer } = await build(c);
      const sku = offer.sku;
      await ebay("PUT", `/sell/inventory/v1/inventory_item/${sku}`, item);
      let offers: Obj[] = [];
      try {
        offers = (await ebay("GET", `/sell/inventory/v1/offer?sku=${sku}&marketplace_id=${MARKET}`)).offers || [];
      } catch (e) {
        if (!msg(e).startsWith("404")) throw e;
      }
      let oid = offers.find((o) => o.status === "UNPUBLISHED")?.offerId;
      if (oid) await ebay("PUT", `/sell/inventory/v1/offer/${oid}`, offer);
      else oid = (await ebay("POST", "/sell/inventory/v1/offer", offer)).offerId;
      const pub = await ebay("POST", `/sell/inventory/v1/offer/${oid}/publish`);
      await updateCard(c.id, {
        sale_status: "online", ebay_offer_id: oid, ebay_listing_id: pub.listingId, listed_at: "now()", sale_error: null,
      });
      ok++;
    } catch (e) {
      await updateCard(c.id, { sale_status: "fehler", sale_error: cut(`eBay: ${msg(e)}`, 500) });
      fehler++;
    }
  }
  return `${ok} eingestellt, ${fehler} Fehler, ${cards.length - ok - fehler} warten`;
}

/** Haken „Verkaufen“ entfernt: Angebot beenden. Auktionen mit Geboten laufen weiter, ein Verkauf gilt. */
async function beenden(probe: boolean) {
  const cards = await sb("GET", "/rest/v1/cards?select=*&sale_status=eq.online&for_sale=eq.false&listing_id=is.null") as Obj[];
  if (probe) return `${cards.length} Angebote zum Beenden`;
  let ok = 0, fehler = 0;
  for (const c of cards) {
    const lid = c.ebay_listing_id;
    try {
      const x = lid ? await trading("GetItem", `<ItemID>${lid}</ItemID><OutputSelector>SellingStatus</OutputSelector>` +
        "<OutputSelector>ListingType</OutputSelector>") : "";
      const auction = tag(x, "ListingType") === "Chinese";
      const status = tag(x, "ListingStatus");
      if (Number(tag(x, "QuantitySold") || 0)) {
        await updateCard(c.id, {
          sale_status: "verkauft", for_sale: false, sold_at: "now()",
          sold_price_eur: Number(tag(x, "CurrentPrice") || 0) || null, sale_error: null,
        });
      } else if (auction && Number(tag(x, "BidCount") || 0)) {
        await updateCard(c.id, { for_sale: true, sale_error: "Nicht beendet: Auf die Auktion wurde schon geboten." });
      } else {
        if ((status === "Active" || status === null) && c.ebay_offer_id) {
          await ebay("POST", `/sell/inventory/v1/offer/${c.ebay_offer_id}/withdraw`);
        } else if (status === "Active") { // von Hand bei eBay eingestellt
          const r = await trading(auction ? "EndItem" : "EndFixedPriceItem",
            `<ItemID>${lid}</ItemID><EndingReason>NotAvailable</EndingReason>`);
          if (!["Success", "Warning"].includes(tag(r, "Ack") || "")) throw new Error(tag(r, "LongMessage") || "Beenden abgelehnt");
        }
        await updateCard(c.id, { sale_status: "beendet", sale_error: null });
      }
      ok++;
    } catch (e) {
      await updateCard(c.id, { sale_error: cut(`Beenden bei eBay fehlgeschlagen: ${msg(e)}`, 500) });
      fehler++;
    }
  }
  return `${ok} beendet, ${fehler} Fehler beim Beenden`;
}

export async function activeListings() {
  const out: Obj[] = [];
  for (let page = 1; ; page++) {
    const x = await trading("GetMyeBaySelling", "<ActiveList><Include>true</Include><Pagination><EntriesPerPage>200</EntriesPerPage>" +
      `<PageNumber>${page}</PageNumber></Pagination></ActiveList><DetailLevel>ReturnAll</DetailLevel>`);
    if (!["Success", "Warning"].includes(tag(x, "Ack") || "")) throw new Error("GetMyeBaySelling: " + (tag(x, "LongMessage") || "Fehler"));
    for (const [, it] of x.matchAll(/<Item>([\s\S]*?)<\/Item>/g)) {
      const auction = tag(it, "ListingType") === "Chinese";
      const left = (tag(it, "TimeLeft") || "").match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
      let end: string | null = null;
      if (left && left.slice(1).some(Boolean)) {
        const [d, h, m, s] = left.slice(1).map((v) => Number(v || 0));
        end = new Date(Date.now() + (((d * 24 + h) * 60 + m) * 60 + s) * 1000).toISOString();
      }
      out.push({
        ebay_listing_id: tag(it, "ItemID"), title: (tag(it, "Title") || "").replace(/&amp;/g, "&"), image_url: tag(it, "GalleryURL"),
        start_at: tag(it, "StartTime"), listing_type: tag(it, "ListingType"),
        category_id: it.match(/category=(\d+)/)?.[1] ?? null, watchers: Number(tag(it, "WatchCount") || 0),
        bids: auction ? Number(tag(it, "BidCount") || 0) : null,
        current_price_eur: Number(tag(it, "CurrentPrice") || 0) || null,
        end_at: auction ? end : null, ebay_status: "Active",
      });
    }
    if (page >= Number(tag(x, "TotalNumberOfPages") || 1)) break;
  }
  return out.filter((r) => r.category_id === null || CARD_CATEGORIES.has(r.category_id));
}

/** Aufrufe je Angebot. null = gerade nicht abrufbar, dann die alten Werte behalten. */
export async function viewsOf(ids: string[]): Promise<Record<string, number | null> | null> {
  if (!ids.length || !hasAnalytics) return {};
  // eBay rechnet in US-Westküstenzeit
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date());
  const from = new Date(Date.parse(today + "T00:00:00Z") - 89 * 86400_000).toISOString().slice(0, 10);
  const out: Record<string, number | null> = {};
  for (let i = 0; i < ids.length; i += 200) {
    const f = `marketplace_ids:{${MARKET}},date_range:[${from.replaceAll("-", "")}..${today.replaceAll("-", "")}],` +
      `listing_ids:{${ids.slice(i, i + 200).join("|")}}`;
    try {
      const r = await ebay("GET", "/sell/analytics/v1/traffic_report?dimension=LISTING&metric=LISTING_VIEWS_TOTAL&filter=" + encodeURIComponent(f));
      for (const rec of r.records || []) {
        const v = rec.metricValues[0].value;
        out[rec.dimensionValues[0].value] = v == null ? null : Number(v);
      }
    } catch {
      return null;
    }
  }
  return out;
}

async function zahlen(probe: boolean) {
  const rows = await activeListings();
  const views = await viewsOf(rows.map((r) => r.ebay_listing_id));
  for (const r of rows) {
    if (views !== null) r.views = hasAnalytics ? (r.ebay_listing_id in views ? views[r.ebay_listing_id] : 0) : null;
    r.updated_at = "now()";
  }
  // Bei eBay geänderte Preise übernehmen (nur Einzelkarten mit Sofortkauf, eBay gilt)
  const prices = new Map(rows.filter((r) => r.listing_type !== "Chinese" && r.current_price_eur)
    .map((r) => [r.ebay_listing_id, r.current_price_eur as number]));
  const cards = await sb("GET", "/rest/v1/cards?select=id,sale_price_eur,ebay_listing_id&sale_status=eq.online" +
    "&sale_format=eq.festpreis&listing_id=is.null&ebay_listing_id=not.is.null") as Obj[];
  const neu = cards.filter((c) => {
    const p = prices.get(c.ebay_listing_id);
    return p !== undefined && (c.sale_price_eur == null || Math.abs(Number(c.sale_price_eur) - p) >= 0.005);
  });
  const text = `${rows.length} laufende Angebote, ${neu.length} neue Preise` + (views === null ? ", Aufrufe nicht verfügbar" : "");
  if (probe) return text;
  if (rows.length) {
    await sb("POST", "/rest/v1/ebay_stats?on_conflict=ebay_listing_id", rows, { Prefer: "resolution=merge-duplicates,return=minimal" });
  }
  const ids = rows.map((r) => r.ebay_listing_id).join(",") || "0";
  await sb("PATCH", `/rest/v1/ebay_stats?ebay_status=eq.Active&ebay_listing_id=not.in.(${ids})`,
    { ebay_status: "Ended", updated_at: "now()" }, { Prefer: "return=minimal" });
  for (const c of neu) {
    await sb("PATCH", `/rest/v1/cards?id=eq.${c.id}&sale_status=eq.online&ebay_listing_id=eq.${c.ebay_listing_id}`,
      { sale_price_eur: prices.get(c.ebay_listing_id) }, { Prefer: "return=minimal" });
  }
  return text;
}

// ---------- Ablauf ----------
/** modus: "lauf" (normal), "probe" (nur lesen, nichts ändern), "kitest" (einmal die KI-Auswertung starten) */
export async function lauf(modus: string, stand: Obj) {
  const start = Date.now();
  const probe = modus === "probe";
  const teile: string[] = [];
  const fehler: string[] = [];
  const schritt = async (name: string, f: () => Promise<string>) => {
    try {
      teile.push(await f());
    } catch (e) {
      fehler.push(`${name}: ${msg(e)}`);
    }
  };
  if (modus === "kitest") {
    await schritt("KI-Start", async () => { await kiStarten(); return "KI-Lauf gestartet (Test)"; });
  } else {
    await schritt("Karten", () => kartenPruefen(stand, probe));
    let verbunden = false;
    await schritt("eBay-Anmeldung", async () => {
      verbunden = await anmelden();
      return verbunden ? "eBay verbunden" : "eBay nicht verbunden";
    });
    if (verbunden) {
      await schritt("Einstellen", () => einstellen(probe, start));
      await schritt("Beenden", () => beenden(probe));
      await schritt("Zahlen", () => zahlen(probe));
    }
  }
  return { ergebnis: teile.join("; "), fehler: fehler.length ? cut(fehler.join("; "), 1000) : null };
}

const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "POST erwartet" }, 405);
  let stand: Obj;
  try {
    stand = (await sb("GET", "/rest/v1/stundenlauf?id=eq.1&select=*") as Obj[])[0];
  } catch {
    return json({ error: "Datenbank nicht erreichbar oder Tabelle fehlt" }, 500);
  }
  if (!stand?.kennwort || req.headers.get("x-stundenlauf") !== stand.kennwort) return json({ error: "nicht erlaubt" }, 401);
  const modus = (await req.json().catch(() => ({})))?.modus || "lauf";
  const r = await lauf(modus, stand);
  if (modus !== "probe") {
    await sb("PATCH", "/rest/v1/stundenlauf?id=eq.1", { letzter_lauf_at: "now()", ...r }, { Prefer: "return=minimal" }).catch(() => {});
  }
  return json(r);
});
