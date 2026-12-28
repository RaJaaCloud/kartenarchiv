// Datenzugriff: Supabase (echt) oder lokaler Demo-Speicher.
import { SUPABASE_URL, SUPABASE_ANON_KEY, LOGIN_DOMAIN } from "./config.js?v=202612281240";

export const DEMO = !SUPABASE_URL || !SUPABASE_ANON_KEY;
const BUCKET = "karten";
const TRADE_BUCKET = "tausch"; // öffentliche, verkleinerte Fotokopien für die Tauschliste
const PHOTO_FIELDS = ["front", "back", "pack", "receipt"];

function loginEmail(name) {
  if (name.includes("@")) return name.trim().toLowerCase(); // echte E-Mail-Adresse
  const slug = name.trim().toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${slug}@${LOGIN_DOMAIN}`;
}
// Die PIN ist das Passwort (Supabase verlangt mind. 6 Zeichen, also 6-stellige PIN).
const pinPassword = (pin) => pin.trim();

// Fotos vor dem Hochladen verkleinern (spart Speicher und Datenvolumen).
export async function compressImage(file, maxSide = 2000, quality = 0.88) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  return await new Promise((res) => canvas.toBlob(res, "image/jpeg", quality));
}

// ------------------------------------------------------------------
// Supabase
// ------------------------------------------------------------------
class SupabaseStore {
  async init() {
    const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
    this.sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true },
    });
    this.urlCache = new Map();
    const { data } = await this.sb.auth.getSession();
    return data.session ? await this.loadProfile(data.session.user) : null;
  }

  async loadProfile(user) {
    const { data } = await this.sb.from("profiles").select("display_name, role").eq("id", user.id).maybeSingle();
    this.user = { id: user.id, name: data?.display_name || user.email.split("@")[0], role: data?.role || "kind" };
    return this.user;
  }

  async login(name, pin) {
    const { data, error } = await this.sb.auth.signInWithPassword({ email: loginEmail(name), password: pinPassword(pin) });
    if (error) throw new Error("Name oder PIN stimmt nicht.");
    return await this.loadProfile(data.user);
  }

  async logout() { await this.sb.auth.signOut(); this.user = null; }

  async listCards() {
    const all = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await this.sb.from("cards").select("*").range(from, from + 999);
      if (error) throw error;
      all.push(...data);
      if (data.length < 1000) break;
    }
    return all;
  }

  async getCard(id) {
    const { data, error } = await this.sb.from("cards").select("*").eq("id", id).single();
    if (error) throw error;
    return data;
  }

  async uploadPhotos(cardId, files) {
    const paths = {};
    for (const key of PHOTO_FIELDS) {
      const file = files?.[key];
      if (!file) continue;
      const blob = await compressImage(file);
      const path = `${cardId}/${key}-${Date.now()}.jpg`;
      const { error } = await this.sb.storage.from(BUCKET).upload(path, blob, { contentType: "image/jpeg" });
      if (error) throw error;
      paths[`${key}_path`] = path;
    }
    return paths;
  }

  async createCard(fields, files) {
    const id = crypto.randomUUID();
    const paths = await this.uploadPhotos(id, files);
    const { data, error } = await this.sb.from("cards").insert({ id, ...fields, ...paths }).select().single();
    if (error) throw error;
    return data;
  }

  async updateCard(id, fields, files) {
    const paths = await this.uploadPhotos(id, files);
    const { data, error } = await this.sb.from("cards").update({ ...fields, ...paths }).eq("id", id).select().single();
    if (error) throw error;
    return data;
  }

  // eBay-Verbindung (004_ebay.sql + Edge-Funktion ebay-token). Geheimnisse kommen nie zurück.
  async ebayStatus() {
    const { data, error } = await this.sb.rpc("ebay_status");
    if (error) return { missing: true, error: error.message };
    return data || {};
  }
  async ebaySaveKeys(clientId, secret, ruName) {
    const { error } = await this.sb.rpc("ebay_save_keys", { p_client_id: clientId, p_client_secret: secret, p_ru_name: ruName });
    if (error) throw error;
  }
  async ebayStart() {
    const { data, error } = await this.sb.rpc("ebay_start");
    if (error) throw error;
    return data;
  }
  async ebayExchange(code, state) {
    const { data, error } = await this.sb.functions.invoke("ebay-token", { body: { code, state } });
    if (error) {
      let msg = error.message;
      try { msg = (await error.context.json()).error || msg; } catch { /* Standardtext */ }
      throw new Error(msg);
    }
    if (!data?.ok) throw new Error(data?.error || "Unbekannter Fehler");
  }

  // Zahlen zu laufenden eBay-Angeboten. [] = Tabelle fehlt noch (005_ebay_zahlen.sql).
  async listEbayStats() {
    const { data, error } = await this.sb.from("ebay_stats").select("*");
    if (error) { console.warn(error); return []; }
    return data;
  }

  // Angebote (Aussuch-Angebot, Paket). null = Tabelle fehlt noch (003_angebote.sql).
  async listListings() {
    const { data, error } = await this.sb.from("listings").select("*").order("created_at");
    if (error) { console.warn(error); return null; }
    return data;
  }
  async saveListing(fields, id) {
    const q = id ? this.sb.from("listings").update(fields).eq("id", id) : this.sb.from("listings").insert(fields);
    const { data, error } = await q.select().single();
    if (error) throw error;
    return data;
  }
  async deleteListing(id) {
    const { error } = await this.sb.from("listings").delete().eq("id", id);
    if (error) throw error;
  }
  async updateCards(ids, fields) {
    if (!ids.length) return;
    const { error } = await this.sb.from("cards").update(fields).in("id", ids);
    if (error) throw error;
  }

  async deleteCard(card) {
    const { error } = await this.sb.from("cards").delete().eq("id", card.id);
    if (error) throw error;
    const paths = PHOTO_FIELDS.map((k) => card[`${k}_path`]).filter(Boolean);
    if (paths.length) await this.sb.storage.from(BUCKET).remove(paths);
  }

  async photoUrl(path, thumb = false) {
    if (!path) return null;
    const key = path + (thumb ? "#t" : "");
    const hit = this.urlCache.get(key);
    if (hit && hit.exp > Date.now()) return hit.url;
    const opts = thumb ? { transform: { width: 160, height: 224, resize: "cover", quality: 60 } } : undefined;
    let { data, error } = await this.sb.storage.from(BUCKET).createSignedUrl(path, 3600, opts);
    if (error && thumb) ({ data, error } = await this.sb.storage.from(BUCKET).createSignedUrl(path, 3600));
    if (error) return null;
    this.urlCache.set(key, { url: data.signedUrl, exp: Date.now() + 50 * 60 * 1000 });
    return data.signedUrl;
  }

  // ---- Tauschliste ----
  tradeLinks = true;
  async listWishes() {
    const { data, error } = await this.sb.from("wishes").select("*").order("created_at");
    if (error) throw error;
    return data;
  }

  async saveWish(id, fields) {
    const t = this.sb.from("wishes");
    const { error } = await (id ? t.update(fields).eq("id", id) : t.insert(fields));
    if (error) throw error;
  }

  async deleteWish(id) {
    const { error } = await this.sb.from("wishes").delete().eq("id", id);
    if (error) throw error;
  }

  async getTradeShare() {
    const { data, error } = await this.sb.from("trade_share").select("token, active").maybeSingle();
    if (error) throw error;
    return data;
  }

  // renew: neuer Schlüssel, der alte Link und die alten Fotoadressen werden ungültig
  async setTradeShare({ active, renew = false }) {
    const row = { id: 1, active };
    if (renew) row.token = crypto.randomUUID();
    const { data, error } = await this.sb.from("trade_share").upsert(row).select("token, active").single();
    if (error) throw error;
    if (renew) await this.syncTradePhotos([]);
    return data;
  }

  // Nacheinander, damit sich zwei Abgleiche nicht in die Quere kommen
  syncTradePhotos(cards) {
    const run = () => this._syncTradePhotos(cards);
    this.tradeSync = (this.tradeSync || Promise.resolve()).then(run, run);
    return this.tradeSync;
  }

  async _syncTradePhotos(cards) {
    const share = await this.getTradeShare();
    // Nur zugeschnittene Fotos: auf dem Original könnte etwas von zu Hause zu sehen sein
    const wanted = new Map((share?.active ? cards : [])
      .filter((c) => c.front_path?.includes("/front-zugeschnitten-")).map((c) => [c.id, c.front_path]));
    const { data: rows, error } = await this.sb.from("trade_photos").select("*");
    if (error) throw error;
    const files = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error: e } = await this.sb.storage.from(TRADE_BUCKET).list("", { limit: 1000, offset });
      if (e) throw e;
      files.push(...data.map((f) => f.name));
      if (data.length < 1000) break;
    }
    const keep = rows.filter((r) => wanted.get(r.card_id) === r.source_path && files.includes(r.public_path));
    const keepPaths = new Set(keep.map((r) => r.public_path));
    const oldFiles = files.filter((f) => !keepPaths.has(f));
    for (let i = 0; i < oldFiles.length; i += 100) {
      const { error: e } = await this.sb.storage.from(TRADE_BUCKET).remove(oldFiles.slice(i, i + 100));
      if (e) throw e;
    }
    for (const r of rows.filter((x) => !keep.includes(x))) {
      const { error: e } = await this.sb.from("trade_photos").delete().eq("card_id", r.card_id);
      if (e) throw e;
    }
    const have = new Set(keep.map((r) => r.card_id));
    for (const [cardId, source] of wanted) {
      if (have.has(cardId)) continue;
      const { data: blob, error: e1 } = await this.sb.storage.from(BUCKET).download(source);
      if (e1) throw e1;
      const path = `${crypto.randomUUID()}.jpg`;
      const { error: e2 } = await this.sb.storage.from(TRADE_BUCKET)
        .upload(path, await compressImage(blob, 800, 0.8), { contentType: "image/jpeg", cacheControl: "3600" });
      if (e2) throw e2;
      const { error: e3 } = await this.sb.from("trade_photos").insert({ card_id: cardId, source_path: source, public_path: path });
      if (e3) throw e3;
    }
  }
}

// ------------------------------------------------------------------
// Demo: alles im Browser (localStorage + IndexedDB für Fotos)
// ------------------------------------------------------------------
class DemoStore {
  async init() {
    this.db = await new Promise((res, rej) => {
      const r = indexedDB.open("kartenarchiv-demo", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("photos");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    this.urlCache = new Map();
    const u = localStorage.getItem("demo-user");
    return (this.user = u ? JSON.parse(u) : null);
  }
  async login(name, pin) {
    if (!name.trim() || !pin.trim()) throw new Error("Bitte Name und PIN eingeben.");
    this.user = { id: "demo", name: name.trim(), role: "admin" };
    localStorage.setItem("demo-user", JSON.stringify(this.user));
    return this.user;
  }
  async logout() { localStorage.removeItem("demo-user"); this.user = null; }
  _all() { return JSON.parse(localStorage.getItem("demo-cards") || "[]"); }
  _save(cards) { localStorage.setItem("demo-cards", JSON.stringify(cards)); }
  async listCards() { return this._all(); }
  async getCard(id) { return this._all().find((c) => c.id === id); }
  async _put(path, blob) {
    await new Promise((res, rej) => {
      const tx = this.db.transaction("photos", "readwrite");
      tx.objectStore("photos").put(blob, path);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
  }
  async uploadPhotos(id, files) {
    const paths = {};
    for (const key of PHOTO_FIELDS) {
      if (!files?.[key]) continue;
      const path = `${id}/${key}-${Date.now()}.jpg`;
      await this._put(path, await compressImage(files[key]));
      paths[`${key}_path`] = path;
    }
    return paths;
  }
  async createCard(fields, files) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const card = { id, created_at: now, updated_at: now, status: "neu", origin: "keine_angabe",
      language: "de", for_sale: false, sale_format: "festpreis", sale_platform: "ebay", listing_id: null, best_offer: false, ...fields, ...(await this.uploadPhotos(id, files)) };
    this._save([...this._all(), card]);
    return card;
  }
  async updateCard(id, fields, files) {
    const paths = await this.uploadPhotos(id, files);
    const cards = this._all();
    const i = cards.findIndex((c) => c.id === id);
    cards[i] = { ...cards[i], ...fields, ...paths, updated_at: new Date().toISOString() };
    this._save(cards);
    return cards[i];
  }
  async deleteCard(card) { this._save(this._all().filter((c) => c.id !== card.id)); }
  _listings() { return JSON.parse(localStorage.getItem("demo-listings") || "[]"); }
  async listListings() { return this._listings(); }
  async ebayStatus() { return JSON.parse(localStorage.getItem("demo-ebay") || "{}"); }
  async ebaySaveKeys(clientId, secret, ruName) {
    const o = await this.ebayStatus();
    localStorage.setItem("demo-ebay", JSON.stringify({ ...o, client_id: clientId || o.client_id, has_secret: !!secret || o.has_secret, ru_name: ruName || o.ru_name }));
  }
  async ebayStart() { throw new Error("Im Demo-Modus gibt es keine eBay-Verbindung."); }
  async ebayExchange() { throw new Error("Im Demo-Modus gibt es keine eBay-Verbindung."); }
  async listEbayStats() { return JSON.parse(localStorage.getItem("demo-ebay-stats") || "[]"); }
  async saveListing(fields, id) {
    const all = this._listings();
    const now = new Date().toISOString();
    let l;
    if (id) { const i = all.findIndex((x) => x.id === id); l = all[i] = { ...all[i], ...fields, updated_at: now }; }
    else { l = { id: crypto.randomUUID(), created_at: now, updated_at: now, status: "vorgemerkt", sale_format: "festpreis", best_offer: false, ...fields }; all.push(l); }
    localStorage.setItem("demo-listings", JSON.stringify(all));
    return l;
  }
  async deleteListing(id) {
    localStorage.setItem("demo-listings", JSON.stringify(this._listings().filter((x) => x.id !== id)));
    this._save(this._all().map((c) => (c.listing_id === id ? { ...c, listing_id: null } : c)));
  }
  async updateCards(ids, fields) {
    const set = new Set(ids);
    this._save(this._all().map((c) => (set.has(c.id) ? { ...c, ...fields } : c)));
  }
  async photoUrl(path) {
    if (!path) return null;
    if (this.urlCache.has(path)) return this.urlCache.get(path);
    const blob = await new Promise((res) => {
      const r = this.db.transaction("photos").objectStore("photos").get(path);
      r.onsuccess = () => res(r.result); r.onerror = () => res(null);
    });
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    this.urlCache.set(path, url);
    return url;
  }
  // Tauschliste: im Demo-Modus nur Wünsche, kein Link zum Teilen
  tradeLinks = false;
  async listWishes() { return JSON.parse(localStorage.getItem("demo-wishes") || "[]"); }
  async saveWish(id, fields) {
    const all = await this.listWishes();
    const next = id ? all.map((w) => (w.id === id ? { ...w, ...fields } : w)) : [...all, { id: crypto.randomUUID(), ...fields }];
    localStorage.setItem("demo-wishes", JSON.stringify(next));
  }
  async deleteWish(id) {
    localStorage.setItem("demo-wishes", JSON.stringify((await this.listWishes()).filter((w) => w.id !== id)));
  }
  async syncTradePhotos() {}
}

export const store = DEMO ? new DemoStore() : new SupabaseStore();
