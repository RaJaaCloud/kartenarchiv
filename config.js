// Verbindung zur Datenbank. Beide Werte stehen im Supabase-Dashboard
// unter Project Settings -> API. Der "anon"-Schlüssel ist öffentlich gedacht
// und darf hier stehen; den "service_role"-Schlüssel NIE hier eintragen.
// Sind beide leer, läuft die App im Demo-Modus (Daten nur auf diesem Gerät).
export const SUPABASE_URL = "https://gowdyoksfbolpjqagegx.supabase.co";
export const SUPABASE_ANON_KEY = "sb_publishable_nqGLvvwVlBuIzSs4V5o85g_xYPNgTNI";

// Logins bestehen aus Spitzname + PIN. Daraus wird intern eine
// Schein-E-Mail gebaut; es wird nie eine echte E-Mail verschickt.
export const LOGIN_DOMAIN = "kartenarchiv.app";
