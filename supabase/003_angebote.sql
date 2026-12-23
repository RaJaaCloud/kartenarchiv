-- Kartenarchiv Teil 2: Angebotsarten
-- Einzelkarte (Sofortkauf oder Auktion) läuft weiter über die Felder der Karte.
-- Aussuch-Angebote (eBay-Varianten) und Themen-/Vereinspakete fassen mehrere
-- Karten zu einem Angebot zusammen. Eine Karte steckt höchstens in einem Angebot.
-- Einmalig im Supabase SQL Editor ausführen (nach 002_verkauf.sql). Mehrfach ausführbar.

create table if not exists public.listings (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  kind text not null check (kind in ('aussuch', 'paket')),
  title text not null,
  theme text check (theme in ('pokemon', 'onepiece', 'matchattax')),
  group_label text,                 -- z. B. Verein oder Set
  sale_format text not null default 'festpreis' check (sale_format in ('festpreis', 'auktion')),
  price_eur numeric(10, 2),         -- nur Paket: Gesamtpreis (Aussuch: Preis je Karte an der Karte)
  best_offer boolean not null default false,  -- Preisvorschlag (nicht bei Aussuch-Angeboten)
  best_offer_min_eur numeric(10, 2),          -- Vorschläge darunter automatisch ablehnen
  status text not null default 'vorgemerkt'
    check (status in ('vorgemerkt', 'wird_eingestellt', 'online', 'beendet', 'fehler')),
  ebay_listing_id text,
  ebay_group_key text,
  error text,
  listed_at timestamptz,
  note text,
  check (kind <> 'aussuch' or (sale_format = 'festpreis' and not best_offer))
);

drop trigger if exists listings_touch on public.listings;
create trigger listings_touch before update on public.listings
  for each row execute function public.touch_updated_at();

alter table public.listings enable row level security;
drop policy if exists "angebote lesen" on public.listings;
create policy "angebote lesen" on public.listings for select to authenticated using (true);
drop policy if exists "angebote anlegen" on public.listings;
create policy "angebote anlegen" on public.listings for insert to authenticated with check (public.is_admin());
drop policy if exists "angebote ändern" on public.listings;
create policy "angebote ändern" on public.listings for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "angebote löschen" on public.listings;
create policy "angebote löschen" on public.listings for delete to authenticated using (public.is_admin());
grant select, insert, update, delete on public.listings to authenticated;
grant all on public.listings to service_role;

-- Einzelkarte: Preisvorschlag und Mindestgrenze direkt an der Karte
alter table public.cards
  add column if not exists listing_id uuid references public.listings(id) on delete set null,
  add column if not exists best_offer boolean not null default false,
  add column if not exists best_offer_min_eur numeric(10, 2);
-- Karte in einem Angebot ist immer aktiv im Verkauf. So blenden Tauschliste und
-- andere Ansichten, die nach sale_status filtern, Angebotskarten automatisch aus.
alter table public.cards drop constraint if exists cards_listing_active_check;
alter table public.cards add constraint cards_listing_active_check
  check (listing_id is null or (coalesce(sale_status, '') in ('vorgemerkt', 'wird_eingestellt', 'online', 'verkauft', 'fehler')
         and (for_sale or sale_status = 'verkauft')));
create index if not exists cards_listing_idx on public.cards (listing_id) where listing_id is not null;

-- Verkaufsfelder (jetzt inkl. Angebot und Preisvorschlag) nur für Admins
create or replace function public.guard_sale_fields() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.for_sale or new.sale_price_eur is not null or new.sale_status is not null or new.listing_id is not null then
      raise exception 'Verkauf darf nur ein Admin einstellen';
    end if;
    return new;
  end if;
  if (new.for_sale, new.sale_price_eur, new.sale_status, new.sale_format, new.sale_platform, new.sale_note,
      new.ebay_offer_id, new.ebay_listing_id, new.sale_error, new.listed_at, new.sold_at, new.sold_price_eur,
      new.listing_id, new.best_offer, new.best_offer_min_eur)
     is distinct from
     (old.for_sale, old.sale_price_eur, old.sale_status, old.sale_format, old.sale_platform, old.sale_note,
      old.ebay_offer_id, old.ebay_listing_id, old.sale_error, old.listed_at, old.sold_at, old.sold_price_eur,
      old.listing_id, old.best_offer, old.best_offer_min_eur) then
    raise exception 'Verkauf darf nur ein Admin ändern';
  end if;
  return new;
end;
$$;
