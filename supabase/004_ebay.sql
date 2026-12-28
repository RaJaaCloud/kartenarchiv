-- Kartenarchiv Teil 2, Schritt 2: eBay-Verbindung
-- Einmalig im Supabase SQL Editor ausführen. Mehrfach ausführbar.
--
-- Die Zugangsdaten liegen in einer Tabelle, die nur der Server (service_role)
-- lesen darf. Die App schreibt sie über Funktionen, die nur Admins aufrufen dürfen.
-- Das Client Secret und die Tokens gibt keine Funktion an die App zurück; nur
-- ebay_exchange_info liefert sie an die Edge-Funktion "ebay-token", und das nur
-- mit einem gültigen, frischen Anmelde-Code (state) eines Admins.

create table if not exists public.ebay_connection (
  id integer primary key default 1 check (id = 1),
  client_id text,
  client_secret text,
  ru_name text,
  refresh_token text,
  refresh_expires_at timestamptz,
  access_token text,
  access_expires_at timestamptz,
  oauth_state text,
  state_created_at timestamptz,
  connected_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);
alter table public.ebay_connection enable row level security;
revoke all on public.ebay_connection from anon, authenticated;
grant all on public.ebay_connection to service_role;

-- Schlüssel speichern (leeres Secret = altes behalten)
create or replace function public.ebay_save_keys(p_client_id text, p_client_secret text, p_ru_name text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Nur für Admins'; end if;
  insert into public.ebay_connection (id, client_id, client_secret, ru_name, updated_at)
  values (1, nullif(trim(p_client_id), ''), nullif(trim(p_client_secret), ''), nullif(trim(p_ru_name), ''), now())
  on conflict (id) do update set
    client_id = coalesce(nullif(trim(p_client_id), ''), ebay_connection.client_id),
    client_secret = coalesce(nullif(trim(p_client_secret), ''), ebay_connection.client_secret),
    ru_name = coalesce(nullif(trim(p_ru_name), ''), ebay_connection.ru_name),
    updated_at = now();
end;
$$;

-- Stand für die App, ohne Geheimnisse
create or replace function public.ebay_status() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r public.ebay_connection;
begin
  if not public.is_admin() then raise exception 'Nur für Admins'; end if;
  select * into r from public.ebay_connection where id = 1;
  return jsonb_build_object(
    'client_id', r.client_id,
    'has_secret', r.client_secret is not null,
    'ru_name', r.ru_name,
    'connected', r.refresh_token is not null and (r.refresh_expires_at is null or r.refresh_expires_at > now()),
    'connected_at', r.connected_at,
    'refresh_expires_at', r.refresh_expires_at,
    'last_error', r.last_error);
end;
$$;

-- Anmeldung bei eBay starten: liefert die Adresse der eBay-Zustimmungsseite
create or replace function public.ebay_start() returns text
language plpgsql security definer set search_path = public as $$
declare r public.ebay_connection; s text; scopes text;
begin
  if not public.is_admin() then raise exception 'Nur für Admins'; end if;
  select * into r from public.ebay_connection where id = 1;
  if r.client_id is null or r.client_secret is null or r.ru_name is null then
    raise exception 'Bitte zuerst Client ID, Client Secret und RuName speichern';
  end if;
  s := replace(gen_random_uuid()::text, '-', '');
  update public.ebay_connection set oauth_state = s, state_created_at = now(), last_error = null where id = 1;
  scopes := 'https://api.ebay.com/oauth/api_scope https://api.ebay.com/oauth/api_scope/sell.inventory '
         || 'https://api.ebay.com/oauth/api_scope/sell.account https://api.ebay.com/oauth/api_scope/sell.fulfillment';
  return 'https://auth.ebay.com/oauth2/authorize?client_id=' || r.client_id
      || '&response_type=code&redirect_uri=' || r.ru_name
      || '&scope=' || replace(replace(replace(scopes, ':', '%3A'), '/', '%2F'), ' ', '%20')
      || '&state=' || s;
end;
$$;

-- Nur für die Edge-Funktion beim Tausch Code -> Token (gültiger state, höchstens 15 Minuten alt)
create or replace function public.ebay_exchange_info(p_state text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r public.ebay_connection;
begin
  if not public.is_admin() then raise exception 'Nur für Admins'; end if;
  select * into r from public.ebay_connection where id = 1;
  if r.oauth_state is null or r.oauth_state <> p_state or r.state_created_at < now() - interval '15 minutes' then
    raise exception 'Anmeldung abgelaufen, bitte erneut auf „Mit eBay verbinden“ tippen';
  end if;
  return jsonb_build_object('client_id', r.client_id, 'client_secret', r.client_secret, 'ru_name', r.ru_name);
end;
$$;

create or replace function public.ebay_store_tokens(p_state text, p_refresh text, p_refresh_expires_in integer,
  p_access text, p_access_expires_in integer) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Nur für Admins'; end if;
  update public.ebay_connection set
    refresh_token = p_refresh,
    refresh_expires_at = now() + make_interval(secs => coalesce(p_refresh_expires_in, 0)),
    access_token = p_access,
    access_expires_at = now() + make_interval(secs => coalesce(p_access_expires_in, 0)),
    oauth_state = null, state_created_at = null, connected_at = now(), last_error = null, updated_at = now()
  where id = 1 and oauth_state = p_state;
  if not found then raise exception 'Anmeldung abgelaufen'; end if;
end;
$$;

create or replace function public.ebay_store_error(p_msg text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Nur für Admins'; end if;
  update public.ebay_connection set last_error = left(p_msg, 500), updated_at = now() where id = 1;
end;
$$;

revoke all on function public.ebay_save_keys(text, text, text), public.ebay_status(), public.ebay_start(),
  public.ebay_exchange_info(text), public.ebay_store_tokens(text, text, integer, text, integer),
  public.ebay_store_error(text) from public, anon;
grant execute on function public.ebay_save_keys(text, text, text), public.ebay_status(), public.ebay_start(),
  public.ebay_exchange_info(text), public.ebay_store_tokens(text, text, integer, text, integer),
  public.ebay_store_error(text) to authenticated;
