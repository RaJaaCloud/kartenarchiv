-- Kartenarchiv: neues Thema „Topps Chrome“. Einmal im Supabase SQL Editor ausführen (mehrfach schadet nicht).
-- Neues Thema „Topps Chrome“ (Ralf, 28.12.2026): alte Themen-Prüfungen ersetzen
do $$
declare r record;
begin
  for r in select conrelid::regclass as tbl, conname from pg_constraint
           where contype = 'c' and conrelid in ('public.cards'::regclass, 'public.listings'::regclass)
             and pg_get_constraintdef(oid) like '%theme%matchattax%' loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;
end $$;
alter table public.cards add constraint cards_theme_check
  check (theme in ('pokemon', 'onepiece', 'matchattax', 'toppschrome'));
alter table public.listings add constraint listings_theme_check
  check (theme in ('pokemon', 'onepiece', 'matchattax', 'toppschrome'));
