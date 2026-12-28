// Tauschen: „Wir bieten“, „Wir suchen“, Link zum Teilen und Tauschhilfe.
// Die Oberfläche bekommt ihre Helfer aus app.js übergeben (createTrade).

const CONDITION_ORDER = ["mint", "near mint", "excellent", "good", "light played", "played", "poor"];
// "Near Mint (geschätzt)" -> "Near Mint"
export const plainCondition = (s) => String(s ?? "").split("(")[0].trim();
export const conditionRank = (c) => {
  const i = CONDITION_ORDER.indexOf(plainCondition(c.condition).toLowerCase());
  return i < 0 ? 99 : i;
};

// Exemplare im Verkauf, vom Vormerken bis zum laufenden Angebot
const forSale = (c) => !!c.sale_status && !["beendet", "verkauft"].includes(c.sale_status);

// Bestimmte Karten nach gleicher Karte gruppiert, bestes Exemplar zuerst, ohne verkaufte
function cardGroups(cards, dupKey) {
  const groups = new Map();
  for (const c of cards) {
    const key = dupKey(c);
    if (!key || c.status !== "bewertet" || c.sale_status === "verkauft") continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  return [...groups.values()].filter((g) => g.length > 1).map((g) =>
    [...g].sort((a, b) => conditionRank(a) - conditionRank(b) ||
      String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id))));
}

// Welche Karten sind zum Tauschen übrig? Das am besten erhaltene Exemplar bleibt in
// der Sammlung, Exemplare im Verkauf werden nicht angeboten.
// Muss zur Funktion tauschliste() in supabase/006_tausch_verkauf.sql passen.
export function tradeOffers(cards, dupKey) {
  return cardGroups(cards, dupKey).map((all) => {
    const copies = all.filter((c) => !forSale(c)).slice(1);
    return { all, copies, card: copies[0], hidden: all.some((c) => c.trade_hidden) };
  }).filter((o) => o.copies.length);
}

// Doppelte, die gerade zum Verkauf stehen: nur zur Ansicht, nicht zum Tauschen.
// Gleiche Regel wie in tauschliste(), siehe oben.
export function tradeForSale(cards, dupKey) {
  return cardGroups(cards, dupKey).map((all) => {
    const copies = all.filter(forSale);
    return { all, copies, card: copies[0], hidden: all.some((c) => c.trade_hidden) };
  }).filter((o) => o.copies.length);
}

// Vergleicht zwei Seiten eines Tauschs (Werte in EUR, null = unbekannt).
export function fairness(give, get) {
  if (!give.length || !get.length) return { level: "leer" };
  const sum = (list) => list.reduce((s, x) => s + Math.round(Number(x.value) * 100), 0);
  const missing = [...give, ...get].filter((x) => x.value == null || Number.isNaN(Number(x.value)));
  if (missing.length) return { level: "unbekannt", missing };
  const a = sum(give), b = sum(get);
  const diff = b - a, off = Math.abs(diff), big = Math.max(a, b);
  const level = off <= Math.max(20, big * 0.1) ? "fair" : off <= Math.max(50, big * 0.25) ? "fast" : "unfair";
  return { level, give: a / 100, get: b / 100, diff: diff / 100 };
}

// Grenzen einer kostenlosen Anzeige bei Kleinanzeigen
export const AD_LIMITS = { title: 65, text: 4000, photos: 20 };

// Titel und Text für eine Tauschanzeige. Bewusst ohne Link, Namen und Werte.
// offers: sortierte Angebote aus tradeOffers(), themes: [{ id, label }]
export function adText(offers, wishes, themes) {
  const used = themes.filter((t) => offers.some((o) => o.card.theme === t.id) || wishes.some((w) => w.theme === t.id));
  const title = [`Tausche ${used.map((t) => t.label).join(", ")} Karten, viele Doppelte`, `Tausche ${used.map((t) => t.label).join(", ")} Karten`]
    .find((x) => x.length <= AD_LIMITS.title) || "Tausche Sammelkarten";
  const line = (c, n = 1) => `- ${[c.card_number && `Nr. ${c.card_number}`, c.name].filter(Boolean).join(" ")}` +
    `${c.variant ? `, ${c.variant}` : ""}${c.language && c.language !== "de" ? ` (${c.language.toUpperCase()})` : ""}${n > 1 ? ` (${n}x)` : ""}`;
  // Zeilen unter Überschriften aus Thema und Set, damit der Setname nur einmal dasteht
  const block = (items) => {
    const groups = new Map();
    for (const { card, n } of items) {
      const theme = themes.find((t) => t.id === card.theme)?.label || "";
      const head = card.set_name ? (card.set_name.includes(theme) ? card.set_name : `${theme}, ${card.set_name}`) : theme;
      if (!groups.has(head)) groups.set(head, []);
      groups.get(head).push(line(card, n));
    }
    return [...groups].flatMap(([head, lines]) => [`${head}:`, ...lines]);
  };
  // Kürzt auf die erlaubte Länge und sagt, wie viele Zeilen fehlen
  const fit = (lines, max) => {
    const total = lines.filter((l) => l.startsWith("- ")).length;
    const out = [];
    let length = 0, shown = 0;
    for (const l of lines) {
      if (length + l.length + 1 > max - 40) break;
      out.push(l); length += l.length + 1;
      if (l.startsWith("- ")) shown++;
    }
    if (shown < total) {
      if (out.length && !out.at(-1).startsWith("- ")) out.pop();
      out.push(`- und ${total - shown} weitere, einfach fragen`);
    }
    return out;
  };
  const intro = ["Hallo, wir tauschen doppelte Sammelkarten.", ""];
  const outro = ["", "Privater Tausch, Abholung oder Versand nach Absprache.", "Schreib gern, welche Karten Dich interessieren und was Du zum Tauschen hast."];
  const room = AD_LIMITS.text - [...intro, ...outro].join("\n").length - 60;
  const wishLines = fit(block(wishes.map((w) => ({ card: w, n: 1 }))), Math.floor(room / 3));
  const offerLines = fit(block(offers.map((o) => ({ card: o.card, n: o.copies.length }))), room - wishLines.join("\n").length);
  return { title, text: [...intro,
    ...(offerLines.length ? ["WIR BIETEN", ...offerLines] : []),
    ...(wishLines.length ? [offerLines.length ? "\nWIR SUCHEN" : "WIR SUCHEN", ...wishLines] : []),
    ...outro].join("\n") };
}

export function createTrade({ h, store, state, THEMES, LANGS, themeOf, euro, num, norm, sortCards, dupKey, owned,
  setImg, photoPath, toast, refresh, go }) {
  // Angefangener Tausch; bleibt beim Wechsel zwischen den Ansichten erhalten
  const deal = { give: [], get: [] };
  const offers = () => tradeOffers(state.cards, dupKey);
  const sales = () => tradeForSale(state.cards, dupKey);
  const isAdmin = () => store.user?.role === "admin";
  const describe = (c) => [c.set_name, c.card_number && `Nr. ${c.card_number}`, c.variant, c.year].filter(Boolean).join(" · ");
  const countLabel = (n) => (n === 1 ? "1 Karte" : `${n} Karten`);
  const icon = (c) => themeOf(c.theme)?.icon || "🃏";

  function thumb(c) {
    const img = h("img", { class: "thumb", alt: "", loading: "lazy" });
    setImg(img, photoPath(c, "front"), true);
    return h("span", { class: "cardframe thumbframe" }, img);
  }

  function setupHint(err) {
    // Tabelle oder Spalte fehlt: supabase/003_tauschliste.sql wurde noch nicht ausgeführt
    const missing = ["PGRST205", "PGRST204", "42P01", "42703"].includes(err?.code);
    return h("p", { class: "hint" }, missing
      ? "Die Tauschliste ist noch nicht eingerichtet: Datenbank-Update supabase/003_tauschliste.sql fehlt."
      : "Laden hat nicht geklappt: " + (err?.message || err));
  }

  // Fotokopien für den Link auf den aktuellen Stand bringen (nur Admin, läuft im Hintergrund)
  async function syncPhotos() {
    if (!isAdmin()) return;
    const cards = [...offers(), ...sales()].filter((o) => !o.hidden).map((o) => o.card);
    await store.syncTradePhotos(cards);
  }

  // ---------------------------------------------------------------- Link
  function linkBox(share) {
    const box = h("section", { class: "tradebox" });
    const url = () => new URL(`tausch.html#${share.token}`, location.href.split(/[?#]/)[0]).href;
    const change = async (patch, msg) => {
      box.querySelectorAll("button").forEach((b) => { b.disabled = true; });
      try {
        share = await store.setTradeShare(patch);
        toast(msg);
        render();
        await syncPhotos();
      } catch (err) { console.error(err); toast("Hat nicht geklappt: " + (err.message || err)); render(); }
    };
    const render = () => box.replaceChildren(...(share?.active ? [
      h("h3", {}, "🔗 Link zum Teilen"),
      h("p", { class: "hint" }, "Wer den Link hat, sieht nur die Tauschkarten und eure Wünsche. Keine Namen, keine Werte, keine Notizen."),
      h("input", { class: "search", readonly: true, value: url(), "aria-label": "Link zur Tauschliste", onclick: (e) => e.target.select() }),
      h("button", { class: "primary", onclick: async () => {
        try {
          if (navigator.share) await navigator.share({ title: "Unsere Tauschliste", url: url() });
          else { await navigator.clipboard.writeText(url()); toast("Link kopiert."); }
        } catch (err) { if (err.name !== "AbortError") toast("Bitte den Link oben von Hand kopieren."); }
      } }, "Link teilen"),
      h("div", { class: "linkrow" },
        h("a", { class: "linkbtn", href: url(), target: "_blank", rel: "noopener" }, "Vorschau"),
        h("button", { class: "linkbtn", onclick: () => {
          if (confirm("Neuen Link machen? Der alte Link funktioniert dann nicht mehr.")) change({ active: true, renew: true }, "Neuer Link ist fertig.");
        } }, "Neuer Link"),
        h("button", { class: "linkbtn", onclick: () => {
          if (confirm("Link ausschalten? Dann kann niemand mehr die Liste öffnen.")) change({ active: false, renew: true }, "Link ist aus.");
        } }, "Ausschalten")),
    ] : [
      h("h3", {}, "🔗 Link zum Teilen"),
      h("p", { class: "hint" }, "Noch aus. Mit dem Link sehen andere nur die Tauschkarten und eure Wünsche. Keine Namen, keine Werte, keine Notizen."),
      h("button", { class: "primary", onclick: () => change({ active: true }, "Link ist an.") }, "Link einschalten"),
    ]));
    render();
    return box;
  }

  // ---------------------------------------------------------------- Wir bieten
  // Gruppen anbieten oder behalten; gilt immer für alle Exemplare einer Karte
  async function setOffered(groups, offered) {
    const ids = [...new Set(groups.flatMap((o) => o.all))].filter((c) => !!c.trade_hidden === offered).map((c) => c.id);
    try {
      // In Portionen, damit die Anfrage bei vielen Karten nicht zu lang wird
      for (let i = 0; i < ids.length; i += 100) await store.updateCards(ids.slice(i, i + 100), { trade_hidden: !offered });
    } catch (err) { console.error(err); toast("Hat nicht geklappt: " + (err.message || err)); }
    await refresh().catch((err) => console.error(err));
    if (state.tab === "doppelt" && state.arg === "liste") go("doppelt", "liste");
  }

  // Ein Haken für alle: an = alle angeboten, Strich = nur ein Teil
  function offerAllBox(list) {
    const n = list.filter((o) => !o.hidden).length;
    const box = h("input", { type: "checkbox", checked: n === list.length, onchange: () => {
      box.disabled = true;
      return setOffered([...list, ...sales()], box.checked);
    } });
    box.indeterminate = n > 0 && n < list.length;
    return h("label", { class: "check offer-all" }, box,
      h("span", {}, "Alle doppelten Karten anbieten", h("small", {}, `${n} von ${list.length} ausgewählt`)));
  }

  function offerRow(o) {
    const c = o.card;
    const n = o.copies.length;
    return h("div", { class: `row trade-row${o.hidden ? " off" : ""}` },
      h("button", { class: "imglink", "aria-label": `${c.name} öffnen`, onclick: () => go("karte", c.id) }, thumb(c)),
      h("div", { class: "row-main" },
        h("div", { class: "row-title" }, c.name || `Nr. ${c.card_number}`),
        h("div", { class: "row-sub" }, `${icon(c)} ${describe(c)}`),
        h("div", { class: "chips" }, h("span", { class: "chip" }, o.hidden ? "Wird nicht angeboten" : `${n}× abzugeben`))),
      h("button", { class: "small", onclick: (e) => {
        e.currentTarget.disabled = true;
        return setOffered([o], o.hidden);
      } }, o.hidden ? "Anbieten" : "Behalten"));
  }

  // Karte im Verkauf: ausgegraut und ohne Knopf, damit niemand sie zum Tausch zusagt
  function saleRow(o) {
    const c = o.card;
    return h("div", { class: "row trade-row off" },
      h("button", { class: "imglink", "aria-label": `${c.name} öffnen`, onclick: () => go("karte", c.id) }, thumb(c)),
      h("div", { class: "row-main" },
        h("div", { class: "row-title" }, c.name || `Nr. ${c.card_number}`),
        h("div", { class: "row-sub" }, `${icon(c)} ${describe(c)}`),
        h("div", { class: "chips" }, h("span", { class: "chip" }, `${o.copies.length > 1 ? `${o.copies.length}× ` : ""}Steht zum Verkauf`))));
  }

  // ---------------------------------------------------------------- Wir suchen
  function wishForm(w, done) {
    const field = (label, name, attrs = {}) => h("label", {}, label, h("input", { name, value: w?.[name] ?? "", ...attrs }));
    const form = h("form", { class: "form tradebox", onsubmit: async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const text = (k) => fd.get(k).trim() || null;
      const value = num(fd.get("value_eur").trim());
      if (Number.isNaN(value) || value < 0) { toast("Bitte den Wert als Zahl eingeben, z. B. 1,50."); return; }
      try {
        await store.saveWish(w?.id, { theme: fd.get("theme"), name: text("name"), set_name: text("set_name"),
          card_number: text("card_number"), variant: text("variant"), language: text("language"), value_eur: value, note: text("note") });
        toast("Gespeichert.");
        done();
      } catch (err) { console.error(err); toast("Hat nicht geklappt: " + (err.message || err)); }
    } },
      h("h3", {}, w ? "Wunschkarte ändern" : "Neue Wunschkarte"),
      h("label", {}, "Thema", h("select", { name: "theme" },
        THEMES.map((t) => h("option", { value: t.id, selected: (w?.theme || "matchattax") === t.id }, `${t.icon} ${t.label}`)))),
      field("Name der Karte *", "name", { required: true, placeholder: "z. B. Glurak ex" }),
      h("div", { class: "two" }, field("Kartennummer", "card_number"), field("Set", "set_name")),
      h("div", { class: "two" }, field("Variante", "variant", { placeholder: "Holo, Reverse …" }),
        h("label", {}, "Sprache", h("select", { name: "language" }, h("option", { value: "" }, "Egal"),
          LANGS.map(([v, l]) => h("option", { value: v, selected: w?.language === v }, l))))),
      field("Wert in € (für die Tauschhilfe)", "value_eur", { inputmode: "decimal", placeholder: "z. B. 1,50" }),
      field("Notiz (nur für euch)", "note"),
      h("button", { type: "submit", class: "primary" }, "Speichern"),
      h("button", { type: "button", class: "secondary", onclick: done }, "Abbrechen"));
    return form;
  }

  function wishRow(w, edit, reload) {
    return h("div", { class: "row trade-row" },
      h("button", { class: "row-main plain", onclick: edit },
        h("div", { class: "row-title" }, w.name),
        h("div", { class: "row-sub" }, [`${icon(w)} ${describe(w)}`, w.language && LANGS.find(([v]) => v === w.language)?.[1]].filter(Boolean).join(" · ")),
        w.note ? h("div", { class: "row-sub" }, `📝 ${w.note}`) : null),
      h("div", { class: "row-right" }, h("div", { class: "value" }, w.value_eur != null ? euro(w.value_eur) : ""),
        h("button", { class: "small", onclick: async () => {
          if (!confirm(`„${w.name}“ von der Wunschliste nehmen?`)) return;
          try { await store.deleteWish(w.id); reload(); } catch (err) { console.error(err); toast("Hat nicht geklappt: " + (err.message || err)); }
        } }, "Haben wir")));
  }

  // ---------------------------------------------------------------- Anzeige für Kleinanzeigen
  function adBox(list, wishes) {
    const box = h("section", { class: "tradebox form" });
    const themes = THEMES.filter((t) => list.some((o) => o.card.theme === t.id));
    let theme = "";
    const copy = async (field, what) => {
      try { await navigator.clipboard.writeText(field.value); toast(`${what} kopiert.`); }
      catch { field.select(); toast("Bitte den markierten Text von Hand kopieren."); }
    };

    function photoButton(chosen) {
      // Das Teilen-Fenster öffnet nur direkt nach einem Tipp, deshalb erst laden, dann speichern
      const btn = h("button", { type: "button", class: "secondary", disabled: !chosen.length, onclick: async () => {
        btn.disabled = true; btn.textContent = "Fotos werden geladen …";
        try {
          const files = await Promise.all(chosen.map(async (c, i) => {
            const r = await fetch(await store.photoUrl(c.front_path));
            if (!r.ok) throw new Error("Foto nicht geladen");
            return new File([await r.blob()], `karte-${String(i + 1).padStart(2, "0")}.jpg`, { type: "image/jpeg" });
          }));
          const save = h("button", { type: "button", class: "secondary", onclick: async () => {
            if (navigator.canShare?.({ files })) {
              try { await navigator.share({ files }); } catch (err) { if (err.name !== "AbortError") toast("Speichern hat nicht geklappt."); }
              return;
            }
            for (const f of files) {
              const url = URL.createObjectURL(f);
              h("a", { href: url, download: f.name }).click();
              setTimeout(() => URL.revokeObjectURL(url), 60000);
              await new Promise((res) => setTimeout(res, 250));
            }
          } }, `${files.length} Fotos speichern`);
          btn.replaceWith(save);
        } catch (err) { console.error(err); btn.disabled = false; btn.textContent = "Fotos noch einmal laden"; toast("Die Fotos konnten nicht geladen werden."); }
      } }, `Fotos laden (${chosen.length})`);
      return btn;
    }

    const render = () => {
      const offersFor = list.filter((o) => !theme || o.card.theme === theme);
      const ad = adText(offersFor, wishes.filter((w) => !theme || w.theme === theme), THEMES);
      // Nur zugeschnittene Fotos, die wertvollsten Karten zuerst
      const chosen = offersFor.map((o) => o.card).filter((c) => c.front_path?.includes("/front-zugeschnitten-"))
        .sort((a, b) => (b.value_eur ?? 0) - (a.value_eur ?? 0)).slice(0, AD_LIMITS.photos);
      const title = h("input", { value: ad.title, maxlength: AD_LIMITS.title });
      const text = h("textarea", { rows: 10, maxlength: AD_LIMITS.text, value: ad.text });
      box.replaceChildren(
        h("h3", {}, "📣 Anzeige für Kleinanzeigen"),
        h("p", { class: "hint" }, "Text und Fotos hier holen und die Anzeige bei Kleinanzeigen selbst einstellen, am besten unter „Verschenken & Tauschen“, „Tauschen“. Ohne Link, Namen und Werte."),
        themes.length > 1 ? h("label", {}, "Welche Karten?", h("select", { onchange: (e) => { theme = e.target.value; render(); } },
          h("option", { value: "" }, "Alle"), themes.map((t) => h("option", { value: t.id, selected: t.id === theme }, t.label)))) : "",
        h("label", {}, "Titel", title),
        h("button", { type: "button", class: "secondary", onclick: () => copy(title, "Titel") }, "Titel kopieren"),
        h("label", {}, "Text", text),
        h("button", { type: "button", class: "secondary", onclick: () => copy(text, "Text") }, "Text kopieren"),
        photoButton(chosen));
    };
    render();
    return box;
  }

  async function viewList(root) {
    const list = sortCards(offers().map((o) => o.card)).map((c) => offers().find((o) => o.card === c));
    const active = list.filter((o) => !o.hidden);
    const onSale = sales();
    // Verkaufskarten stehen in derselben Reihenfolge direkt bei den Tauschkarten
    const rows = new Map([...list.map((o) => [o.card, offerRow(o)]), ...onSale.map((o) => [o.card, saleRow(o)])]);
    const linkSlot = h("div");
    const adSlot = h("div");
    const wishSlot = h("div");
    root.append(linkSlot,
      h("div", { class: "group" }, h("h2", {}, "🎁 Wir bieten", h("small", {}, countLabel(active.reduce((s, o) => s + o.copies.length, 0))))),
      h("p", { class: "hint" }, "Kommt automatisch aus dem Archiv. Euer schönstes Exemplar bleibt immer bei euch. Karten im Verkauf sind grau und gerade nicht zum Tauschen da."),
      list.length ? offerAllBox(list) : "",
      ...(rows.size ? sortCards([...rows.keys()]).map((c) => rows.get(c)) : [h("p", { class: "empty" }, "Noch keine Karten zum Tauschen übrig.")]),
      wishSlot, adSlot);

    async function wishes() {
      let rows;
      try { rows = await store.listWishes(); } catch (err) { console.error(err); wishSlot.replaceChildren(setupHint(err)); return false; }
      const edit = (w) => { const f = wishForm(w, wishes); wishSlot.replaceChildren(f); f.scrollIntoView({ block: "start" }); };
      wishSlot.replaceChildren(
        h("div", { class: "group" }, h("h2", {}, "🔍 Wir suchen", h("small", {}, countLabel(rows.length)))),
        ...rows.map((w) => wishRow(w, () => edit(w), wishes)),
        rows.length ? "" : h("p", { class: "hint" }, "Hier tragt ihr Karten ein, die euch noch fehlen."),
        h("button", { class: "secondary", onclick: () => edit(null) }, "＋ Wunschkarte eintragen"));
      // Kontakt mit Fremden ist Sache der Erwachsenen, deshalb nur für Admins
      if (isAdmin() && (active.length || rows.length)) adSlot.replaceChildren(h("button", { class: "secondary adbtn",
        onclick: () => adSlot.replaceChildren(adBox(active, rows)) }, "📣 Anzeige für Kleinanzeigen"));
      return true;
    }
    if (!(await wishes()) || !isAdmin()) return;
    try {
      if (store.tradeLinks) linkSlot.append(linkBox(await store.getTradeShare()));
      syncPhotos().catch((err) => console.error("Tauschfotos", err));
    } catch (err) { console.error(err); linkSlot.append(setupHint(err)); }
  }

  // ---------------------------------------------------------------- Tauschhilfe
  async function viewHelper(root) {
    let wishes = [];
    try { wishes = await store.listWishes(); } catch (err) { console.error(err); }
    // Karten, die es nicht mehr gibt, aus dem angefangenen Tausch entfernen; Werte auffrischen
    deal.give = deal.give.map((x) => state.cards.find((c) => c.id === x.id)).filter((c) => c && owned(c));

    const result = h("div", { "aria-live": "polite" });
    const giveList = h("div"), giveFound = h("div"), getList = h("div"), wishList = h("div");
    const search = h("input", { type: "search", class: "search", placeholder: "Karte suchen: Name oder Nummer", autocomplete: "off", oninput: () => renderGive() });

    const renderResult = () => {
      const f = fairness(deal.give.map((c) => ({ name: c.name, value: c.value_eur })), deal.get);
      const texts = {
        leer: ["", "Wählt auf beiden Seiten mindestens eine Karte."],
        unbekannt: ["Noch nicht sicher", `Der Wert fehlt bei: ${f.missing?.map((x) => x.name || "Karte").join(", ")}.`],
        fair: ["👍 Fairer Tausch", "Beide Seiten sind ungefähr gleich viel wert."],
        fast: ["🤏 Fast fair", ""],
        unfair: [f.diff < 0 ? "✋ Ihr gebt zu viel" : "⚖️ Ihr bekommt deutlich mehr", f.diff > 0 ? "Fair wäre, noch etwas dazuzulegen." : "Fragt nach einer weiteren Karte."],
      }[f.level];
      const gap = f.level === "fast" || f.level === "unfair"
        ? `Ihr ${f.diff < 0 ? "gebt" : "bekommt"} ${euro(Math.abs(f.diff))} mehr. ` : "";
      result.className = `verdict v-${f.level}`;
      result.replaceChildren(texts[0] ? h("b", {}, texts[0]) : "", h("span", {}, gap + texts[1]),
        f.give != null ? h("small", {}, `Ihr gebt ${euro(f.give)} · Ihr bekommt ${euro(f.get)}`) : "");
    };

    const renderGive = () => {
      giveList.replaceChildren(...deal.give.map((c) => h("div", { class: "row trade-row" }, thumb(c),
        h("div", { class: "row-main" }, h("div", { class: "row-title" }, c.name || `Nr. ${c.card_number}`), h("div", { class: "row-sub" }, describe(c))),
        h("div", { class: "row-right" }, h("div", { class: "value" }, euro(c.value_eur)),
          h("button", { class: "small", onclick: () => { deal.give = deal.give.filter((x) => x !== c); renderGive(); renderResult(); } }, "Weg")))));
      const chosen = new Set(deal.give.map((c) => c.id));
      const spare = offers().filter((o) => !o.hidden).flatMap((o) => o.copies);
      const words = norm(search.value).split(" ").filter(Boolean);
      const hit = (c) => { const hay = norm([c.name, c.card_number, c.set_name, c.variant].join(" ")); return words.every((w) => hay.includes(w)); };
      // Ohne Suche nur die Doppelten, mit Suche das ganze Archiv (Doppelte zuerst)
      const pool = words.length ? [...spare, ...sortCards(state.cards.filter((c) => owned(c) && !spare.includes(c)))].filter(hit) : spare;
      const free = pool.filter((c) => !chosen.has(c.id));
      const seen = new Set();
      const unique = free.filter((c) => { const k = dupKey(c) || c.id; if (seen.has(k)) return false; seen.add(k); return true; });
      giveFound.replaceChildren(...unique.slice(0, 8).map((c) => h("button", { class: "pick", onclick: () => {
        deal.give.push(c); search.value = ""; renderGive(); renderResult();
      } }, h("span", {}, `＋ ${icon(c)} ${c.name || `Nr. ${c.card_number}`}`, c.card_number && c.name ? ` (${c.card_number})` : "",
        spare.includes(c) ? "" : " · euer schönstes oder einziges Exemplar"), h("span", {}, euro(c.value_eur)))),
        unique.length > 8 ? h("p", { class: "hint" }, "Weitere Karten findet ihr über die Suche.") : "",
        !unique.length && words.length ? h("p", { class: "hint" }, "Nichts gefunden.") : "");
    };

    const priceLinks = (x) => {
      const q = encodeURIComponent([x.name, x.card_number].filter(Boolean).join(" "));
      const game = { pokemon: "Pokemon", onepiece: "OnePiece" }[x.theme];
      const link = (href, label) => h("a", { class: "linkbtn", href, target: "_blank", rel: "noopener noreferrer" }, label);
      return h("div", { class: "linkrow" }, "Wert nachsehen:",
        game ? link(`https://www.cardmarket.com/de/${game}/Products/Search?searchString=${q}`, "Cardmarket") : null,
        link(`https://www.ebay.de/sch/i.html?_nkw=${q}&LH_Complete=1&LH_Sold=1`, "eBay (verkauft)"));
    };

    const renderGet = () => {
      getList.replaceChildren(...deal.get.map((x) => h("div", { class: "tradebox get" },
        h("div", { class: "getrow" }, h("b", {}, x.name),
          h("input", { inputmode: "decimal", placeholder: "Wert €", "aria-label": `Wert von ${x.name} in Euro`,
            value: x.value == null ? "" : String(x.value).replace(".", ","),
            oninput: (e) => { const v = num(e.target.value.trim()); x.value = v == null || Number.isNaN(v) || v < 0 ? null : v; renderResult(); } }),
          h("button", { class: "small", onclick: () => { deal.get = deal.get.filter((y) => y !== x); renderGet(); renderResult(); } }, "Weg")),
        priceLinks(x))));
      const used = new Set(deal.get.map((x) => x.wish));
      const open = wishes.filter((w) => !used.has(w.id));
      wishList.replaceChildren(...open.map((w) => h("button", { class: "pick", onclick: () => {
        deal.get.push({ wish: w.id, name: w.name, card_number: w.card_number, theme: w.theme, value: w.value_eur });
        renderGet(); renderResult();
      } }, h("span", {}, `＋ ${icon(w)} ${w.name}`), h("span", {}, w.value_eur != null ? euro(w.value_eur) : ""))));
    };

    const other = h("form", { class: "getrow", onsubmit: (e) => {
      e.preventDefault();
      const name = new FormData(other).get("name").trim();
      if (!name) return;
      deal.get.push({ name, value: null });
      other.reset(); renderGet(); renderResult();
    } }, h("input", { name: "name", placeholder: "Andere Karte: Name", "aria-label": "Name der anderen Karte", autocomplete: "off" }),
      h("button", { type: "submit", class: "small" }, "＋ Dazu"));

    root.append(result,
      h("div", { class: "group" }, h("h2", {}, "Ihr gebt")), giveList, search, giveFound,
      h("div", { class: "group" }, h("h2", {}, "Ihr bekommt")), getList, wishList, other,
      h("p", { class: "hint" }, "Die Werte sind Schätzungen für gut erhaltene Karten. Knicke und Kratzer machen eine Karte weniger wert. Nach dem Tausch: neue Karte unter „Neu“ anlegen und die weggegebene im Archiv löschen."),
      h("button", { class: "secondary", onclick: () => { deal.give = []; deal.get = []; renderGive(); renderGet(); renderResult(); } }, "Neu anfangen"));
    renderGive(); renderGet(); renderResult();
  }

  // Umschalter über den Ansichten im Tab „Doppelt“
  const PARTS = [["doppelte", "Doppelte"], ["liste", "Tauschliste"], ["hilfe", "Tauschhilfe"]];
  const switcher = (part) => h("div", { class: "seg trade-seg" }, PARTS.map(([id, label]) =>
    h("button", { class: part === id ? "on" : "", onclick: () => go("doppelt", id) }, label)));

  return { switcher, viewList, viewHelper, syncPhotos };
}
