-- Kartenarchiv: Datenbank-Schema für Supabase
-- Einmalig im Supabase-Dashboard unter "SQL Editor" ausführen.

-- ---------------------------------------------------------------
-- Profile: wer darf was (admin = Papa, kind = Sohn)
-- ---------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null,
  role text not null default 'kind' check (role in ('admin', 'kind')),
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

drop policy if exists "profiles lesen" on public.profiles;
create policy "profiles lesen" on public.profiles
  for select to authenticated using (true);

-- ---------------------------------------------------------------
-- Karten: eine Zeile pro physischer Karte
-- ---------------------------------------------------------------
create table if not exists public.cards (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) default auth.uid(),

  -- Bearbeitungsstand: neu -> (frage) -> bewertet
  status text not null default 'neu' check (status in ('neu', 'frage', 'bewertet')),
  -- Fragen von Claude, wenn die Karte nicht sicher erkannt wurde
  question text,

  -- Bestimmung
  theme text check (theme in ('pokemon', 'onepiece', 'matchattax', 'toppschrome')),
  name text,
  set_name text,
  set_code text,
  card_number text,          -- wie aufgedruckt, z. B. "025/165" oder "OP01-120"
  number_sort integer,       -- reine Zahl zum Sortieren
  year integer,
  rarity text,
  variant text,              -- z. B. Holo, Reverse Holo, Full Art, Parallel, Limited Edition
  language text default 'de' check (language in ('de', 'en', 'ja', 'zh', 'fr', 'it', 'es', 'andere')),
  condition text,            -- Mint, Near Mint, Excellent, Good, Played, Poor
  identification_confidence integer check (identification_confidence between 0 and 100),

  -- Fotos (Pfade im Storage-Bucket "karten")
  front_path text,
  back_path text,
  pack_path text,
  receipt_path text,

  -- Herkunft
  origin text not null default 'keine_angabe' check (origin in ('keine_angabe', 'tausch', 'kauf')),
  purchase_price numeric(10, 2),
  purchase_date date,
  todo_erledigt text[] not null default '{}', -- abgehakte To-Do-Punkte
  todo_hinweis text, -- freier To-Do-Hinweis der Auswertung
  purchase_year smallint check (purchase_year between 1990 and 2100), -- wenn nur das Jahr bekannt ist

  -- Bewertung
  value_eur numeric(10, 2),
  value_low_eur numeric(10, 2),
  value_high_eur numeric(10, 2),
  value_sources text,
  valued_at timestamptz,
  authenticity_pct integer check (authenticity_pct between 0 and 100),
  authenticity_note text,

  -- Grading
  grading_recommendation text check (grading_recommendation in ('ja', 'nein', 'vielleicht')),
  grading_expected_grade text,
  grading_value_after_eur numeric(10, 2),
  grading_note text,

  -- Zukunftspotenzial
  outlook_5y text,
  outlook_10y text,
  outlook_20y text,
  outlook_note text,

  notes text,

  -- Vorbereitung Teil 2 (Verkauf)
  for_sale boolean not null default false,
  sale_price_eur numeric(10, 2),
  sale_status text
);

create index if not exists cards_sort_idx on public.cards (theme, year, number_sort);
create index if not exists cards_status_idx on public.cards (status);

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists cards_touch on public.cards;
create trigger cards_touch before update on public.cards
  for each row execute function public.touch_updated_at();

alter table public.cards enable row level security;

drop policy if exists "karten lesen" on public.cards;
create policy "karten lesen" on public.cards
  for select to authenticated using (true);

drop policy if exists "karten anlegen" on public.cards;
create policy "karten anlegen" on public.cards
  for insert to authenticated with check (true);

drop policy if exists "karten ändern" on public.cards;
create policy "karten ändern" on public.cards
  for update to authenticated using (true) with check (true);

drop policy if exists "karten löschen" on public.cards;
create policy "karten löschen" on public.cards
  for delete to authenticated using (public.is_admin());

-- API-Zugriff ausdrücklich freigeben (neue Projekte tun das nicht mehr automatisch).
-- Wer was darf, regeln die Policies oben.
grant usage on schema public to anon, authenticated, service_role;
grant select on public.profiles to authenticated;
grant all on public.profiles to service_role;
grant select, insert, update, delete on public.cards to authenticated;
grant all on public.cards to service_role;
grant execute on function public.is_admin() to authenticated;

-- ---------------------------------------------------------------
-- Fotospeicher (privat, nur für angemeldete Nutzer)
-- ---------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('karten', 'karten', false)
on conflict (id) do nothing;

drop policy if exists "fotos lesen" on storage.objects;
create policy "fotos lesen" on storage.objects
  for select to authenticated using (bucket_id = 'karten');

drop policy if exists "fotos hochladen" on storage.objects;
create policy "fotos hochladen" on storage.objects
  for insert to authenticated with check (bucket_id = 'karten');

drop policy if exists "fotos ersetzen" on storage.objects;
create policy "fotos ersetzen" on storage.objects
  for update to authenticated using (bucket_id = 'karten');

drop policy if exists "fotos löschen" on storage.objects;
create policy "fotos löschen" on storage.objects
  for delete to authenticated using (bucket_id = 'karten' and public.is_admin());
