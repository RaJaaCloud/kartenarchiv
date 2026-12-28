-- Kartenarchiv: Tauschliste
-- Einmalig im Supabase-Dashboard unter "SQL Editor" ausführen (nach 002_verkauf.sql).
-- Kann gefahrlos mehrfach ausgeführt werden.

-- Doppelte, die trotzdem nicht getauscht werden sollen
alter table public.cards add column if not exists trade_hidden boolean not null default false;

-- ---------------------------------------------------------------
-- "Wir suchen": von Hand eingetragene Wunschkarten
-- ---------------------------------------------------------------
create table if not exists public.wishes (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  theme text not null check (theme in ('pokemon', 'onepiece', 'matchattax')),
  name text not null check (length(trim(name)) > 0),
  set_name text,
  card_number text,
  variant text,
  language text check (language in ('de', 'en', 'ja', 'fr', 'it', 'es', 'andere')),
  value_eur numeric(10, 2) check (value_eur >= 0),  -- nur für die Tauschhilfe, nie öffentlich
  note text                                         -- nur in der App sichtbar, nie öffentlich
);

-- Der eine Link zum Teilen. Ein neuer Token macht den alten Link ungültig.
create table if not exists public.trade_share (
  id integer primary key default 1 check (id = 1),
  token uuid not null default gen_random_uuid(),
  active boolean not null default false
);

-- Öffentliche Fotokopien: verkleinert, mit Zufallsnamen, ohne Bezug zum Originalpfad
create table if not exists public.trade_photos (
  card_id uuid primary key references public.cards(id) on delete cascade,
  source_path text not null,
  public_path text not null unique
);

alter table public.wishes enable row level security;
alter table public.trade_share enable row level security;
alter table public.trade_photos enable row level security;

drop policy if exists "wünsche verwalten" on public.wishes;
create policy "wünsche verwalten" on public.wishes
  for all to authenticated using (true) with check (true);

drop policy if exists "tauschlink verwalten" on public.trade_share;
create policy "tauschlink verwalten" on public.trade_share
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "tauschfotos verwalten" on public.trade_photos;
create policy "tauschfotos verwalten" on public.trade_photos
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on public.wishes, public.trade_share, public.trade_photos from anon;
grant select, insert, update, delete on public.wishes, public.trade_share, public.trade_photos to authenticated;
grant all on public.wishes, public.trade_share, public.trade_photos to service_role;

-- ---------------------------------------------------------------
-- Bucket für die Fotokopien. Öffentlich abrufbar ist nur, wer den Zufallsnamen
-- kennt; auflisten, hochladen und löschen darf nur ein Admin.
-- ---------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('tausch', 'tausch', true)
on conflict (id) do nothing;

drop policy if exists "tauschfotos lesen" on storage.objects;
create policy "tauschfotos lesen" on storage.objects
  for select to authenticated using (bucket_id = 'tausch' and public.is_admin());

drop policy if exists "tauschfotos hochladen" on storage.objects;
create policy "tauschfotos hochladen" on storage.objects
  for insert to authenticated with check (bucket_id = 'tausch' and public.is_admin());

drop policy if exists "tauschfotos löschen" on storage.objects;
create policy "tauschfotos löschen" on storage.objects
  for delete to authenticated using (bucket_id = 'tausch' and public.is_admin());

-- ---------------------------------------------------------------
-- Die geteilte Liste. Das ist der einzige Zugang ohne Login. Zurück kommen nur
-- die unten aufgezählten Felder, und nur mit gültigem, eingeschaltetem Link.
-- Die Regeln, welche Karten angeboten werden, müssen zu tradeOffers() in
-- tausch.js passen. Aktuelle Fassung der Funktion: 006_tausch_verkauf.sql.
-- ---------------------------------------------------------------
create or replace function public.tauschliste(link text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with freigabe as (
    select 1 from public.trade_share where active and token::text = lower(link)
  ),
  karten as (
    select c.*,
      concat_ws('|', c.theme,
        lower(trim(coalesce(nullif(c.set_code, ''), c.set_name, ''))),
        lower(trim(coalesce(nullif(c.card_number, ''), c.name))),
        lower(trim(coalesce(c.language, ''))),
        lower(trim(coalesce(c.variant, '')))) as gruppe,
      trim(split_part(coalesce(c.condition, ''), '(', 1)) as zustand
    from public.cards c
    where exists (select 1 from freigabe)
      and c.status = 'bewertet' and c.theme is not null
      and coalesce(nullif(c.card_number, ''), nullif(c.name, '')) is not null
      -- verkaufte und zum Verkauf stehende Exemplare zählen nicht mit
      and (c.sale_status is null or c.sale_status = 'beendet')
  ),
  sortiert as (
    select k.*,
      -- das am besten erhaltene Exemplar (rang 1) bleibt in der Sammlung
      row_number() over (partition by gruppe order by
        coalesce(array_position(array['mint', 'near mint', 'excellent', 'good', 'light played', 'played', 'poor'], lower(zustand)), 99),
        created_at, id) as rang,
      bool_or(trade_hidden) over (partition by gruppe) as gesperrt
    from karten k
  ),
  angebot as (
    select
      (array_agg(s.id order by s.rang))[1] as card_id,
      count(*) as anzahl,
      string_agg(distinct nullif(s.zustand, ''), ', ') as zustand
    from sortiert s
    where s.rang > 1 and not s.gesperrt
    group by s.gruppe
  )
  select case when exists (select 1 from freigabe) then jsonb_build_object(
    'bieten', coalesce((
      select jsonb_agg(jsonb_build_object(
        'theme', c.theme, 'name', c.name, 'set_name', c.set_name, 'card_number', c.card_number,
        'number_sort', c.number_sort, 'year', c.year, 'variant', c.variant, 'language', c.language,
        'condition', a.zustand, 'count', a.anzahl, 'photo', p.public_path))
      from angebot a
      join public.cards c on c.id = a.card_id
      left join public.trade_photos p on p.card_id = c.id and p.source_path = c.front_path), '[]'::jsonb),
    'suchen', coalesce((
      select jsonb_agg(jsonb_build_object(
        'theme', w.theme, 'name', w.name, 'set_name', w.set_name, 'card_number', w.card_number,
        'variant', w.variant, 'language', w.language) order by w.created_at)
      from public.wishes w), '[]'::jsonb)
  ) end;
$$;

revoke all on function public.tauschliste(text) from public;
grant execute on function public.tauschliste(text) to anon, authenticated, service_role;

-- Die Schnittstelle kennt die neuen Tabellen sofort
notify pgrst, 'reload schema';
