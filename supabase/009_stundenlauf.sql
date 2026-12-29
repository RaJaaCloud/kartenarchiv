-- Kartenarchiv: stündliche Prüfung ohne KI (Edge Function "stundenlauf")
-- Im Supabase SQL Editor ausführen, NACHDEM die Funktion "stundenlauf" angelegt ist.
-- Mehrfaches Ausführen schadet nicht. Enthält keine Zugangsdaten: Das Kennwort
-- zwischen Datenbank und Funktion erzeugt die Datenbank selbst.

create extension if not exists pg_cron;
create extension if not exists pg_net;

create table if not exists public.stundenlauf (
  id integer primary key default 1 check (id = 1),
  kennwort text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  gemeldet text[] not null default '{}',  -- schon an die KI-Auswertung übergeben
  gestartet_at timestamptz,               -- letzter Start der KI-Auswertung
  letzter_lauf_at timestamptz,
  ergebnis text,
  fehler text
);
alter table public.stundenlauf enable row level security;
revoke all on public.stundenlauf from anon, authenticated;
grant all on public.stundenlauf to service_role;

-- Fotos, die jetzt schon als nicht zuschneidbar bekannt sind, nicht erneut melden
insert into public.stundenlauf (id, gemeldet)
select 1, coalesce(array_agg('bild:' || p), '{}')
from public.cards c, unnest(array[c.front_path, c.back_path]) p
where c.status <> 'neu' and p not like '%zugeschnitten%'
on conflict (id) do nothing;

-- Jede volle Stunde von 6 bis 21 Uhr deutscher Zeit (pg_cron rechnet in UTC, daher die Prüfung im Befehl)
select cron.schedule('kartenarchiv-stundenlauf', '0 * * * *', $$
  select net.http_post(
    url := 'https://gowdyoksfbolpjqagegx.supabase.co/functions/v1/stundenlauf',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-stundenlauf', s.kennwort),
    body := '{"modus":"lauf"}'::jsonb,
    timeout_milliseconds := 150000)
  from public.stundenlauf s
  where s.id = 1 and extract(hour from now() at time zone 'Europe/Berlin') between 6 and 21
$$);
