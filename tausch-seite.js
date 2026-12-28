// Öffentliche Tauschliste (ohne Login). Fragt nur die Datenbankfunktion tauschliste() ab.
// Der Schlüssel steht hinter dem # im Link und wird deshalb nicht an den Webserver geschickt.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js?v=202612281312";

const THEMES = [["pokemon", "⚡ Pokémon"], ["onepiece", "🏴‍☠️ One Piece"], ["matchattax", "⚽ Match Attax"],
  ["toppschrome", "✨ Topps Chrome"]];
const LANGS = { de: "Deutsch", en: "Englisch", ja: "Japanisch", zh: "Chinesisch", fr: "Französisch", it: "Italienisch", es: "Spanisch", andere: "Andere Sprache" };
const view = document.getElementById("view");
const box = document.getElementById("lightbox");
box.addEventListener("click", () => { box.hidden = true; });

function el(tag, attrs, ...children) {
  const e = document.createElement(tag);
  Object.assign(e, attrs);
  e.append(...children.filter((c) => c != null && c !== ""));
  return e;
}
const countLabel = (n) => (n === 1 ? "1 Karte" : `${n} Karten`);
const message = (text) => view.replaceChildren(el("p", { className: "empty" }, text));
const details = (c) => [c.set_name, c.card_number && `Nr. ${c.card_number}`, c.year, c.variant].filter(Boolean).join(" · ");
const photoUrl = (p) => /^[0-9a-f-]{36}\.jpg$/.test(p ?? "") ? `${SUPABASE_URL}/storage/v1/object/public/tausch/${p}` : null;

function offer(c) {
  const url = photoUrl(c.photo);
  let pic = el("div", { className: "nophoto" }, "Foto folgt");
  if (url) {
    pic = el("button", { type: "button", className: "imgbtn cardframe", onclick: () => { box.querySelector("img").src = url; box.hidden = false; } },
      el("img", { src: url, alt: c.name || "Karte", loading: "lazy" }));
  }
  return el("article", { className: `offer${c.for_sale ? " off" : ""}` }, pic,
    el("b", {}, c.name || `Nr. ${c.card_number}`),
    el("small", {}, details(c)),
    el("small", {}, [LANGS[c.language], c.condition && `Zustand: ${c.condition}`].filter(Boolean).join(" · ")),
    c.for_sale ? el("span", { className: "chip" }, `${c.count > 1 ? `${c.count}× ` : ""}Steht zum Verkauf`)
      : c.count > 1 ? el("span", { className: "chip" }, `${c.count}× da`) : null);
}

function wish(w) {
  return el("div", { className: "row" }, el("div", { className: "row-main" },
    el("div", { className: "row-title" }, w.name),
    el("div", { className: "row-sub" }, [details(w), LANGS[w.language]].filter(Boolean).join(" · "))));
}

function byTheme(list, render, wrapClass) {
  return THEMES.flatMap(([id, label]) => {
    const part = list.filter((c) => c.theme === id);
    return part.length ? [el("h3", {}, label), el("div", { className: wrapClass }, ...part.map(render))] : [];
  });
}

async function load() {
  const link = location.hash.slice(1);
  if (!/^[0-9a-f-]{36}$/i.test(link)) return message("Dieser Link ist nicht vollständig. Bitte lass ihn Dir noch einmal schicken.");
  let data;
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/tauschliste`, {
      method: "POST", headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ link }) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    data = await r.json();
  } catch (err) {
    console.error(err);
    return message("Die Tauschliste lädt gerade nicht. Bitte versuch es später noch einmal.");
  }
  if (!data) return message("Dieser Link ist nicht mehr gültig. Bitte frag nach einem neuen.");
  // Karten im Verkauf stehen grau dabei, zählen aber nicht als Angebot
  const all = [...data.bieten, ...(data.verkauf ?? []).map((c) => ({ ...c, for_sale: true }))].sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999) || (a.number_sort ?? 99999) - (b.number_sort ?? 99999) ||
    String(a.name ?? "").localeCompare(String(b.name ?? ""), "de"));
  view.replaceChildren(
    el("p", { className: "hint" }, "Etwas dabei? Dann melde Dich bei der Person, von der Du den Link hast."),
    el("section", { className: "group" }, el("h2", {}, "🎁 Wir bieten", el("small", {}, countLabel(data.bieten.reduce((s, c) => s + c.count, 0)))),
      ...(all.length ? byTheme(all, offer, "offers") : [el("p", { className: "empty" }, "Gerade ist nichts zum Tauschen da.")])),
    el("section", { className: "group" }, el("h2", {}, "🔍 Wir suchen", el("small", {}, countLabel(data.suchen.length))),
      ...(data.suchen.length ? byTheme(data.suchen, wish, "") : [el("p", { className: "empty" }, "Gerade steht nichts auf der Wunschliste.")])));
}
window.addEventListener("hashchange", load);
load();
