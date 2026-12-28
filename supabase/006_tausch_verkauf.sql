-- Kartenarchiv: Doppelte im Verkauf in der geteilten Tauschliste zeigen
-- Einmalig im Supabase-Dashboard unter "SQL Editor" ausführen (nach 003_tauschliste.sql).
-- Kann gefahrlos mehrfach ausgeführt werden. Ändert keine Karten, ersetzt nur die
-- Abfrage hinter dem Link. Die Regeln müssen zu tradeOffers() und tradeForSale()
-- in tausch.js passen.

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
      trim(split_part(coalesce(c.condition, ''), '(', 1)) as zustand,
      -- vom Vormerken bis zum laufenden Angebot
      (c.sale_status is not null and c.sale_status <> 'beendet') as im_verkauf
    from public.cards c
    where exists (select 1 from freigabe)
      and c.status = 'bewertet' and c.theme is not null
      and coalesce(nullif(c.card_number, ''), nullif(c.name, '')) is not null
      and c.sale_status is distinct from 'verkauft'
  ),
  sortiert as (
    select k.*,
      -- je Karte getrennt nach frei und im Verkauf; das am besten erhaltene
      -- freie Exemplar (rang 1) bleibt in der Sammlung
      row_number() over (partition by gruppe, im_verkauf order by
        coalesce(array_position(array['mint', 'near mint', 'excellent', 'good', 'light played', 'played', 'poor'], lower(zustand)), 99),
        created_at, id) as rang,
      count(*) over (partition by gruppe) as exemplare,
      bool_or(trade_hidden) over (partition by gruppe) as gesperrt
    from karten k
  ),
  angebot as (
    select
      s.im_verkauf,
      (array_agg(s.id order by s.rang))[1] as card_id,
      count(*) as anzahl,
      string_agg(distinct nullif(s.zustand, ''), ', ') as zustand
    from sortiert s
    where not s.gesperrt and s.exemplare > 1 and (s.im_verkauf or s.rang > 1)
    group by s.gruppe, s.im_verkauf
  ),
  karte as (
    select a.im_verkauf, jsonb_build_object(
      'theme', c.theme, 'name', c.name, 'set_name', c.set_name, 'card_number', c.card_number,
      'number_sort', c.number_sort, 'year', c.year, 'variant', c.variant, 'language', c.language,
      'condition', a.zustand, 'count', a.anzahl, 'photo', p.public_path) as daten
    from angebot a
    join public.cards c on c.id = a.card_id
    left join public.trade_photos p on p.card_id = c.id and p.source_path = c.front_path
  )
  select case when exists (select 1 from freigabe) then jsonb_build_object(
    'bieten', coalesce((select jsonb_agg(daten) from karte where not im_verkauf), '[]'::jsonb),
    -- nur zur Ansicht: Doppelte, die gerade zum Verkauf stehen (ohne Preis)
    'verkauf', coalesce((select jsonb_agg(daten) from karte where im_verkauf), '[]'::jsonb),
    'suchen', coalesce((
      select jsonb_agg(jsonb_build_object(
        'theme', w.theme, 'name', w.name, 'set_name', w.set_name, 'card_number', w.card_number,
        'variant', w.variant, 'language', w.language) order by w.created_at)
      from public.wishes w), '[]'::jsonb)
  ) end;
$$;

revoke all on function public.tauschliste(text) from public;
grant execute on function public.tauschliste(text) to anon, authenticated, service_role;
