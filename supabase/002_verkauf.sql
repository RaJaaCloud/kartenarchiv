-- Kartenarchiv Teil 2, Schritt 1: Verkaufsfelder
-- Einmalig im Supabase-Dashboard unter "SQL Editor" ausführen (nach schema.sql).
-- Kann gefahrlos mehrfach ausgeführt werden.

alter table public.cards
  add column if not exists sale_format text not null default 'festpreis',
  add column if not exists sale_platform text not null default 'ebay',
  add column if not exists sale_note text,
  add column if not exists ebay_offer_id text,
  add column if not exists ebay_listing_id text,
  add column if not exists sale_error text,
  add column if not exists listed_at timestamptz,
  add column if not exists sold_at timestamptz,
  add column if not exists sold_price_eur numeric(10, 2);

-- Bisher ungenutzte Altwerte aufräumen, dann Werte festlegen.
update public.cards set sale_status = null
  where sale_status is not null
    and sale_status not in ('vorgemerkt', 'wird_eingestellt', 'online', 'verkauft', 'beendet', 'fehler');
update public.cards set sale_status = 'vorgemerkt' where for_sale and sale_status is null;

alter table public.cards drop constraint if exists cards_sale_status_check;
alter table public.cards add constraint cards_sale_status_check
  check (sale_status in ('vorgemerkt', 'wird_eingestellt', 'online', 'verkauft', 'beendet', 'fehler'));
alter table public.cards drop constraint if exists cards_sale_format_check;
alter table public.cards add constraint cards_sale_format_check
  check (sale_format in ('festpreis', 'auktion'));
alter table public.cards drop constraint if exists cards_sale_platform_check;
alter table public.cards add constraint cards_sale_platform_check
  check (sale_platform in ('ebay', 'cardmarket'));

create index if not exists cards_sale_idx on public.cards (sale_status) where sale_status is not null;

-- Nur Admins (und der Server mit Service-Key) dürfen Verkaufsfelder ändern.
create or replace function public.guard_sale_fields() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.for_sale or new.sale_price_eur is not null or new.sale_status is not null then
      raise exception 'Verkauf darf nur ein Admin einstellen';
    end if;
    return new;
  end if;
  if (new.for_sale, new.sale_price_eur, new.sale_status, new.sale_format, new.sale_platform, new.sale_note,
      new.ebay_offer_id, new.ebay_listing_id, new.sale_error, new.listed_at, new.sold_at, new.sold_price_eur)
     is distinct from
     (old.for_sale, old.sale_price_eur, old.sale_status, old.sale_format, old.sale_platform, old.sale_note,
      old.ebay_offer_id, old.ebay_listing_id, old.sale_error, old.listed_at, old.sold_at, old.sold_price_eur) then
    raise exception 'Verkauf darf nur ein Admin ändern';
  end if;
  return new;
end;
$$;

drop trigger if exists cards_guard_sale on public.cards;
create trigger cards_guard_sale before insert or update on public.cards
  for each row execute function public.guard_sale_fields();
