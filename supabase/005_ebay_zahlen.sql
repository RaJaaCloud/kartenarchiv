-- Kartenarchiv: Zahlen zu laufenden eBay-Angeboten (Aufrufe, Beobachter, Gebote, Ende)
-- Im Supabase SQL Editor ausführen (mehrfaches Ausführen schadet nicht). Schreiben darf nur der stündliche Lauf (service_role).

create table if not exists public.ebay_stats (
  ebay_listing_id text primary key,
  views integer,
  watchers integer,
  bids integer,
  current_price_eur numeric(10, 2),
  end_at timestamptz,
  ebay_status text,          -- Active, Completed, Ended …
  updated_at timestamptz not null default now()
);
-- Auch Angebote, die von Hand bei eBay eingestellt wurden (nur zur Anzeige im Menü „Verkauf“)
alter table public.ebay_stats add column if not exists title text;
alter table public.ebay_stats add column if not exists image_url text;
alter table public.ebay_stats add column if not exists start_at timestamptz;
alter table public.ebay_stats add column if not exists listing_type text;   -- FixedPriceItem, Chinese (Auktion)
alter table public.ebay_stats add column if not exists category_id text;
alter table public.ebay_stats enable row level security;
drop policy if exists "ebay_stats lesen" on public.ebay_stats;
create policy "ebay_stats lesen" on public.ebay_stats for select to authenticated using (true);
revoke insert, update, delete on public.ebay_stats from anon, authenticated;
grant select on public.ebay_stats to authenticated;
grant all on public.ebay_stats to service_role;

-- Anmeldung bei eBay: zusätzlich Lesezugriff auf die Aufrufzahlen (sell.analytics.readonly)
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
         || 'https://api.ebay.com/oauth/api_scope/sell.account https://api.ebay.com/oauth/api_scope/sell.fulfillment '
         || 'https://api.ebay.com/oauth/api_scope/sell.analytics.readonly';
  return 'https://auth.ebay.com/oauth2/authorize?client_id=' || r.client_id
      || '&response_type=code&redirect_uri=' || r.ru_name
      || '&scope=' || replace(replace(replace(scopes, ':', '%3A'), '/', '%2F'), ' ', '%20')
      || '&state=' || s;
end;
$$;
