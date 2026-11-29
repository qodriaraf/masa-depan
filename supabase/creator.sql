-- Halaman kreator: statistik agregat, hanya untuk akun di app_admins.
-- Tidak membuka data keuangan siapa pun: hanya jumlah dan nama tampilan.
create table if not exists public.app_admins (
  user_id uuid primary key references auth.users on delete cascade
);
alter table public.app_admins enable row level security; -- tanpa policy: tidak bisa dibaca langsung
insert into public.app_admins (user_id) values ('dd4fd1a9-e65f-4089-9d53-2f9b16cccde1') on conflict do nothing;

create or replace function public.creator_stats() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from app_admins where user_id = auth.uid()) then
    raise exception 'forbidden';
  end if;
  return json_build_object(
    'users',      (select count(*) from auth.users),
    'users_7d',   (select count(*) from auth.users where created_at > now() - interval '7 days'),
    'active_7d',  (select count(*) from auth.users where last_sign_in_at > now() - interval '7 days'),
    'books',      (select count(*) from books),
    'members',    (select count(*) from book_members),
    'tx',         (select count(*) from docs where coll like '%/tx'),
    'tx_7d',      (select count(*) from docs where coll like '%/tx' and updated_at > now() - interval '7 days'),
    'signups',    (select coalesce(json_agg(x order by x.d), '[]'::json) from (
                     select created_at::date as d, count(*) as n from auth.users
                     where created_at > now() - interval '30 days' group by 1) x),
    'recent',     (select coalesce(json_agg(y), '[]'::json) from (
                     select coalesce(p.name, 'Tanpa nama') as name, u.created_at, u.last_sign_in_at
                     from auth.users u left join profiles p on p.id = u.id
                     order by u.created_at desc limit 12) y)
  );
end $$;
revoke all on function public.creator_stats() from public, anon;
grant execute on function public.creator_stats() to authenticated;
