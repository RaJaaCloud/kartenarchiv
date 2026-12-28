-- Kartenarchiv: Topps Chrome auch auf der Wunschliste („Wir suchen“) erlauben.
-- Einmal im Supabase SQL Editor ausführen (mehrfach schadet nicht).
alter table public.wishes drop constraint if exists wishes_theme_check;
alter table public.wishes add constraint wishes_theme_check
  check (theme in ('pokemon', 'onepiece', 'matchattax', 'toppschrome'));
