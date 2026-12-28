import { store, DEMO } from "./store.js?v=202612281320";
import { norm, matchCards, recognize } from "./ocr.js?v=202612281320";
import { createTrade, conditionRank } from "./tausch.js?v=202612281320";

// Wird von tools/version.sh gesetzt. Gibt es eine neuere Fassung, lädt die App sie selbst.
export const APP_VERSION = "202612281320";
async function checkUpdate() {
  try {
    const r = await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" });
    const { v } = await r.json();
    if (!v || v === APP_VERSION) return false;
    // Ein angefangenes Formular unter „Neu“ nicht verwerfen
    if (state.tab === "neu") return false;
    // Schutz gegen Endlos-Neuladen, falls der Server noch alte Dateien liefert
    if (new URLSearchParams(location.search).get("v") === v) return false;
    location.replace(`${location.pathname}?v=${v}`);
    return true;
  } catch { return false; }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkUpdate(); });

// ------------------------------------------------------------------
// Konstanten
// ------------------------------------------------------------------
const THEMES = [
  { id: "pokemon", label: "Pokémon", icon: "⚡" },
  { id: "onepiece", label: "One Piece", icon: "🏴‍☠️" },
  { id: "matchattax", label: "Match Attax", icon: "⚽" },
  { id: "toppschrome", label: "Topps Chrome", icon: "✨" },
];
const THEME_ORDER = { pokemon: 0, onepiece: 1, matchattax: 2, toppschrome: 3 };
const FOOTBALL = ["matchattax", "toppschrome"]; // Fußballkarten: Verein in Klammern, Saison über den Jahreswechsel
const ORIGINS = [
  { id: "keine_angabe", label: "Keine Angabe" },
  { id: "tausch", label: "Tausch" },
  { id: "kauf", label: "Kauf" },
];
const LANGS = [["de", "Deutsch"], ["en", "Englisch"], ["ja", "Japanisch"], ["zh", "Chinesisch"], ["fr", "Französisch"], ["it", "Italienisch"], ["es", "Spanisch"], ["andere", "Andere"]];
const CONDITIONS = ["Mint", "Near Mint", "Excellent", "Good", "Light Played", "Played", "Poor"];
const STATUS_LABEL = { neu: "Wird ausgewertet", frage: "Rückfrage", bewertet: "Bewertet" };
const SALE_STATUS = [
  ["vorgemerkt", "Zum Verkauf vorgemerkt"],
  ["wird_eingestellt", "Wird eingestellt"],
  ["online", "Online"],
  ["verkauft", "Verkauft"],
  ["beendet", "Angebot beendet"],
  ["fehler", "Fehler beim Einstellen"],
];
const SALE_LABEL = Object.fromEntries(SALE_STATUS);
const SALE_FORMATS = [["festpreis", "Sofortkauf"], ["auktion", "Auktion"]];
// Verkaufte Karten sind nicht mehr in der Sammlung.
const owned = (c) => c.sale_status !== "verkauft";

// ------------------------------------------------------------------
// To Do: offene Kleinigkeiten, die man selbst klären kann (aus den Kartendaten)
// key: zum Abhaken (wird in cards.todo_erledigt gespeichert); fix: verschwindet von selbst
// ------------------------------------------------------------------
const TODO_KAUFPREIS_AB = 10; // Kaufpreis nur bei wertvolleren Karten nachfragen
const shortHash = (s) => { let x = 0; for (const ch of String(s)) x = (x * 31 + ch.charCodeAt(0)) | 0; return (x >>> 0).toString(36); };
function cardTodos(c) {
  if (!owned(c)) return [];
  const done = new Set(c.todo_erledigt || []);
  const out = [];
  if (c.status === "frage") out.push({ frage: true, text: `Rückfrage: ${c.question || "Bitte Name und Nummer prüfen."}` });
  if (c.todo_hinweis) out.push({ key: `hinweis:${shortHash(c.todo_hinweis)}`, text: c.todo_hinweis, ok: "Erledigt" });
  if (c.status === "bewertet" && !c.condition) out.push({ text: "Zustand eintragen (unter „Bestimmung“)." });
  if (c.status === "bewertet" && c.identification_confidence != null && c.identification_confidence < 90)
    out.push({ key: "erkennung", text: `Angaben mit der Karte vergleichen (nur zu ${c.identification_confidence} % sicher erkannt).`, ok: "Passt" });
  if (c.status === "bewertet" && Number(c.value_eur) >= TODO_KAUFPREIS_AB && c.purchase_price == null && c.origin !== "tausch")
    out.push({ key: "kaufpreis", text: `Kaufpreis eintragen, falls bekannt (Wert ca. ${euro(c.value_eur)}).`, ok: "Weiß ich nicht" });
  return out.filter((t) => !t.key || !done.has(t.key));
}
function allTodos() {
  return sortCards(state.cards).flatMap((c) => cardTodos(c).map((t) => ({ ...t, c })));
}
function updateTodoBadge() {
  const n = allTodos().length;
  const b = document.getElementById("badge-todo");
  if (b) { b.hidden = !n; b.textContent = n; }
  const u = document.getElementById("btn-user");
  if (u && store.user) u.textContent = `${store.user.name}${n ? ` (${n})` : ""} ▾`;
}
async function tickTodo(c, key) {
  await store.updateCard(c.id, { todo_erledigt: [...new Set([...(c.todo_erledigt || []), key])] });
  await refresh();
}
function todoItem(t, { showCard = true } = {}) {
  return h("div", { class: "todo" },
    h("div", { class: "todo-main" },
      showCard ? h("button", { type: "button", class: "todo-card", onclick: () => go("karte", t.c.id) },
        t.c.name || "Neue Karte", t.c.card_number ? ` · Nr. ${t.c.card_number}` : "") : null,
      h("div", {}, t.text)),
    // Rückfragen direkt hier beantworten
    t.frage && showCard ? (() => {
      const ta = h("textarea", { rows: 2, placeholder: "Deine Antwort, z. B. Nr. 025/165" });
      return h("div", { class: "todo-answer" }, ta,
        h("button", { type: "button", class: "primary small", onclick: async (e) => {
          const answer = ta.value.trim();
          if (!answer) { toast("Bitte erst eine Antwort eintippen."); return; }
          e.currentTarget.disabled = true;
          try {
            await store.updateCard(t.c.id, { notes: [t.c.notes, `Antwort auf Rückfrage: ${answer}`].filter(Boolean).join("\n"), status: "neu", question: null });
            await refresh();
            toast("Danke! Claude schaut nochmal drauf.");
            go(state.tab, state.arg);
          } catch (err) { toast("Fehler: " + (err.message || err)); e.currentTarget.disabled = false; }
        } }, "Antwort senden"));
    })() : null,
    h("div", { class: "todo-actions" },
      showCard ? h("button", { type: "button", class: "secondary small", onclick: () => go("karte", t.c.id) }, "Öffnen") : null,
      t.key ? h("button", { type: "button", class: "secondary small", onclick: async (e) => {
        e.currentTarget.disabled = true;
        try { await tickTodo(t.c, t.key); go(state.tab, state.arg); } catch (err) { toast("Fehler: " + (err.message || err)); }
      } }, `✓ ${t.ok}`) : null));
}
function viewTodo() {
  const list = allTodos();
  $view.append(h("h2", { class: "page" }, "To Do"),
    h("p", { class: "hint" }, "Kleine offene Punkte, die Ihr selbst klären könnt. Erledigtes verschwindet von allein oder per Haken."),
    list.length ? h("div", { class: "todos" }, list.map((t) => todoItem(t))) : h("p", { class: "empty" }, "Alles erledigt. 👍"));
}

// ------------------------------------------------------------------
// Hilfsfunktionen
// ------------------------------------------------------------------
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else if (k === "checked" || k === "selected" || k === "disabled" || k === "hidden") el[k] = !!v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
const $view = document.getElementById("view");
const euro = (v) => v == null || v === "" ? "–" : Number(v).toLocaleString("de-DE", { style: "currency", currency: "EUR" });
const themeOf = (id) => THEMES.find((t) => t.id === id);
// "025/165" -> 25, "OP01-120" -> 120, "SV-P 045" -> 45
function numberSort(cardNumber) {
  const s = String(cardNumber ?? "");
  const m = s.includes("/") ? s.split("/")[0].match(/(\d+)\D*$/) : s.match(/(\d+)\D*$/);
  return m ? parseInt(m[1], 10) : null;
}
const num = (v) => (v === "" || v == null ? null : Number(String(v).replace(",", ".")));

function sortCards(cards) {
  return [...cards].sort((a, b) =>
    (THEME_ORDER[a.theme] ?? 9) - (THEME_ORDER[b.theme] ?? 9) ||
    (a.year ?? 9999) - (b.year ?? 9999) ||
    (a.number_sort ?? 99999) - (b.number_sort ?? 99999) ||
    String(a.card_number ?? "").localeCompare(String(b.card_number ?? ""), "de", { numeric: true }) ||
    String(a.name ?? "").localeCompare(String(b.name ?? ""), "de"));
}

// Gleiche Karte = gleiches Thema, Set, Nummer, Sprache und Variante.
function dupKey(c) {
  if (!c.theme || (!c.card_number && !c.name)) return null;
  const n = (s) => String(s ?? "").trim().toLowerCase();
  return [c.theme, n(c.set_code || c.set_name), n(c.card_number || c.name), n(c.language), n(c.variant)].join("|");
}
function dupCounts(cards) {
  const m = new Map();
  for (const c of cards) { if (!owned(c)) continue; const k = dupKey(c); if (k) m.set(k, (m.get(k) || 0) + 1); }
  return m;
}

function toast(msg, ms = 2600) {
  const t = h("div", { class: "toast" }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

async function setImg(img, path, thumb = false) {
  if (!path) return;
  const url = await store.photoUrl(path, thumb);
  if (url) img.src = url;
}

function lightbox(path) {
  const box = document.getElementById("lightbox");
  const img = box.querySelector("img");
  img.removeAttribute("src");
  setImg(img, path);
  box.hidden = false;
}
document.getElementById("lightbox").addEventListener("click", (e) => { e.currentTarget.hidden = true; });

// Die App zeigt die unbearbeiteten Originalfotos. Die zugeschnittenen Fassungen
// bleiben gespeichert; mit SHOW_ORIGINALS = false werden wieder diese angezeigt.
const SHOW_ORIGINALS = false;
function photoPath(c, side) {
  const cur = c[`${side}_path`];
  if (!SHOW_ORIGINALS || !cur) return cur;
  const m = String(c.notes ?? "").match(new RegExp(`Originalfoto ${side}: (\\S+)`));
  return m ? m[1] : cur;
}

// ------------------------------------------------------------------
// Zustand und Navigation
// ------------------------------------------------------------------
const state = { cards: [], listings: [], tab: "archiv", filter: "alle", series: "", search: "" };

async function refresh() {
  [state.cards, state.listings, state.ebayStats] = await Promise.all([store.listCards(), store.listListings(), store.listEbayStats()]);
  updateTodoBadge();
}

function go(tab, arg) {
  state.tab = tab;
  state.arg = arg;
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  window.scrollTo(0, 0);
  const views = { archiv: viewArchive, top: viewTop, neu: viewNew, doppelt: viewDuplicates, karte: viewCard, changelog: viewChangelog, todo: viewTodo, angebote: viewListings, verkauf: viewSale };
  $view.replaceChildren();
  views[tab](arg);
}
document.querySelectorAll("#tabs button").forEach((b) =>
  b.addEventListener("click", async () => { if (b.dataset.tab !== "neu") await refresh(); go(b.dataset.tab); }));

// ------------------------------------------------------------------
// Nach unten ziehen zum Aktualisieren
// ------------------------------------------------------------------
(() => {
  const ind = h("div", { class: "ptr" }, "↓ Zum Aktualisieren ziehen");
  document.body.append(ind);
  const LIMIT = 80;
  let startY = null, dist = 0, busy = false;
  const loggedIn = () => !document.getElementById("tabs").hidden;
  window.addEventListener("touchstart", (e) => {
    if (busy || !loggedIn() || window.scrollY > 0 || e.touches.length !== 1) { startY = null; return; }
    if (e.target.closest("input, textarea, select, #lightbox")) { startY = null; return; }
    startY = e.touches[0].clientY; dist = 0;
  }, { passive: true });
  window.addEventListener("touchmove", (e) => {
    if (startY == null) return;
    dist = Math.max(0, e.touches[0].clientY - startY);
    if (window.scrollY > 0) { dist = 0; }
    const d = Math.min(dist, LIMIT * 1.5);
    ind.style.transform = `translate(-50%, ${d - 40}px)`;
    ind.style.opacity = Math.min(1, d / LIMIT);
    ind.textContent = d >= LIMIT ? "↻ Loslassen zum Aktualisieren" : "↓ Zum Aktualisieren ziehen";
  }, { passive: true });
  window.addEventListener("touchend", async () => {
    if (startY == null) return;
    startY = null;
    if (dist < LIMIT) { ind.style.opacity = 0; ind.style.transform = "translate(-50%, -40px)"; return; }
    busy = true;
    ind.textContent = "↻ Wird aktualisiert …";
    ind.style.transform = "translate(-50%, 30px)";
    try {
      if (await checkUpdate()) return;
      await refresh();
      // Das Formular für neue Karten nicht leeren, sonst gehen Fotos verloren
      if (state.tab !== "neu") go(state.tab, state.arg);
      toast("Aktualisiert.", 1200);
    } catch (err) { toast("Aktualisieren fehlgeschlagen."); }
    busy = false;
    ind.style.opacity = 0; ind.style.transform = "translate(-50%, -40px)";
  });
})();

// ------------------------------------------------------------------
// Kartenzeile (in allen Listen)
// ------------------------------------------------------------------
function cardRow(c, { counts, rank, extra } = {}) {
  const img = h("img", { class: "thumb", alt: "", loading: "lazy" });
  setImg(img, photoPath(c, "front"), true);
  const count = counts?.get(dupKey(c)) || 1;
  const t = themeOf(c.theme);
  const line2 = [c.set_name, c.card_number && `Nr. ${c.card_number}`, c.year].filter(Boolean).join(" · ");
  return h("button", { class: "row", onclick: () => go("karte", c.id) },
    rank ? h("span", { class: "rank" }, `${rank}.`) : null,
    h("span", { class: "cardframe thumbframe" }, img),
    h("div", { class: "row-main" },
      h("div", { class: "row-title" }, c.name || (c.status === "frage" ? "Unklar, bitte prüfen" : "Wird ausgewertet …")),
      h("div", { class: "row-sub" }, [t ? `${t.icon} ` : "", line2 || STATUS_LABEL[c.status]].join("")),
      h("div", { class: "chips" },
        c.status !== "bewertet" ? h("span", { class: `chip st-${c.status}` }, STATUS_LABEL[c.status]) : null,
        c.language && c.language !== "de" ? h("span", { class: "chip" }, c.language.toUpperCase()) : null,
        c.variant ? h("span", { class: "chip" }, c.variant) : null,
        c.grading_recommendation === "ja" ? h("span", { class: "chip psa" }, "PSA") : null,
        c.sale_status ? h("span", { class: `chip sale sale-${c.sale_status}` }, SALE_LABEL[c.sale_status]) : null,
        c.listing_id ? h("span", { class: "chip" }, LISTING_KIND[listingOf(c)?.kind] || "Angebot") : null)),
    h("div", { class: "row-right" },
      h("div", { class: "value" }, c.value_eur != null ? euro(c.value_eur) : ""),
      extra ? h("div", { class: `dup dup-${Math.min(extra + 1, 3)}` }, `${extra}× übrig`)
        : count > 1 ? h("div", { class: `dup dup-${Math.min(count, 3)}` }, `${count}×`) : null));
}

// ------------------------------------------------------------------
// Archiv
// ------------------------------------------------------------------
// Suche: Jedes Wort muss irgendwo vorkommen; Groß/klein und Akzente egal (Gimenez = Giménez).
// Reine Zahlen gelten nur als Kartennummer oder Jahr ("362" findet nur Nr. 362).
function matchesSearch(c, words) {
  if (!words.length) return true;
  const nums = new Set([norm(c.card_number).replace(/ /g, ""), String(c.year ?? "")].filter(Boolean));
  const hay = " " + norm([c.name, c.set_name, c.set_code, c.variant, c.rarity,
    themeOf(c.theme)?.label, c.theme, c.language, LANGS.find(([v]) => v === c.language)?.[1], c.condition,
    String(c.notes ?? "").replace(/^Originalfoto .*$/gm, "")].join(" ")) + " ";
  return words.every((w) => /^[0-9]+$/.test(w) ? nums.has(w) || nums.has(w.replace(/^0+/, "")) : hay.includes(w));
}

// Überzählige Exemplare: Von jeder mehrfach vorhandenen Karte bleibt das beste in der Sammlung
// (bester Zustand, bei Gleichstand das älteste). Gleiche Regel wie tradeOffers() in tausch.js.
const bestFirst = (a, b) => conditionRank(a) - conditionRank(b) ||
  String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id));
function extraGroups(cards) {
  const groups = new Map();
  for (const c of cards.filter(owned)) { const k = dupKey(c); if (k) { if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c); } }
  return [...groups.values()].filter((g) => g.length > 1).map((g) => {
    const sorted = [...g].sort(bestFirst);
    return { keep: sorted[0], extras: sorted.slice(1) };
  });
}
const extraIds = (cards) => new Set(extraGroups(cards).flatMap((g) => g.extras.map((c) => c.id)));

function viewArchive() {
  const counts = dupCounts(state.cards);
  const total = state.cards.filter(owned).reduce((s, c) => s + (Number(c.value_eur) || 0), 0);
  const listEl = h("div");

  const render = () => {
    // Jedes Suchwort muss irgendwo vorkommen; Groß/klein und Akzente egal (Gimenez = Giménez)
    const words = norm(state.search).split(" ").filter(Boolean);
    if (state.filter === "verkauf") state.filter = "alle"; // Filter entfernt (Ralf, 28.12.), steht jetzt im Menü „Verkauf“
    let cards = state.cards.filter((c) =>
      (state.filter === "alle" || c.theme === state.filter || (state.filter === "offen" && !c.theme)) &&
      (!state.series || (seriesOf(c) ?? NO_SERIES) === state.series) &&
      matchesSearch(c, words));
    cards = sortCards(cards);
    const groups = [...THEMES, { id: null, label: "Noch nicht zugeordnet", icon: "⏳" }];
    listEl.replaceChildren(...groups.map((g) => {
      const gc = cards.filter((c) => (c.theme || null) === g.id);
      if (!gc.length) return null;
      const gv = gc.filter(owned).reduce((s, c) => s + (Number(c.value_eur) || 0), 0);
      const byYear = new Map();
      for (const c of gc) { const y = c.year ?? "Jahr unbekannt"; if (!byYear.has(y)) byYear.set(y, []); byYear.get(y).push(c); }
      return h("section", { class: "group" },
        h("h2", {}, `${g.icon} ${g.label}`, h("small", {}, `${gc.length} Karten · ${euro(gv)}`)),
        [...byYear].map(([y, list]) => [h("h3", {}, String(y)), list.map((c) => cardRow(c, { counts }))]));
    }).filter(Boolean));
    if (!cards.length) listEl.replaceChildren(h("p", { class: "empty" }, state.cards.length ? "Nichts gefunden." : "Noch keine Karten. Tippe unten auf „＋ Neu“."));
  };

  const searchInput = h("input", { type: "search", class: "search", placeholder: "Suchen: Name, Verein, Nummer …", value: state.search,
    enterkeyhint: "search", autocomplete: "off", autocorrect: "off", spellcheck: "false",
    oninput: (e) => { state.search = e.target.value; render(); },
    onkeydown: (e) => { if (e.key === "Enter") e.target.blur(); } });
  const photoBox = h("div", { class: "photobox", hidden: true });
  async function photoSearch(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    photoBox.hidden = false;
    const status = h("p", { class: "muted" }, "Foto wird vorbereitet …");
    photoBox.replaceChildren(h("h3", {}, "📷 Suche per Foto"), status);
    try {
      const text = await recognize(file, (m) => { status.textContent = m; });
      const found = matchCards(text, state.cards).slice(0, 8);
      const close = h("button", { class: "linkbtn", onclick: () => { photoBox.hidden = true; photoBox.replaceChildren(); } }, "Schließen");
      if (found.length) {
        const counts2 = dupCounts(state.cards);
        photoBox.replaceChildren(h("h3", {}, `📷 Passende Karten (${found.length})`),
          h("div", {}, found.map((c) => cardRow(c, { counts: counts2 }))), close);
      } else {
        photoBox.replaceChildren(h("h3", {}, "📷 Keine passende Karte gefunden"),
          h("p", { class: "muted" }, "Tipp: Karte gerade und formatfüllend fotografieren, gutes Licht, Name gut lesbar. Oder den Namen oben eintippen."),
          close);
      }
    } catch (err) {
      photoBox.replaceChildren(h("h3", {}, "📷 Suche per Foto"), h("p", { class: "muted" }, String(err.message || err)));
    }
  }

  // Unterfilter: Serien des gewählten Themas, neueste zuerst. Gibt es nur eine, steht nur diese da.
  const seriesSel = h("select", { class: "seriesfilter", "aria-label": "Serie auswählen",
    onchange: (e) => { state.series = e.target.value; render(); } });
  const renderSeries = () => {
    const inTheme = themeOf(state.filter) ? state.cards.filter((c) => c.theme === state.filter) : [];
    const years = new Map();
    for (const c of inTheme) { const s = seriesOf(c); if (s) years.set(s, Math.max(years.get(s) ?? 0, c.year ?? 0)); }
    const options = [...years].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "de")).map(([s]) => [s, s]);
    if (options.length && inTheme.some((c) => !seriesOf(c))) options.push([NO_SERIES, "Serie noch unbekannt"]);
    if (options.length > 1) options.unshift(["", "Alle Serien"]);
    if (options.length < 2 || !options.some(([v]) => v === state.series)) state.series = "";
    seriesSel.replaceChildren(...options.map(([v, label]) => h("option", { value: v, selected: v === state.series }, label)));
    seriesSel.hidden = !options.length;
  };

  const filters = [["alle", "Alle"], ...THEMES.map((t) => [t.id, t.label])];
  $view.append(
    h("div", { class: "stats" },
      h("div", {}, h("b", {}, state.cards.filter(owned).length), h("span", {}, "Karten")),
      h("div", {}, h("b", {}, euro(total)), h("span", {}, "Gesamtwert")),
      h("div", {}, h("b", {}, [...counts.values()].filter((n) => n > 1).length), h("span", {}, "doppelt+"))),
    h("div", { class: "searchbar" },
      searchInput,
      h("label", { class: "camsearch", title: "Karte fotografieren und suchen" }, "📷",
        h("input", { type: "file", accept: "image/*", hidden: true, onchange: photoSearch }))),
    photoBox,
    ...(store.user?.role === "admin" && state.listings
      ? [h("button", { class: "secondary wide", onclick: () => go("angebote") }, "🏷️ Angebote zusammenstellen")] : []),
    h("div", { class: "filters" }, filters.map(([id, label]) =>
      h("button", { class: state.filter === id ? "on" : "", onclick: (e) => {
        state.filter = id;
        state.series = "";
        renderSeries();
        e.target.parentElement.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === e.target));
        render();
      } }, label))),
    seriesSel,
    listEl);
  renderSeries();
  render();
}

// ------------------------------------------------------------------
// Rangliste
// ------------------------------------------------------------------
// Themenfilter wie im Archiv für Top, Doppelt und Verkauf (Ralf, 28.12.); jede Ansicht merkt sich ihre Wahl
function themeFilter(key, rerender) {
  const cur = state[key] || "alle";
  return h("div", { class: "filters" }, ...[["alle", "Alle"], ...THEMES.map((t) => [t.id, t.label])].map(([id, label]) =>
    h("button", { class: cur === id ? "on" : "", onclick: () => { state[key] = id; rerender(); } }, label)));
}
const inTheme = (key) => (c) => !state[key] || state[key] === "alle" || c.theme === state[key];

function viewTop() {
  const counts = dupCounts(state.cards);
  const ranked = state.cards.filter((c) => c.value_eur != null && owned(c) && inTheme("topFilter")(c))
    .sort((a, b) => b.value_eur - a.value_eur).slice(0, 100);
  $view.append(h("h2", { class: "page" }, "🏆 Die wertvollsten Karten"),
    themeFilter("topFilter", () => go("top")),
    h("div", {}, ranked.length ? ranked.map((c, i) => cardRow(c, { counts, rank: i + 1 }))
      : h("p", { class: "empty" }, "Sobald Karten bewertet sind, erscheinen sie hier.")));
}

// ------------------------------------------------------------------
// Doppelte
// ------------------------------------------------------------------
const trade = createTrade({ h, store, state, THEMES, LANGS, themeOf, euro, num, norm, sortCards, dupKey, owned,
  setImg, photoPath, toast, refresh, go });

function viewDuplicates(part = "doppelte") {
  const root = h("div");
  $view.append(trade.switcher(part), root);
  if (part === "liste") return trade.viewList(root);
  if (part === "hilfe") return trade.viewHelper(root);

  // Nur die überzähligen Exemplare; das beste jeder Karte bleibt in der Sammlung
  const groups = extraGroups(state.cards).filter((g) => inTheme("dupFilter")(g.keep))
    .sort((x, y) => y.extras.length - x.extras.length || (y.keep.value_eur ?? 0) - (x.keep.value_eur ?? 0));
  const all = groups.flatMap((g) => g.extras);
  const total = all.reduce((s, c) => s + (Number(c.value_eur) || 0), 0);
  const listEl = h("div");
  const render = () => {
    const words = norm(state.dupSearch || "").split(" ").filter(Boolean);
    const shown = groups.filter((g) => matchesSearch(g.keep, words));
    listEl.replaceChildren(...(shown.length ? shown.map((g) => cardRow(g.extras[0], { extra: g.extras.length }))
      : [h("p", { class: "empty" }, groups.length ? "Nichts gefunden." : "Noch keine doppelten Karten erkannt.")]));
  };
  root.append(h("h2", { class: "page" }, "🔁 Doppelte Karten"),
    h("div", { class: "stats two" },
      h("div", {}, h("b", {}, all.length), h("span", {}, "Karten übrig")),
      h("div", {}, h("b", {}, euro(total)), h("span", {}, "Gesamtwert"))),
    themeFilter("dupFilter", () => go("doppelt")),
    h("input", { type: "search", class: "search", placeholder: "Suchen: Name, Verein, Nummer …", value: state.dupSearch || "",
      enterkeyhint: "search", autocomplete: "off", autocorrect: "off", spellcheck: "false",
      oninput: (e) => { state.dupSearch = e.target.value; render(); },
      onkeydown: (e) => { if (e.key === "Enter") e.target.blur(); } }),
    h("p", { class: "hint" }, "Hier stehen nur die Exemplare, die übrig sind. Das beste jeder Karte bleibt in Eurer Sammlung und wird nicht mitgezählt."),
    ...(store.user?.role === "admin" && state.listings && groups.length
      ? [h("button", { class: "secondary wide", onclick: () => go("angebote", "neu-doppelte") }, "🏷️ Angebote zusammenstellen")] : []),
    listEl);
  render();
}


// ------------------------------------------------------------------
// Neue Karte
// ------------------------------------------------------------------
// camera = true: öffnet direkt die iPhone-Kamera (für Vorder- und Rückseite beim Anlegen).
// Ohne camera kann man aufnehmen oder ein vorhandenes Foto wählen.
function photoField(label, key, files, required, camera = false) {
  const prev = h("img", { class: "preview", alt: "", hidden: true });
  const input = h("input", { type: "file", accept: "image/*", capture: camera ? "environment" : null, hidden: true,
    onchange: (e) => {
      const f = e.target.files[0];
      if (!f) return;
      files[key] = f;
      prev.src = URL.createObjectURL(f);
      prev.hidden = false;
      btn.classList.add("done");
      btn.querySelector(".lbl").textContent = `${label} ✓`;
    } });
  const pick = () => input.click();
  const btn = h("button", { type: "button", class: "photo-btn", onclick: pick },
    h("span", { class: "lbl" }, label + (required ? " *" : "")), h("small", {}, camera ? "Kamera öffnet sich" : "Foto aufnehmen oder auswählen"));
  return h("div", { class: "photo-field" }, btn, input, prev);
}

// Scannen beim Anlegen: ein Knopf, erst Vorderseite, dann direkt Rückseite.
function scanField(files) {
  let side = "front";
  const prevs = { front: h("img", { alt: "Vorderseite" }), back: h("img", { alt: "Rückseite" }) };
  const input = h("input", { type: "file", accept: "image/*", capture: "environment", hidden: true,
    onchange: (e) => {
      const f = e.target.files[0];
      e.target.value = "";
      if (!f) return;
      files[side] = f;
      prevs[side].src = URL.createObjectURL(f);
      const wasFront = side === "front";
      side = !files.front ? "front" : !files.back ? "back" : null;
      update();
      // Nach der Vorderseite gleich die Kamera für die Rückseite öffnen (klappt, wenn das Handy es erlaubt)
      if (wasFront && side === "back") { try { input.click(); } catch { /* dann per Knopf */ } }
    } });
  const open = (which) => { side = which; input.click(); };
  const lbl = h("span", { class: "lbl" });
  const sub = h("small", {});
  const btn = h("button", { type: "button", class: "photo-btn scan-btn", onclick: () => open(side || "front") }, lbl, sub);
  const thumbs = h("div", { class: "scan-thumbs" }, ["front", "back"].map((k) =>
    h("button", { type: "button", class: "scan-thumb", hidden: true, onclick: () => open(k) },
      prevs[k], h("small", {}, k === "front" ? "Vorderseite · neu" : "Rückseite · neu"))));
  function update() {
    const done = files.front && files.back;
    btn.classList.toggle("done", !!done);
    btn.hidden = !!done;
    lbl.textContent = side === "back" ? "📷 Jetzt die Rückseite *" : "📷 Karte scannen *";
    sub.textContent = side === "back" ? "Vorderseite ✓ · Karte umdrehen" : "Erst Vorderseite, dann Rückseite";
    thumbs.children[0].hidden = !files.front;
    thumbs.children[1].hidden = !files.back;
  }
  update();
  return { el: h("div", { class: "photo-field" }, btn, thumbs, input), start: () => open("front") };
}

// Kaufjahre für die Auswahl: aktuelles Jahr abwärts bis 2000
const KAUFJAHRE = (() => { const y = new Date().getFullYear(); return Array.from({ length: y - 1999 }, (_, i) => String(y - i)); })();
const kaufText = (c) => c.purchase_date ? new Date(c.purchase_date).toLocaleDateString("de-DE") : c.purchase_year ? String(c.purchase_year) : null;

function viewNew(prefill = {}) {
  const files = {};
  const scan = scanField(files);
  // Thema und Sprache der zuletzt gespeicherten Karte vorauswählen
  const last = (() => { try { return JSON.parse(localStorage.getItem("letzte-karte") || "{}"); } catch { return {}; } })();
  prefill = { theme: last.theme, language: last.language, ...prefill };
  const yearSel = h("select", { name: "purchase_year" },
    h("option", { value: "" }, "Keine Angabe"), KAUFJAHRE.map((y) => h("option", { value: y }, y)));
  const dateInput = h("input", { name: "purchase_date", type: "date",
    onchange: () => { if (dateInput.value) yearSel.value = dateInput.value.slice(0, 4); } });
  let origin = "keine_angabe";
  const kaufBox = h("div", { class: "kauf", hidden: true },
    h("label", {}, "Preis in €", h("input", { name: "purchase_price", inputmode: "decimal", placeholder: "z. B. 4,99" })),
    h("label", {}, "Kaufjahr", yearSel),
    h("details", { class: "exact-date" }, h("summary", {}, "Genaues Kaufdatum eintragen (freiwillig)"),
      h("label", {}, "Kaufdatum", dateInput,
        h("button", { type: "button", class: "linkbtn", onclick: () => { dateInput.value = ""; } }, "Datum löschen"))),
    photoField("Foto vom Pack / Booster / Display", "pack", files),
    photoField("Foto vom Kassenbon", "receipt", files));

  const originBtns = h("div", { class: "seg" }, ORIGINS.map((o) =>
    h("button", { type: "button", class: o.id === origin ? "on" : "", onclick: (e) => {
      origin = o.id;
      originBtns.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === e.currentTarget));
      kaufBox.hidden = origin !== "kauf";
    } }, o.label)));

  const form = h("form", { class: "form", onsubmit: async (e) => {
    e.preventDefault();
    if (!files.front || !files.back) { toast("Bitte Vorder- und Rückseite scannen."); return; }
    const fd = new FormData(form);
    const fields = {
      theme: null, // erkennt die Auswertung
      language: fd.get("language") || "de",
      name: fd.get("name")?.trim() || null,
      card_number: fd.get("card_number")?.trim() || null,
      number_sort: numberSort(fd.get("card_number")),
      notes: fd.get("notes")?.trim() || null,
      origin,
      status: "neu",
    };
    if (origin === "kauf") {
      fields.purchase_price = num(fd.get("purchase_price"));
      fields.purchase_date = fd.get("purchase_date") || null;
      fields.purchase_year = fields.purchase_date ? parseInt(fields.purchase_date.slice(0, 4), 10)
        : fd.get("purchase_year") ? parseInt(fd.get("purchase_year"), 10) : null;
    }
    const submit = form.querySelector("[type=submit]");
    submit.disabled = true; submit.textContent = "Wird gespeichert …";
    try {
      await store.createCard(fields, files);
      localStorage.setItem("letzte-karte", JSON.stringify({ theme: fields.theme, language: fields.language }));
      await refresh();
      $view.replaceChildren(h("div", { class: "done-box" },
        h("div", { class: "big" }, "🎉"),
        h("h2", {}, "Karte gespeichert!"),
        h("p", {}, "Claude schaut sie sich bald an und trägt Name, Wert und mehr ein."),
        h("button", { class: "primary", onclick: () => go("neu", { theme: fields.theme, language: fields.language }) }, "Nächste Karte"),
        h("button", { class: "secondary", onclick: () => go("archiv") }, "Zum Archiv")));
    } catch (err) {
      console.error(err);
      toast("Speichern hat nicht geklappt: " + (err.message || err));
      submit.disabled = false; submit.textContent = "Karte speichern";
    }
  } },
    h("h2", { class: "page" }, "＋ Neue Karte"),
    scan.el,
    h("fieldset", {}, h("legend", {}, "Woher kommt die Karte?"), originBtns, kaufBox),
    h("details", {},
      h("summary", {}, "Mehr Angaben (freiwillig)"),
      h("label", {}, "Sprache der Karte", h("select", { name: "language" },
        LANGS.map(([v, l]) => h("option", { value: v, selected: (prefill.language || "de") === v }, l)))),
      h("label", {}, "Name der Karte", h("input", { name: "name", placeholder: "z. B. Glurak ex" })),
      h("label", {}, "Kartennummer", h("input", { name: "card_number", placeholder: "z. B. 006/165" })),
      h("label", {}, "Notiz", h("textarea", { name: "notes", rows: 2 }))),
    h("button", { type: "submit", class: "primary" }, "Karte speichern"));
  $view.append(form);
  // Kam man per Tippen hierher (Tab „Neu“ oder „Nächste Karte“), startet die Kamera gleich
  if (navigator.userActivation?.isActive) scan.start();
}

// ------------------------------------------------------------------
// Karte ansehen und bearbeiten
// ------------------------------------------------------------------
async function viewCard(id) {
  const c = await store.getCard(id);
  if (!c) { go("archiv"); return; }
  const counts = dupCounts(state.cards);
  const count = counts.get(dupKey(c)) || 1;
  const files = {};
  const isAdmin = store.user?.role === "admin";

  const photo = (label, key) => {
    const path = photoPath(c, key);
    const img = h("img", { alt: label });
    setImg(img, path);
    return h("figure", {},
      path ? h("button", { type: "button", class: "imgbtn cardframe", onclick: () => lightbox(path) }, img) : h("div", { class: "nophoto" }, "kein Foto"),
      h("figcaption", {}, label));
  };

  const inp = (label, name, opts = {}) => h("label", {}, label,
    opts.textarea ? h("textarea", { name, rows: opts.rows || 2, value: c[name] ?? "" })
      : h("input", { name, value: c[name] ?? "", inputmode: opts.decimal ? "decimal" : null, type: opts.type || "text", placeholder: opts.placeholder || null }));
  const sel = (label, name, options, empty = true) => h("label", {}, label,
    h("select", { name }, empty ? h("option", { value: "" }, "–") : null,
      options.map(([v, l]) => h("option", { value: v, selected: String(c[name] ?? "") === v }, l))));

  const t = themeOf(c.theme);
  const header = h("div", { class: "card-head" },
    h("button", { class: "link", onclick: () => go("archiv") }, "← Zurück"),
    h("h2", {}, c.name || "Noch nicht erkannt"),
    h("p", { class: "row-sub" }, [t && `${t.icon} ${t.label}`, c.set_name, c.card_number && `Nr. ${c.card_number}`, c.year].filter(Boolean).join(" · ")),
    h("div", { class: "chips" },
      h("span", { class: `chip st-${c.status}` }, STATUS_LABEL[c.status]),
      count > 1 ? h("span", { class: `chip dup dup-${Math.min(count, 3)}` }, `${count}× vorhanden`) : null));

  const summary = c.status === "bewertet" || c.value_eur != null ? h("div", { class: "facts" },
    fact("Aktueller Wert", c.value_eur != null ? euro(c.value_eur) + (c.value_low_eur != null ? ` (${euro(c.value_low_eur)} – ${euro(c.value_high_eur)})` : "") : "–"),
    fact("Echtheit", c.authenticity_pct != null ? `${c.authenticity_pct} %` : "–", c.authenticity_note),
    fact("Kaufpreis", c.purchase_price != null ? euro(c.purchase_price) : "–", kaufText(c) ? `Gekauft: ${kaufText(c)}` : null),
    fact("PSA-Grading", { ja: "Empfohlen", nein: "Nicht empfohlen", vielleicht: "Vielleicht" }[c.grading_recommendation] || "–",
      [c.grading_expected_grade && `Erwartet: PSA ${c.grading_expected_grade}`, c.grading_value_after_eur != null && `Wert danach ca. ${euro(c.grading_value_after_eur)}`, c.grading_note].filter(Boolean).join(". ")),
    fact("In 5 Jahren", c.outlook_5y || "–"),
    fact("In 10 Jahren", c.outlook_10y || "–"),
    fact("In 20 Jahren", c.outlook_20y || "–", c.outlook_note),
  ) : null;

  const form = h("form", { class: "form", onsubmit: async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const fields = {};
    const numeric = ["purchase_price", "value_eur", "value_low_eur", "value_high_eur", "grading_value_after_eur", "sale_price_eur", "sold_price_eur", "best_offer_min_eur"];
    const ints = ["year", "number_sort", "authenticity_pct", "purchase_year"];
    for (const [k, v] of fd.entries()) {
      if (v instanceof File) continue;
      if (k === "answer") continue;
      fields[k] = numeric.includes(k) ? num(v) : ints.includes(k) ? (v === "" ? null : parseInt(v, 10)) : (v.trim() === "" ? null : v.trim());
    }
    // Ein genaues Datum bestimmt auch das Kaufjahr
    if (fields.purchase_date) fields.purchase_year = parseInt(fields.purchase_date.slice(0, 4), 10);
    if (isAdmin && form.querySelector("[name=for_sale]")) Object.assign(fields, saleFields(c, form, fields));
    if (isAdmin && fields.sale_status === "vorgemerkt" && !c.listing_id && (fields.sale_platform ?? c.sale_platform ?? "ebay") === "ebay") {
      if (!(fields.sale_price_eur >= 1)) toast("Für eBay bitte einen Preis ab 1,00 € eintragen.", 4000);
      else if (confirm(`Jetzt bei eBay einstellen? Die Karte geht zur nächsten vollen Stunde für ${euro(fields.sale_price_eur)} online.`)) {
        fields.sale_status = "wird_eingestellt";
      }
    }
    if (fields.card_number && (fields.number_sort == null || fields.card_number !== c.card_number)) {
      fields.number_sort = numberSort(fields.card_number);
    }
    const answer = fd.get("answer")?.trim();
    const wantReeval = e.submitter?.dataset.reeval === "1";
    if (answer) {
      fields.notes = [c.notes, `Antwort auf Rückfrage: ${answer}`].filter(Boolean).join("\n");
    }
    if (answer || wantReeval) { fields.status = "neu"; fields.question = null; }
    try {
      await store.updateCard(c.id, fields, files);
      await refresh();
      toast(fields.status === "neu" ? "Gespeichert. Claude schaut nochmal drauf." : "Gespeichert.");
      go("karte", c.id);
    } catch (err) { console.error(err); toast("Fehler: " + (err.message || err)); }
  } },
    c.status === "frage" ? h("div", { class: "question" },
      h("b", {}, "Claude fragt: "), c.question || "Bitte Name und Nummer prüfen.",
      h("label", {}, "Deine Antwort", h("textarea", { name: "answer", rows: 2, placeholder: "z. B. Das ist Pikachu, Nr. 025/165" }))) : null,

    h("fieldset", {}, h("legend", {}, "Bestimmung"),
      sel("Thema", "theme", THEMES.map((x) => [x.id, x.label])),
      inp("Name", "name"),
      inp("Set", "set_name"),
      h("div", { class: "two" }, inp("Set-Kürzel", "set_code"), inp("Kartennummer", "card_number")),
      h("div", { class: "two" }, inp("Jahr", "year", { type: "number" }), inp("Seltenheit", "rarity")),
      h("div", { class: "two" }, inp("Variante", "variant", { placeholder: "Holo, Reverse …" }), sel("Sprache", "language", LANGS, false)),
      sel("Zustand", "condition", CONDITIONS.map((x) => [x, x]))),

    h("fieldset", {}, h("legend", {}, "Herkunft"),
      sel("Herkunft", "origin", ORIGINS.map((o) => [o.id, o.label]), false),
      h("div", { class: "two" }, inp("Kaufpreis €", "purchase_price", { decimal: true }),
        sel("Kaufjahr", "purchase_year", KAUFJAHRE.includes(String(c.purchase_year ?? "")) || c.purchase_year == null
          ? KAUFJAHRE.map((y) => [y, y]) : [[String(c.purchase_year), String(c.purchase_year)], ...KAUFJAHRE.map((y) => [y, y])])),
      inp("Genaues Kaufdatum (freiwillig)", "purchase_date", { type: "date" })),

    h("fieldset", {}, h("legend", {}, "Wert und Echtheit"),
      h("div", { class: "three" }, inp("Wert €", "value_eur", { decimal: true }), inp("von €", "value_low_eur", { decimal: true }), inp("bis €", "value_high_eur", { decimal: true })),
      inp("Preisquellen", "value_sources", { textarea: true }),
      h("div", { class: "two" }, inp("Echtheit %", "authenticity_pct", { type: "number" }), h("span")),
      inp("Begründung Echtheit", "authenticity_note", { textarea: true })),

    h("fieldset", {}, h("legend", {}, "PSA-Grading"),
      h("div", { class: "two" }, sel("Empfehlung", "grading_recommendation", [["ja", "Ja"], ["vielleicht", "Vielleicht"], ["nein", "Nein"]]), inp("Erwartete Note", "grading_expected_grade")),
      inp("Wert nach Grading €", "grading_value_after_eur", { decimal: true }),
      inp("Begründung", "grading_note", { textarea: true })),

    h("fieldset", {}, h("legend", {}, "Zukunftspotenzial"),
      inp("5 Jahre", "outlook_5y"), inp("10 Jahre", "outlook_10y"), inp("20 Jahre", "outlook_20y"),
      inp("Begründung", "outlook_note", { textarea: true })),

    saleFieldset(c, isAdmin, inp, sel),

    h("fieldset", {}, h("legend", {}, "Notizen"), inp("Notizen", "notes", { textarea: true, rows: 3 })),

    h("fieldset", {}, h("legend", {}, "Fotos ersetzen oder ergänzen"),
      photoField("Vorderseite", "front", files), photoField("Rückseite", "back", files),
      photoField("Pack / Booster / Display", "pack", files), photoField("Kassenbon", "receipt", files)),

    h("div", { class: "actions" },
      h("button", { type: "submit", class: "primary" }, "Speichern"),
      h("button", { type: "submit", class: "secondary", "data-reeval": "1" }, "Speichern und neu bewerten lassen"),
      isAdmin ? h("button", { type: "button", class: "danger", onclick: async () => {
        if (!confirm("Diese Karte wirklich löschen?")) return;
        await store.deleteCard(c); await refresh(); toast("Gelöscht."); go("archiv");
      } }, "Karte löschen") : null));

  const myTodos = cardTodos(c).map((t) => ({ ...t, c }));
  const todoBox = myTodos.length ? h("div", { class: "todos card-todos" }, h("b", {}, "To Do"),
    myTodos.map((t) => todoItem(t, { showCard: false }))) : null;
  $view.append(...[header, todoBox,
    h("div", { class: "photos" }, photo("Vorderseite", "front"), photo("Rückseite", "back"),
      c.pack_path ? photo("Pack / Display", "pack") : null, c.receipt_path ? photo("Kassenbon", "receipt") : null),
    summary, form].filter(Boolean));
}

// ------------------------------------------------------------------
// Verkauf: alles, was auf eBay eingestellt ist oder gerade eingestellt wird
// ------------------------------------------------------------------
const dateDe = (v, time) => v ? new Date(v).toLocaleString("de-DE", time
  ? { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }
  : { day: "2-digit", month: "2-digit", year: "numeric" }) : "–";

function saleRow(c, st) {
  const img = h("img", { class: "thumb", alt: "", loading: "lazy" });
  setImg(img, photoPath(c, "front"), true);
  const auction = c.sale_format === "auktion";
  const line2 = [c.sale_status === "verkauft" ? `Verkauft am ${dateDe(c.sold_at)}${c.sold_price_eur != null ? ` für ${euro(c.sold_price_eur)}` : ""}` : null,
    c.listed_at ? `Eingestellt am ${dateDe(c.listed_at)}` : null,
    auction ? "Auktion" : "Sofortkauf"].filter(Boolean).join(" · ");
  const chips = [];
  if (c.sale_status === "online" && st) {
    if (st.views != null) chips.push(`👁 ${st.views} Aufrufe`);
    chips.push(`★ ${st.watchers ?? 0} Beobachter`);
    if (auction) chips.push(`🔨 ${st.bids ?? 0} Gebote`, `Ende ${dateDe(st.end_at, true)}`);
  }
  const price = auction && st?.current_price_eur != null ? st.current_price_eur : c.sale_price_eur;
  return h("div", { class: "salerow" },
    h("button", { class: "row", onclick: () => go("karte", c.id) },
      h("span", { class: "cardframe thumbframe" }, img),
      h("div", { class: "row-main" },
        h("div", { class: "row-title" }, c.name || "Karte"),
        h("div", { class: "row-sub" }, line2),
        h("div", { class: "chips" }, ...chips.map((t) => h("span", { class: "chip" }, t)),
          c.sale_status === "online" && !c.for_sale ? h("span", { class: "chip st-frage" }, "Wird beendet") : null,
          c.sale_error ? h("span", { class: "chip st-frage" }, c.sale_error) : null)),
      h("div", { class: "row-right" }, h("div", { class: "value" }, euro(price)))),
    c.ebay_listing_id ? h("a", { class: "salelink", href: `https://www.ebay.de/itm/${encodeURIComponent(c.ebay_listing_id)}`,
      target: "_blank", rel: "noopener" }, "Auf eBay ansehen ↗") : null);
}

// Angebot, das von Hand bei eBay eingestellt wurde (nur Anzeige, keine Karte im Archiv verknüpft)
function manualSaleRow(st) {
  const auction = st.listing_type === "Chinese";
  const chips = [];
  if (st.views != null) chips.push(`👁 ${st.views} Aufrufe`);
  chips.push(`★ ${st.watchers ?? 0} Beobachter`);
  if (auction) chips.push(`🔨 ${st.bids ?? 0} Gebote`, `Ende ${dateDe(st.end_at, true)}`);
  const url = `https://www.ebay.de/itm/${encodeURIComponent(st.ebay_listing_id)}`;
  return h("div", { class: "salerow" },
    h("a", { class: "row", href: url, target: "_blank", rel: "noopener" },
      h("span", { class: "cardframe thumbframe" }, st.image_url && /^https:\/\//.test(st.image_url)
        ? h("img", { class: "thumb", alt: "", loading: "lazy", src: st.image_url.replace("s-l140", "s-l300") }) : h("span")),
      h("div", { class: "row-main" },
        h("div", { class: "row-title" }, st.title || "eBay-Angebot"),
        h("div", { class: "row-sub" }, [st.start_at ? `Eingestellt am ${dateDe(st.start_at)}` : null,
          auction ? "Auktion" : "Sofortkauf"].filter(Boolean).join(" · ")),
        h("div", { class: "chips" }, ...chips.map((t) => h("span", { class: "chip" }, t)))),
      h("div", { class: "row-right" }, h("div", { class: "value" }, euro(st.current_price_eur)))));
}

function viewSale() {
  const stats = new Map((state.ebayStats || []).map((x) => [x.ebay_listing_id, x]));
  // Höchster Angebotspreis zuerst (Ralf, 28.12.); bei Auktionen zählt das aktuelle Gebot
  const priceOf = (c) => Number(c.sale_format === "auktion" && stats.get(c.ebay_listing_id)?.current_price_eur != null
    ? stats.get(c.ebay_listing_id).current_price_eur : c.sale_price_eur) || 0;
  const fromApp = new Set(state.cards.map((c) => c.ebay_listing_id).filter(Boolean));
  const newest = [...stats.values()].map((x) => x.updated_at).sort().pop();
  const statsEl = h("div", { class: "stats" });
  const listEl = h("div");
  const section = (title, list) => list.length
    ? [h("h3", { class: "sect" }, `${title} (${list.length})`), ...list.map((c) => saleRow(c, stats.get(c.ebay_listing_id)))] : [];

  const render = () => {
    // Suche wie im Archiv; von Hand eingestellte Angebote werden über ihren Titel gefunden
    const words = norm(state.saleSearch || "").split(" ").filter(Boolean);
    const ok = (c) => inTheme("saleFilter")(c) && matchesSearch(c, words);
    const by = (st) => state.cards.filter((c) => c.sale_status === st && ok(c)).sort((a, b) => priceOf(b) - priceOf(a));
    const online = by("online"), waiting = by("wird_eingestellt"), failed = by("fehler");
    const marked = by("vorgemerkt"), ended = by("beendet");
    const sold = state.cards.filter((c) => c.sale_status === "verkauft" && ok(c))
      .sort((a, b) => String(b.sold_at || "").localeCompare(String(a.sold_at || "")));
    // Von Hand eingestellte Angebote ohne Karte im Archiv haben kein Thema: nur unter „Alle“
    const manual = [...stats.values()].filter((x) => x.ebay_status === "Active" && !fromApp.has(x.ebay_listing_id)
        && (!state.saleFilter || state.saleFilter === "alle") && words.every((w) => norm(x.title || "").includes(w)))
      .sort((a, b) => (Number(b.current_price_eur) || 0) - (Number(a.current_price_eur) || 0));
    const sum = online.reduce((s, c) => s + priceOf(c), 0) + manual.reduce((s, x) => s + (Number(x.current_price_eur) || 0), 0);
    statsEl.replaceChildren(
      h("div", {}, h("b", {}, online.length + manual.length), h("span", {}, "Online")),
      h("div", {}, h("b", {}, waiting.length), h("span", {}, "Warten")),
      h("div", {}, h("b", {}, euro(sum)), h("span", {}, "Angebotswert")));
    const any = online.length + waiting.length + failed.length + manual.length + marked.length + sold.length + ended.length;
    listEl.replaceChildren(
      ...section("Fehler", failed),
      ...section("Wird eingestellt", waiting),
      ...section("Online", online),
      ...(manual.length ? [h("h3", { class: "sect" }, `Von Hand bei eBay eingestellt (${manual.length})`),
        h("p", { class: "hint" }, "Diese Angebote hast Du direkt bei eBay eingestellt. Sie stehen hier nur zur Übersicht."),
        ...manual.map(manualSaleRow)] : []),
      ...section("Vorgemerkt, noch nicht eingestellt", marked),
      ...section("Verkauft", sold),
      ...section("Beendet", ended),
      any ? h("span") : h("p", { class: "empty" }, words.length ? "Nichts gefunden."
        : "Noch nichts eingestellt. Karte öffnen → Bearbeiten → Verkaufen."));
  };

  $view.append(h("h2", { class: "page" }, "🏷️ Verkauf"),
    statsEl,
    themeFilter("saleFilter", () => go("verkauf")),
    h("input", { type: "search", class: "search", placeholder: "Suchen: Name, Verein, Nummer …", value: state.saleSearch || "",
      enterkeyhint: "search", autocomplete: "off", autocorrect: "off", spellcheck: "false",
      oninput: (e) => { state.saleSearch = e.target.value; render(); },
      onkeydown: (e) => { if (e.key === "Enter") e.target.blur(); } }),
    h("p", { class: "hint" }, newest
      ? `Aufrufe, Beobachter und Gebote kommen stündlich von eBay (Stand: ${dateDe(newest, true)} Uhr).`
      : "Aufrufe, Beobachter und Gebote kommen stündlich von eBay."),
    listEl);
  render();
}

// ------------------------------------------------------------------
// Verkauf (nur Admin darf ändern; die Datenbank prüft das zusätzlich)
// ------------------------------------------------------------------
const LOCKED_SALE = ["wird_eingestellt", "online"]; // laufendes Angebot: erst auf eBay beenden

function saleFieldset(c, isAdmin, inp, sel) {
  const ebayLink = c.ebay_listing_id
    ? h("a", { href: `https://www.ebay.de/itm/${encodeURIComponent(c.ebay_listing_id)}`, target: "_blank", rel: "noopener" }, "Angebot auf eBay ansehen")
    : null;
  if (isAdmin && !("sale_format" in c)) {
    // Datenbank noch ohne Verkaufsspalten (supabase/002_verkauf.sql fehlt)
    return h("fieldset", {}, h("legend", {}, "🏷️ Verkauf"),
      h("p", { class: "hint" }, "Verkauf ist noch nicht eingerichtet: Datenbank-Update supabase/002_verkauf.sql fehlt."));
  }
  if (!isAdmin) {
    return h("fieldset", {}, h("legend", {}, "Verkauf"),
      h("p", { class: "hint" }, c.sale_status ? SALE_LABEL[c.sale_status] : "Nicht zum Verkauf vorgemerkt."),
      c.sale_price_eur != null ? h("p", {}, "Preis: ", euro(c.sale_price_eur)) : null,
      ebayLink);
  }
  // Einzelkarte online: Haken weg beendet das Angebot (außer Auktion mit Geboten)
  const st = (state.ebayStats || []).find((x) => x.ebay_listing_id && x.ebay_listing_id === c.ebay_listing_id);
  const hasBids = c.sale_format === "auktion" && (st?.bids ?? 0) > 0;
  const endable = c.sale_status === "online" && !c.listing_id && !hasBids;
  const locked = LOCKED_SALE.includes(c.sale_status) && !endable;
  const price = h("input", { name: "sale_price_eur", inputmode: "decimal", value: c.sale_price_eur ?? "", disabled: LOCKED_SALE.includes(c.sale_status), placeholder: c.value_eur != null ? `Wert: ${euro(c.value_eur)}` : "z. B. 4,99" });
  const box = h("input", { type: "checkbox", name: "for_sale", checked: c.for_sale, disabled: locked,
    onchange: (e) => { if (e.target.checked && !price.value && c.value_eur != null) price.value = String(c.value_eur).replace(".", ","); } });
  const extra = c.sale_status && c.sale_status !== "vorgemerkt";
  const l = listingOf(c);
  const single = !c.listing_id;
  const minHint = single ? h("p", { class: "hint" }, "Einzelkarten kosten auf eBay mindestens 1,00 €. Günstigere Karten lieber ins Aussuch-Angebot oder ein Paket.") : null;
  const hasBestOffer = "best_offer" in c;
  return h("fieldset", {}, h("legend", {}, "🏷️ Verkauf"),
    h("label", { class: "check" }, box, "Verkaufen"),
    locked ? h("p", { class: "hint" }, c.sale_status === "wird_eingestellt"
      ? "Die Karte wird beim nächsten Lauf (zur vollen Stunde) auf eBay eingestellt."
      : hasBids ? "Auf die Auktion wurde schon geboten. Sie läuft bis zum Ende weiter und kann nicht zurückgezogen werden."
      : "Das Angebot läuft gerade. Zum Zurückziehen bitte auf der Seite „Angebote zusammenstellen“ das Angebot beenden.") : null,
    endable && !c.for_sale ? h("p", { class: "hint" }, "Das Angebot wird zur nächsten vollen Stunde bei eBay beendet. Haken wieder setzen, um es weiterlaufen zu lassen.") : null,
    endable && c.for_sale ? h("p", { class: "hint" }, "Läuft auf eBay. Haken entfernen und speichern beendet das Angebot zur nächsten vollen Stunde.") : null,
    l ? h("div", { class: "inlisting" },
      h("p", {}, h("b", {}, LISTING_KIND[l.kind] + ": "), l.title),
      h("button", { type: "button", class: "secondary", onclick: () => go("angebote", l.id) }, "Angebot öffnen")) : null,
    single ? h("p", { class: "hint" }, "Angebotsart: Einzelkarte. Für Aussuch-Angebote und Pakete: Archiv → „Angebote zusammenstellen“.") : null,
    h("div", { class: "two" },
      l?.kind === "paket" ? h("span") : h("label", {}, l ? "Preis in diesem Angebot €" : "Verkaufspreis €", price),
      single ? sel("Format", "sale_format", SALE_FORMATS, false) : h("span")),
    minHint,
    single && hasBestOffer ? h("div", { class: "two" },
      h("label", { class: "check" }, h("input", { type: "checkbox", name: "best_offer", checked: c.best_offer }), "Preisvorschlag erlauben"),
      inp("Vorschläge unter € ablehnen", "best_offer_min_eur", { decimal: true })) : null,
    c.value_eur != null ? h("p", { class: "hint" }, `Geschätzter Wert: ${euro(c.value_eur)}` +
      (c.value_low_eur != null ? ` (${euro(c.value_low_eur)} – ${euro(c.value_high_eur)})` : "")) : null,
    sel("Plattform", "sale_platform", [["ebay", "eBay"], ["cardmarket", "Cardmarket (von Hand)"]], false),
    sel("Verkaufsstatus", "sale_status", SALE_STATUS),
    extra || c.sold_price_eur != null ? h("div", { class: "two" },
      inp("Verkauft für €", "sold_price_eur", { decimal: true }), h("span")) : null,
    c.sale_error ? h("p", { class: "error" }, c.sale_error) : null,
    inp("Notiz zum Verkauf", "sale_note", { textarea: true }),
    ebayLink);
}

// Haken und Status passend zueinander halten.
function saleFields(c, form, fields) {
  const out = {};
  const box = form.querySelector("[name=for_sale]");
  const forSale = box.disabled ? c.for_sale : box.checked;
  let status = fields.sale_status ?? null;
  // Laufendes Einzelangebot: Haken weg (oder „Beendet“ gewählt) heißt „bei eBay beenden“.
  // Die Karte bleibt „Online“, bis der stündliche Lauf das Ende bei eBay bestätigt hat.
  if (c.sale_status === "online" && !c.listing_id && (!forSale || status === "beendet" || !status)) {
    return { for_sale: false, sale_status: "online", sale_error: null };
  }
  if (c.sale_status === "online" && !c.listing_id && forSale) {
    return { for_sale: true, sale_status: "online", sale_error: c.sale_error ?? null };
  }
  if (forSale && (!status || (status === "beendet" && !c.for_sale))) status = "vorgemerkt";
  if (!forSale && status === "vorgemerkt") status = null;
  if (status === "verkauft" && c.sale_status !== "verkauft") out.sold_at = new Date().toISOString();
  if (status !== "verkauft" && c.sale_status === "verkauft") out.sold_at = null;
  out.for_sale = forSale && status !== "verkauft";
  // Haken weg oder beendet = raus aus dem Angebot (die Datenbank verlangt das auch)
  if (c.listing_id && ((!out.for_sale && status !== "verkauft") || !status || status === "beendet")) out.listing_id = null;
  const bo = form.querySelector("[name=best_offer]");
  if (bo) out.best_offer = bo.checked;
  out.sale_status = status;
  if (out.sale_status === "fehler" && c.sale_status === "fehler") out.sale_error = c.sale_error;
  else if (out.sale_status !== "fehler") out.sale_error = null;
  return out;
}

// ------------------------------------------------------------------
// Angebote zusammenstellen: Aussuch-Angebot (eBay-Varianten) oder Paket
// ------------------------------------------------------------------
const LISTING_KIND = { aussuch: "Aussuch-Angebot", paket: "Paket" };
const LISTING_STATUS = { vorgemerkt: "Vorgemerkt", wird_eingestellt: "Wird eingestellt", online: "Online", beendet: "Beendet", fehler: "Fehler" };
const MAX_VARIANTS = 250; // eBay-Grenze je Angebot mit Varianten
const listingOf = (c) => c.listing_id ? state.listings?.find((l) => l.id === c.listing_id) : null;
// Match Attax: Verein steht in Klammern hinter dem Namen; sonst gruppieren wir nach Set.
const clubOf = (c) => String(c.name ?? "").match(/\(([^()]+)\)\s*$/)?.[1] ?? null;
// Saison: Match Attax läuft über den Jahreswechsel (2025 -> 2025/26), sonst das Jahr.
const seasonOf = (c) => c.year ? (FOOTBALL.includes(c.theme) ? `${c.year}/${String((c.year + 1) % 100).padStart(2, "0")}` : String(c.year)) : null;
// Set mit Saison, außer sie steht schon im Namen ("Match Attax 2025/26").
function setLabel(c) {
  const name = c.set_name || "Set unbekannt";
  const season = seasonOf(c);
  return season && !name.includes(season) && !(c.year && name.includes(String(c.year))) ? `${name} (${season})` : name;
}
// Kurzer Serienname für den Unterfilter im Archiv. Match Attax: "Champions League 2025/26",
// "Bundesliga 2026/27" usw.; Zusätze wie "Extra" bleiben stehen. Sonst der Setname.
function seriesOf(c) {
  const name = String(c.set_name ?? "").trim();
  if (!name || c.theme !== "matchattax") return name || null;
  const inName = name.match(/\b(?:20)?(\d{2})\s*[/-]\s*(?:20)?(\d{2})\b/);
  const season = inName ? `20${inName[1]}/${inName[2]}` : seasonOf(c);
  const short = (inName ? name.replace(inName[0], " ") : name.replace(/\b20\d{2}\b/, " "))
    .replace(/\b(?:Topps|Match Attax)\b/gi, " ")
    .replace(/\bUEFA (?:Club Competitions|Champions League)\b/gi, "Champions League")
    .replace(/\(\s*\)/g, " ").replace(/\s+/g, " ").trim();
  return [short || "Match Attax", season].filter(Boolean).join(" ");
}
const NO_SERIES = "?"; // Auswahl "Serie noch unbekannt"
const PICK_SORTS = [
  ["nummer", "Kartennummer"],
  ["name", "Name"],
  ["verein", "Verein"],
  ["wert-ab", "Wert: höchster zuerst"],
  ["wert-auf", "Wert: niedrigster zuerst"],
];
function sortPick(cards, how) {
  const byName = (a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""), "de");
  const val = (c) => Number(c.value_eur) || 0;
  if (how === "name") return [...cards].sort(byName);
  if (how === "verein") return [...cards].sort((a, b) => String(clubOf(a) ?? "~").localeCompare(String(clubOf(b) ?? "~"), "de") || byName(a, b));
  if (how === "wert-ab") return [...cards].sort((a, b) => val(b) - val(a) || byName(a, b));
  if (how === "wert-auf") return [...cards].sort((a, b) => val(a) - val(b) || byName(a, b));
  return sortCards(cards);
}

function viewListings(arg) {
  if (store.user?.role !== "admin") { go("archiv"); return; }
  if (!state.listings) {
    $view.append(h("h2", { class: "page" }, "🏷️ Angebote"),
      h("p", { class: "hint" }, "Noch nicht eingerichtet: Datenbank-Update supabase/003_angebote.sql fehlt."));
    return;
  }
  if (arg === "neu-doppelte") { listingEditor(null, { dupsOnly: true }); return; } // aus dem Menü Doppelte
  if (arg) { listingEditor(arg === "neu" ? null : state.listings.find((l) => l.id === arg)); return; }
  const cardsOf = (l) => state.cards.filter((c) => c.listing_id === l.id);
  $view.append(
    h("button", { class: "link back", onclick: () => go("archiv") }, "← Zurück"),
    h("h2", { class: "page" }, "🏷️ Angebote"),
    ebayBox(),
    h("p", { class: "hint" }, "Einzelkarten stellst du direkt an der Karte zum Verkauf. Hier fasst du mehrere Karten zusammen: als Aussuch-Angebot (Käufer wählt einzelne Karten aus einem Angebot) oder als Themen- oder Vereinspaket (alle Karten zusammen zu einem Preis)."),
    h("button", { class: "primary", onclick: () => go("angebote", "neu") }, "＋ Neues Angebot zusammenstellen"),
    ...(state.listings.length ? state.listings.map((l) => {
      const cs = cardsOf(l);
      const info = l.kind === "paket"
        ? `${cs.length} Karten · ${euro(l.price_eur)} · ${l.sale_format === "auktion" ? "Auktion" : "Sofortkauf"}${l.best_offer ? " · Preisvorschlag" : ""}`
        : `${cs.filter(owned).length} Karten zum Aussuchen · ${euro(Math.min(...cs.map((c) => Number(c.sale_price_eur) || Infinity)))} bis ${euro(Math.max(0, ...cs.map((c) => Number(c.sale_price_eur) || 0)))}`;
      return h("button", { class: "row", onclick: () => go("angebote", l.id) },
        h("div", { class: "row-main" },
          h("div", { class: "row-title" }, l.title),
          h("div", { class: "row-sub" }, `${LISTING_KIND[l.kind]} · ${info}`),
          h("div", { class: "chips" }, h("span", { class: `chip sale sale-${l.status}` }, LISTING_STATUS[l.status]))));
    }) : [h("p", { class: "empty" }, "Noch keine Angebote zusammengestellt.")]));
}

// ------------------------------------------------------------------
// eBay-Verbindung (nur Admin): Schlüssel speichern, bei eBay anmelden
// ------------------------------------------------------------------
const EBAY_ACCEPT_URL = "https://rajaacloud.github.io/kartenarchiv/?ebay=ok";

async function finishEbayConnect() {
  const raw = sessionStorage.getItem("ebay-auth");
  if (!raw) return;
  sessionStorage.removeItem("ebay-auth");
  if (store.user?.role !== "admin") return;
  const p = JSON.parse(raw);
  if (p.declined) { toast("Die Verbindung mit eBay wurde abgelehnt.", 4000); go("angebote"); return; }
  toast("Verbinde mit eBay …", 2000);
  try {
    await store.ebayExchange(p.code, p.state);
    localStorage.removeItem("ebay-letzter-fehler");
    toast("✅ Mit eBay verbunden.", 4000);
  } catch (err) {
    console.error(err);
    const msg = `${new Date().toLocaleString("de-DE")}: ${err.message || err}`;
    localStorage.setItem("ebay-letzter-fehler", msg);
    toast("eBay-Verbindung fehlgeschlagen: " + (err.message || err), 7000);
  }
  go("angebote");
}

function ebayBox() {
  const box = h("details", { class: "ebaybox" }, h("summary", {}, "eBay-Verbindung: wird geladen …"));
  (async () => {
    const st = await store.ebayStatus();
    const summary = box.querySelector("summary");
    if (st.missing) {
      summary.textContent = "eBay-Verbindung: noch nicht eingerichtet";
      box.append(h("p", { class: "hint" }, "Datenbank-Update supabase/004_ebay.sql fehlt noch."));
      return;
    }
    const until = st.refresh_expires_at ? new Date(st.refresh_expires_at).toLocaleDateString("de-DE") : null;
    summary.textContent = st.connected ? `eBay-Verbindung: ✅ verbunden${until ? ` (bis ${until})` : ""}` : "eBay-Verbindung: nicht verbunden";
    box.open = !st.connected;
    const id = h("input", { value: st.client_id || "", placeholder: "z. B. Name-Kartenar-PRD-…", autocomplete: "off", autocapitalize: "none", spellcheck: "false" });
    const secret = h("input", { type: "password", placeholder: st.has_secret ? "gespeichert (leer lassen = behalten)" : "PRD-…", autocomplete: "new-password" });
    const ru = h("input", { value: st.ru_name || "", placeholder: "z. B. Name-Name-Kartena-abcdef", autocomplete: "off", autocapitalize: "none", spellcheck: "false" });
    const form = h("form", { class: "form", onsubmit: async (e) => {
      e.preventDefault();
      try { await store.ebaySaveKeys(id.value, secret.value, ru.value); toast("Gespeichert."); go("angebote"); }
      catch (err) { toast("Fehler: " + (err.message || err)); }
    } },
      h("p", { class: "hint" }, "Die Werte stehen im eBay-Entwicklerportal unter Application Keys (Production). Das Client Secret wird geschützt gespeichert und hier nie wieder angezeigt."),
      h("label", {}, "App ID (Client ID)", id),
      h("label", {}, "Cert ID (Client Secret)", secret),
      h("label", {}, "RuName (eBay Redirect URL name)", ru),
      h("button", { type: "submit", class: "secondary" }, "Speichern"));
    const connect = h("button", { type: "button", class: "primary", disabled: !(st.client_id && st.has_secret && st.ru_name), onclick: async () => {
      try { location.href = await store.ebayStart(); }
      catch (err) { toast("Fehler: " + (err.message || err)); }
    } }, st.connected ? "Neu mit eBay verbinden" : "Mit eBay verbinden");
    box.append(...[form, connect,
      st.last_error ? h("p", { class: "error" }, st.last_error) : null,
      !st.connected && localStorage.getItem("ebay-letzter-fehler") ? h("p", { class: "error" }, "Letzter Versuch: " + localStorage.getItem("ebay-letzter-fehler")) : null,
      h("p", { class: "hint" }, `Weiterleitung nach der Zustimmung (im Portal als „Auth Accepted URL“): ${EBAY_ACCEPT_URL}`)].filter(Boolean));
  })().catch((err) => console.error(err));
  return box;
}

function listingEditor(l, opts = {}) {
  const locked = l && ["wird_eingestellt", "online"].includes(l.status);
  const ed = {
    kind: l?.kind || "aussuch",
    theme: l?.theme || "",
    // gespeichert ist Verein oder Set; renderGroups verwirft, was nicht passt
    group: l?.group_label || "",
    set: l?.group_label || "",
    sort: "nummer",
    dupsOnly: !!opts.dupsOnly,
    extrasOnly: !!opts.dupsOnly, // von „Doppelt“ aus: nur überzählige Exemplare
    q: "",
    sel: new Map(state.cards.filter((c) => l && c.listing_id === l.id).map((c) => [c.id, c.sale_price_eur ?? c.value_eur ?? null])),
    titleTouched: !!l,
  };
  const candidates = () => state.cards.filter((c) => owned(c) && c.status !== "frage" &&
    (c.listing_id ? c.listing_id === l?.id : !LOCKED_SALE.includes(c.sale_status)));
  const counts = dupCounts(state.cards); // 2×, 3×, 4× … (verkaufte zählen nicht)
  const extras = extraIds(state.cards);
  const visible = () => {
    const words = norm(ed.q).split(" ").filter(Boolean);
    return sortPick(candidates().filter((c) => (!ed.theme || c.theme === ed.theme) && (!ed.set || setLabel(c) === ed.set) &&
      (!ed.group || clubOf(c) === ed.group) && (ed.extrasOnly ? extras.has(c.id) : !ed.dupsOnly || (counts.get(dupKey(c)) || 1) > 1) &&
      (!words.length || words.every((w) => norm([c.name, c.set_name, c.card_number, c.variant].join(" ")).includes(w)))), ed.sort);
  };

  const title = h("input", { name: "title", value: l?.title || "", placeholder: "Titel bei eBay (max. 80 Zeichen)", maxlength: 80,
    oninput: () => { ed.titleTouched = true; } });
  const suggestTitle = () => {
    if (ed.titleTouched) return;
    const t = themeOf(ed.theme);
    const sets = [...new Set([...ed.sel.keys()].map((id) => state.cards.find((c) => c.id === id)).filter((c) => c?.set_name).map(setLabel))];
    const set = sets.length === 1 ? sets[0] : null;
    // "Match Attax 2025/26" enthält das Thema schon
    const head = set && t && norm(set).includes(norm(t.label)) ? [set] : [t?.label, set];
    const parts = [...head, ed.group || null, ed.kind === "aussuch" ? "Karten zum Aussuchen" : "Kartenpaket"];
    title.value = parts.filter(Boolean).join(" – ").slice(0, 80);
  };
  const pricePaket = h("input", { name: "price_eur", inputmode: "decimal", value: l?.price_eur ?? "" });
  const fmt = h("select", { name: "sale_format" }, SALE_FORMATS.map(([v, t]) => h("option", { value: v, selected: (l?.sale_format || "festpreis") === v }, t)));
  const bo = h("input", { type: "checkbox", checked: l?.best_offer });
  const boMin = h("input", { inputmode: "decimal", value: l?.best_offer_min_eur ?? "" });
  const paketBox = h("div", {},
    h("div", { class: "two" }, h("label", {}, "Paketpreis €", pricePaket), h("label", {}, "Format", fmt)),
    h("div", { class: "two" }, h("label", { class: "check" }, bo, "Preisvorschlag erlauben"), h("label", {}, "Vorschläge unter € ablehnen", boMin)));
  const aussuchHint = h("p", { class: "hint" }, `Käufer wählen einzelne Karten aus. Preis je Karte unten. Immer Sofortkauf; Preisvorschlag erlaubt eBay hier nicht. Höchstens ${MAX_VARIANTS} Karten.`);
  const summary = h("p", { class: "sum" });
  const listEl = h("div", { class: "picklist" });

  const groupSel = h("select", { onchange: (e) => { ed.group = e.target.value; suggestTitle(); renderList(); } });
  const setSel = h("select", { onchange: (e) => { ed.set = e.target.value; renderGroups(); suggestTitle(); renderList(); } });
  const clubLabel = h("label", {}, "Verein", groupSel);
  const renderGroups = () => {
    const inTheme = candidates().filter((c) => !ed.theme || c.theme === ed.theme);
    // Sets nach Saison, neueste zuerst
    const sets = [...new Map(inTheme.map((c) => [setLabel(c), c.year ?? 0])).entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "de")).map(([n]) => n);
    if (ed.set && !sets.includes(ed.set)) ed.set = "";
    setSel.replaceChildren(h("option", { value: "" }, "Alle Sets und Saisons"),
      ...sets.map((n) => h("option", { value: n, selected: n === ed.set }, n)));
    const clubs = [...new Set(inTheme.filter((c) => !ed.set || setLabel(c) === ed.set).map(clubOf).filter(Boolean))].sort((a, b) => a.localeCompare(b, "de"));
    if (ed.group && !clubs.includes(ed.group)) ed.group = "";
    groupSel.replaceChildren(h("option", { value: "" }, "Alle Vereine"),
      ...clubs.map((g) => h("option", { value: g, selected: g === ed.group }, g)));
    clubLabel.hidden = !clubs.length;
  };
  const renderSummary = () => {
    const vals = [...ed.sel.keys()].map((id) => state.cards.find((c) => c.id === id)).filter(Boolean);
    const worth = vals.reduce((s, c) => s + (Number(c.value_eur) || 0), 0);
    summary.textContent = `${vals.length} Karten ausgewählt · geschätzter Wert ${euro(worth)}`;
    if (ed.kind === "paket" && !pricePaket.value && !l) pricePaket.placeholder = worth ? `Vorschlag: ${euro(worth)}` : "";
  };
  const renderKind = () => {
    const [from, to] = ed.kind === "paket" ? ["Karten zum Aussuchen", "Kartenpaket"] : ["Kartenpaket", "Karten zum Aussuchen"];
    if (title.value.endsWith(from)) title.value = title.value.slice(0, -from.length) + to;
    paketBox.hidden = ed.kind !== "paket";
    aussuchHint.hidden = ed.kind !== "aussuch";
    kindBtns.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.k === ed.kind));
    suggestTitle(); renderList();
  };
  const renderList = () => {
    const vis = visible();
    listEl.replaceChildren(...vis.map((c) => {
      const on = ed.sel.has(c.id);
      const price = h("input", { class: "pprice", inputmode: "decimal", value: ed.sel.get(c.id) ?? c.sale_price_eur ?? c.value_eur ?? "",
        hidden: ed.kind !== "aussuch" || !on, disabled: locked,
        oninput: (e) => ed.sel.set(c.id, num(e.target.value)) });
      const box = h("input", { type: "checkbox", checked: on, disabled: locked, onchange: (e) => {
        if (e.target.checked) ed.sel.set(c.id, num(price.value)); else ed.sel.delete(c.id);
        price.hidden = ed.kind !== "aussuch" || !e.target.checked;
        suggestTitle(); renderSummary();
      } });
      return h("label", { class: "pickrow" }, box,
        h("span", { class: "pickrow-main" }, c.name || "?", h("small", {}, [c.card_number && `Nr. ${c.card_number}`, c.variant, c.language !== "de" && c.language?.toUpperCase()].filter(Boolean).join(" · "))),
        (counts.get(dupKey(c)) || 1) > 1 ? h("span", { class: `dup dup-${Math.min(counts.get(dupKey(c)), 3)}` }, `${counts.get(dupKey(c))}×`) : null,
        h("span", { class: "pickrow-val" }, euro(c.value_eur)), price);
    }));
    if (!vis.length) listEl.replaceChildren(h("p", { class: "empty" }, "Keine passenden Karten. Karten in anderen Angeboten oder bereits verkaufte werden nicht angezeigt."));
    renderSummary();
  };

  const kindBtns = h("div", { class: "seg" }, [["aussuch", "Aussuch-Angebot"], ["paket", "Themen-/Vereinspaket"]].map(([k, t]) =>
    h("button", { type: "button", "data-k": k, disabled: locked, onclick: () => { ed.kind = k; renderKind(); } }, t)));

  async function save() {
    const ids = [...ed.sel.keys()];
    if (ids.length < 2) { toast("Bitte mindestens 2 Karten auswählen."); return; }
    if (ed.kind === "aussuch" && ids.length > MAX_VARIANTS) { toast(`Höchstens ${MAX_VARIANTS} Karten pro Aussuch-Angebot.`); return; }
    if (!title.value.trim()) { toast("Bitte einen Titel eingeben."); return; }
    if (ed.kind === "aussuch" && ids.some((id) => !(ed.sel.get(id) > 0))) { toast("Bitte für jede Karte einen Preis eintragen."); return; }
    if (ed.kind === "paket" && !(num(pricePaket.value) > 0)) { toast("Bitte einen Paketpreis eintragen."); return; }
    const fields = {
      kind: ed.kind, title: title.value.trim(), theme: ed.theme || null, group_label: ed.group || ed.set || null,
      sale_format: ed.kind === "paket" ? fmt.value : "festpreis",
      price_eur: ed.kind === "paket" ? num(pricePaket.value) : null,
      best_offer: ed.kind === "paket" && bo.checked,
      best_offer_min_eur: ed.kind === "paket" && bo.checked ? num(boMin.value) : null,
    };
    try {
      const saved = await store.saveListing(fields, l?.id);
      const before = state.cards.filter((c) => l && c.listing_id === l.id).map((c) => c.id);
      const removed = before.filter((id) => !ed.sel.has(id));
      await store.updateCards(removed, { listing_id: null, for_sale: false, sale_status: null });
      await store.updateCards(ids, { listing_id: saved.id, for_sale: true, sale_status: "vorgemerkt" });
      if (ed.kind === "aussuch") {
        for (const id of ids) {
          const c = state.cards.find((x) => x.id === id);
          if (Number(c.sale_price_eur) !== ed.sel.get(id)) await store.updateCards([id], { sale_price_eur: ed.sel.get(id) });
        }
      }
      await refresh();
      toast("Angebot gespeichert.");
      go("angebote");
    } catch (err) { console.error(err); toast("Fehler: " + (err.message || err)); }
  }
  async function dissolve() {
    if (!confirm("Angebot auflösen? Die Karten bleiben im Archiv und sind danach nicht mehr zum Verkauf vorgemerkt.")) return;
    try {
      await store.updateCards(state.cards.filter((c) => c.listing_id === l.id).map((c) => c.id), { listing_id: null, for_sale: false, sale_status: null });
      await store.deleteListing(l.id);
      await refresh(); toast("Angebot aufgelöst."); go("angebote");
    } catch (err) { console.error(err); toast("Fehler: " + (err.message || err)); }
  }

  $view.append(
    opts.dupsOnly
      ? h("button", { class: "link back", onclick: () => go("doppelt") }, "← Doppelte")
      : h("button", { class: "link back", onclick: () => go("angebote") }, "← Alle Angebote"),
    h("h2", { class: "page" }, l ? "Angebot bearbeiten" : "Neues Angebot"),
    h("div", {},
      locked ? h("p", { class: "hint" }, "Das Angebot läuft gerade auf eBay und kann hier nicht geändert werden.") : null,
      l?.error ? h("p", { class: "error" }, l.error) : null),
    h("div", { class: "form" },
      h("fieldset", {}, h("legend", {}, "Angebotsart"), kindBtns, aussuchHint, paketBox),
      h("fieldset", {}, h("legend", {}, "Karten auswählen"),
        h("div", { class: "two" },
          h("label", {}, "Thema", h("select", { onchange: (e) => { ed.theme = e.target.value; ed.group = ""; ed.set = ""; renderGroups(); suggestTitle(); renderList(); } },
            h("option", { value: "" }, "Alle Themen"), THEMES.map((t) => h("option", { value: t.id, selected: ed.theme === t.id }, t.label)))),
          h("label", {}, "Set / Saison", setSel)),
        h("div", { class: "two" },
          clubLabel,
          h("label", {}, "Sortieren nach", h("select", { onchange: (e) => { ed.sort = e.target.value; renderList(); } },
            ...PICK_SORTS.map(([v, t]) => h("option", { value: v }, t))))),
        h("input", { type: "search", class: "search", placeholder: "Suchen …", oninput: (e) => { ed.q = e.target.value; renderList(); } }),
        opts.dupsOnly
          ? h("label", { class: "check" }, h("input", { type: "checkbox", checked: ed.extrasOnly, onchange: (e) => { ed.extrasOnly = e.target.checked; renderList(); } }), "Nur überzählige anzeigen (das beste Exemplar bleibt)")
          : h("label", { class: "check" }, h("input", { type: "checkbox", checked: ed.dupsOnly, onchange: (e) => { ed.dupsOnly = e.target.checked; renderList(); } }), "Nur doppelte anzeigen (2× und mehr)"),
        h("div", { class: "pickbar" },
          h("button", { type: "button", class: "linkbtn", disabled: locked, onclick: () => { visible().forEach((c) => ed.sel.has(c.id) || ed.sel.set(c.id, c.sale_price_eur ?? c.value_eur ?? null)); suggestTitle(); renderList(); } }, "Alle angezeigten auswählen"),
          h("button", { type: "button", class: "linkbtn", disabled: locked, title: "Von jeder mehrfach vorhandenen Karte bleibt ein Exemplar in der Sammlung", onclick: () => {
            // je Karte das beste Exemplar behalten (gleiche Regel wie unter „Doppelt“), die übrigen auswählen
            for (const c of visible()) {
              if ((counts.get(dupKey(c)) || 1) < 2) continue;
              if (!extras.has(c.id)) { ed.sel.delete(c.id); continue; }
              if (!ed.sel.has(c.id)) ed.sel.set(c.id, c.sale_price_eur ?? c.value_eur ?? null);
            }
            suggestTitle(); renderList();
          } }, "Nur Extras (je 1 behalten)"),
          h("button", { type: "button", class: "linkbtn", disabled: locked, onclick: () => { visible().forEach((c) => ed.sel.delete(c.id)); suggestTitle(); renderList(); } }, "Keine")),
        summary, listEl),
      h("fieldset", {}, h("legend", {}, "Titel"), title),
      h("div", { class: "actions" },
        locked ? null : h("button", { type: "button", class: "primary", onclick: save }, "Angebot speichern"),
        l && !locked ? h("button", { type: "button", class: "danger", onclick: dissolve }, "Angebot auflösen") : null)));
  renderGroups();
  renderKind();
}

function fact(label, value, note) {
  return h("div", { class: "fact" }, h("span", {}, label), h("b", {}, value), note ? h("small", {}, note) : null);
}

// ------------------------------------------------------------------
// Anmeldung
// ------------------------------------------------------------------
function viewLogin() {
  document.getElementById("tabs").hidden = true;
  document.getElementById("usermenu").hidden = true;
  const err = h("p", { class: "error" });
  const form = h("form", { class: "form login", onsubmit: async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    try { await store.login(fd.get("name"), fd.get("pin")); start(); }
    catch (x) { err.textContent = x.message; }
  } },
    h("div", { class: "big" }, "🃏"),
    h("h2", {}, "Willkommen!"),
    h("label", {}, "Dein Name oder E-Mail", h("input", { name: "name", autocomplete: "username", autocapitalize: "none", required: true })),
    h("label", {}, "PIN", h("input", { name: "pin", type: "password", inputmode: "numeric", autocomplete: "current-password", required: true })),
    err,
    h("button", { type: "submit", class: "primary" }, "Anmelden"));
  $view.replaceChildren(form);
}

async function start() {
  document.getElementById("tabs").hidden = false;
  document.getElementById("usermenu").hidden = false;
  document.getElementById("btn-user").textContent = `${store.user.name} ▾`;
  updateTodoBadge();
  await refresh();
  go("archiv");
  finishEbayConnect();
  // Fotos der geteilten Tauschliste nachziehen (z. B. für neue Doppelte)
  trade.syncPhotos().catch((err) => console.error("Tauschfotos", err));
}

// Menü unter dem Namen: Change-Log und Abmelden
(() => {
  const btn = document.getElementById("btn-user");
  const list = document.getElementById("usermenu-list");
  const close = () => { list.hidden = true; btn.setAttribute("aria-expanded", "false"); };
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    list.hidden = !list.hidden;
    btn.setAttribute("aria-expanded", String(!list.hidden));
  });
  document.addEventListener("click", (e) => { if (!e.target.closest("#usermenu")) close(); });
  document.getElementById("btn-todo").addEventListener("click", async () => { close(); await refresh(); go("todo"); });
  document.getElementById("btn-changelog").addEventListener("click", () => { close(); go("changelog"); });
  document.getElementById("btn-logout").addEventListener("click", async () => { close(); await store.logout(); viewLogin(); });
})();

// ------------------------------------------------------------------
// Change-Log (Einträge stehen in changelog.json, neueste zuerst)
// ------------------------------------------------------------------
// Screenshot groß anzeigen, Tippen schließt
function showShot(b) {
  const o = h("div", { class: "cl-zoom", onclick: () => o.remove() },
    h("img", { src: `changelog/${b.datei}`, alt: b.text || "" }), b.text ? h("p", {}, b.text) : null);
  document.body.append(o);
}

async function viewChangelog() {
  $view.append(h("h2", { class: "page" }, "Change-Log"), h("p", { class: "hint" }, "Was sich in der App zuletzt geändert hat."));
  try {
    const list = await (await fetch(`changelog.json?t=${Date.now()}`, { cache: "no-store" })).json();
    $view.append(h("div", { class: "changelog" }, list.map((e) =>
      h("section", { class: "cl-day" },
        h("h3", {}, new Date(e.datum + "T12:00:00").toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long", year: "numeric" })),
        h("ul", {}, e.punkte.map((p) => h("li", {}, p))),
        e.bilder?.length ? h("div", { class: "cl-shots" }, e.bilder.map((b) =>
          h("button", { type: "button", class: "cl-shot", onclick: () => showShot(b) },
            h("img", { src: `changelog/${b.datei}`, alt: b.text || "", loading: "lazy" }),
            b.text ? h("small", {}, b.text) : null))) : null))));
  } catch {
    $view.append(h("p", { class: "empty" }, "Change-Log konnte nicht geladen werden."));
  }
}

(async () => {
  document.getElementById("demo-banner").hidden = !DEMO;
  // Rückkehr von der eBay-Zustimmungsseite: Code merken, Adresse aufräumen (vor einem möglichen Neuladen)
  const q = new URLSearchParams(location.search);
  if (q.has("code") && q.has("state")) sessionStorage.setItem("ebay-auth", JSON.stringify({ code: q.get("code"), state: q.get("state") }));
  if (q.get("ebay") === "abgelehnt") sessionStorage.setItem("ebay-auth", JSON.stringify({ declined: true }));
  if (q.has("code") || q.has("ebay")) history.replaceState(null, "", location.pathname);
  if (await checkUpdate()) return;
  try {
    const user = await store.init();
    if (user) await start(); else viewLogin();
  } catch (e) {
    console.error(e);
    $view.replaceChildren(h("p", { class: "error" }, "Die App konnte nicht starten: " + (e.message || e)));
  }
})();
