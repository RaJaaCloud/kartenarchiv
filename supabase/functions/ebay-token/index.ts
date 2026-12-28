// Supabase Edge Function "ebay-token"
// Tauscht den Code von der eBay-Zustimmungsseite gegen Tokens.
// Nötig, weil eBay diesen Schritt nicht direkt aus dem Browser erlaubt.
// Die Funktion hat selbst keine Rechte: Sie ruft die Datenbank mit der
// Anmeldung des Admins auf, die Funktionen dort prüfen is_admin().
//
// Im Supabase-Dashboard: Edge Functions -> Deploy a new function -> Via Editor,
// Name "ebay-token", diesen Text einfügen, Deploy.

const SB_URL = "https://gowdyoksfbolpjqagegx.supabase.co";
const SB_KEY = "sb_publishable_nqGLvvwVlBuIzSs4V5o85g_xYPNgTNI"; // öffentlicher Schlüssel, wie in config.js
const EBAY_TOKEN_URL = "https://api.ebay.com/identity/v1/oauth2/token";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "POST erwartet" }, 405);
  const auth = req.headers.get("Authorization") || "";
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: { apikey: SB_KEY, Authorization: auth, "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    const t = await r.text();
    if (!r.ok) {
      let msg = t;
      try { msg = JSON.parse(t).message || t; } catch { /* Text lassen */ }
      throw new Error(msg);
    }
    return t ? JSON.parse(t) : null;
  };
  try {
    const { code, state } = await req.json();
    if (!code || !state) return json({ ok: false, error: "code und state fehlen" }, 400);
    const info = await rpc("ebay_exchange_info", { p_state: state });
    const res = await fetch(EBAY_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: "Basic " + btoa(`${info.client_id}:${info.client_secret}`),
      },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: info.ru_name }),
    });
    const tok = await res.json();
    if (!res.ok || !tok.refresh_token) {
      const msg = `eBay: ${tok.error_description || tok.error || res.status}`;
      await rpc("ebay_store_error", { p_msg: msg }).catch(() => {});
      return json({ ok: false, error: msg }, 400);
    }
    await rpc("ebay_store_tokens", {
      p_state: state,
      p_refresh: tok.refresh_token,
      p_refresh_expires_in: tok.refresh_token_expires_in ?? null,
      p_access: tok.access_token,
      p_access_expires_in: tok.expires_in ?? null,
    });
    return json({ ok: true });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message || e) }, 500);
  }
});
