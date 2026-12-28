// Supabase Edge Function "ebay-deletion"
// Endpunkt für eBays Pflicht-Meldungen "Marketplace Account Deletion".
// Das Kartenarchiv speichert keine Daten anderer eBay-Nutzer (keine Käufer),
// daher gibt es beim Eingang einer Meldung nichts zu löschen; sie wird nur bestätigt.
//
// Einrichtung im Supabase-Dashboard:
//   Edge Functions -> Deploy a new function -> Via Editor, Name "ebay-deletion", Deploy.
//   In den Einstellungen der Funktion "Verify JWT" ausschalten (eBay ruft ohne Anmeldung auf).
//   Edge Functions -> Secrets: EBAY_VERIFICATION_TOKEN = derselbe Text wie im eBay-Portal
//   (32 bis 80 Zeichen, nur Buchstaben, Ziffern, _ und -).

const ENDPOINT = "https://gowdyoksfbolpjqagegx.supabase.co/functions/v1/ebay-deletion";

async function sha256hex(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET") {
    // Prüfung durch eBay beim Speichern des Endpunkts im Portal
    const challenge = url.searchParams.get("challenge_code");
    const token = Deno.env.get("EBAY_VERIFICATION_TOKEN") || "";
    if (!challenge || !token) return new Response("missing challenge_code or token", { status: 400 });
    const challengeResponse = await sha256hex(challenge + token + ENDPOINT);
    return new Response(JSON.stringify({ challengeResponse }), { headers: { "Content-Type": "application/json" } });
  }
  if (req.method === "POST") {
    // Meldung annehmen; wir speichern keine Nutzerdaten, also nichts zu löschen
    await req.text().catch(() => "");
    return new Response(null, { status: 204 });
  }
  return new Response("method not allowed", { status: 405 });
});
