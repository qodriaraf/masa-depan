-- Masa Depan — skema database Supabase.
-- Jalankan sekali di Supabase: SQL Editor > New query > tempel > Run.
-- Aman dijalankan ulang: setiap objek dibuat dengan "if not exists" / "or replace".
--
-- Model data:
--   docs          : penyimpanan dokumen JSON per jalur (meniru API db aplikasi).
--                   scope 'u:<user id>'  = buku pribadi, hanya pemiliknya.
--                   scope 'b:<book id>'  = buku bersama, hanya anggotanya.
--   books         : daftar buku bersama.
--   book_members  : siapa anggota buku bersama.
--   book_invites  : undangan lewat email yang belum diterima.
--   profiles      : nama tampilan, supaya catatan bersama bisa menampilkan "oleh <nama>".

create extension if not exists pgcrypto;

-- ---------- profil ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users on delete cascade,
  email text,
  name text,
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, name)
  values (new.id, lower(new.email), coalesce(nullif(new.raw_user_meta_data->>'name', ''), split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- buku bersama ----------
create table if not exists public.books (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  owner uuid not null default auth.uid() references auth.users on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.book_members (
  book_id uuid not null references public.books on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (book_id, user_id)
);

create table if not exists public.book_invites (
  book_id uuid not null references public.books on delete cascade,
  email text not null check (email = lower(email)),
  invited_by uuid not null default auth.uid() references auth.users on delete cascade,
  created_at timestamptz not null default now(),
  primary key (book_id, email)
);

create or replace function public.is_member(b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from book_members where book_id = b and user_id = auth.uid())
$$;

create or replace function public.is_book_owner(b uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from books where id = b and owner = auth.uid())
$$;

create or replace function public.add_owner_member() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into book_members (book_id, user_id, role) values (new.id, new.owner, 'owner')
  on conflict do nothing;
  return new;
end $$;

drop trigger if exists on_book_created on public.books;
create trigger on_book_created after insert on public.books
  for each row execute function public.add_owner_member();

-- Terima undangan: hanya untuk email akun yang sedang masuk.
create or replace function public.accept_invite(b uuid) returns void
language plpgsql security definer set search_path = public as $$
declare me_email text := lower(auth.jwt()->>'email');
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from book_invites where book_id = b and email = me_email) then
    raise exception 'no invite';
  end if;
  insert into book_members (book_id, user_id, role) values (b, auth.uid(), 'member') on conflict do nothing;
  delete from book_invites where book_id = b and email = me_email;
end $$;

-- ---------- dokumen ----------
create table if not exists public.docs (
  path text primary key check (char_length(path) <= 1000),
  coll text not null,
  scope text not null,
  data jsonb not null default '{}'::jsonb check (pg_column_size(data) < 262144),
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now()
);
create index if not exists docs_coll_idx on public.docs (coll);
create index if not exists docs_scope_idx on public.docs (scope);
alter table public.docs replica identity full;

-- Boleh baca/tulis scope ini? Jalur juga harus cocok dengan scope-nya, supaya tidak bisa dipalsukan.
create or replace function public.can_access(p text, s text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when s like 'u:%' then
      auth.uid() is not null
      and substring(s from 3) = auth.uid()::text
      and p like 'data/users/' || auth.uid()::text || '/%'
    when s like 'b:%' then
      substring(s from 3) ~ '^[0-9a-f-]{36}$'
      and public.is_member(substring(s from 3)::uuid)
      and (p = 'books/' || substring(s from 3) or p like 'books/' || substring(s from 3) || '/%')
    else false
  end
$$;

-- ---------- Row Level Security ----------
alter table public.profiles enable row level security;
alter table public.books enable row level security;
alter table public.book_members enable row level security;
alter table public.book_invites enable row level security;
alter table public.docs enable row level security;

drop policy if exists "profil sendiri atau sesama anggota" on public.profiles;
create policy "profil sendiri atau sesama anggota" on public.profiles for select using (
  id = auth.uid() or exists (
    select 1 from public.book_members a join public.book_members b on a.book_id = b.book_id
    where a.user_id = auth.uid() and b.user_id = profiles.id)
);
drop policy if exists "ubah profil sendiri" on public.profiles;
create policy "ubah profil sendiri" on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "anggota melihat buku" on public.books;
create policy "anggota melihat buku" on public.books for select using (public.is_member(id) or owner = auth.uid());
drop policy if exists "buat buku sendiri" on public.books;
create policy "buat buku sendiri" on public.books for insert with check (owner = auth.uid());
drop policy if exists "pemilik ubah buku" on public.books;
create policy "pemilik ubah buku" on public.books for update using (owner = auth.uid()) with check (owner = auth.uid());
drop policy if exists "pemilik hapus buku" on public.books;
create policy "pemilik hapus buku" on public.books for delete using (owner = auth.uid());

drop policy if exists "anggota melihat anggota" on public.book_members;
create policy "anggota melihat anggota" on public.book_members for select using (public.is_member(book_id));
drop policy if exists "keluar atau dikeluarkan pemilik" on public.book_members;
create policy "keluar atau dikeluarkan pemilik" on public.book_members for delete using (
  (user_id = auth.uid() and role <> 'owner') or (public.is_book_owner(book_id) and role <> 'owner')
);

drop policy if exists "lihat undangan" on public.book_invites;
create policy "lihat undangan" on public.book_invites for select using (
  public.is_member(book_id) or email = lower(auth.jwt()->>'email')
);
drop policy if exists "anggota mengundang" on public.book_invites;
create policy "anggota mengundang" on public.book_invites for insert with check (public.is_member(book_id) and invited_by = auth.uid());
drop policy if exists "batalkan atau tolak undangan" on public.book_invites;
create policy "batalkan atau tolak undangan" on public.book_invites for delete using (
  public.is_member(book_id) or email = lower(auth.jwt()->>'email')
);

drop policy if exists "baca dokumen" on public.docs;
create policy "baca dokumen" on public.docs for select using (public.can_access(path, scope));
drop policy if exists "tulis dokumen" on public.docs;
create policy "tulis dokumen" on public.docs for insert with check (public.can_access(path, scope));
drop policy if exists "ubah dokumen" on public.docs;
create policy "ubah dokumen" on public.docs for update using (public.can_access(path, scope)) with check (public.can_access(path, scope));
drop policy if exists "hapus dokumen" on public.docs;
create policy "hapus dokumen" on public.docs for delete using (public.can_access(path, scope));

-- ---------- realtime ----------
do $$ begin
  begin alter publication supabase_realtime add table public.docs; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.books; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.book_members; exception when duplicate_object then null; end;
end $$;

-- Hapus semua dokumen buku bersama saat bukunya dihapus.
create or replace function public.cleanup_book_docs() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from docs where scope = 'b:' || old.id::text;
  return old;
end $$;
drop trigger if exists on_book_deleted on public.books;
create trigger on_book_deleted after delete on public.books
  for each row execute function public.cleanup_book_docs();

-- Nama buku untuk undangan yang ditujukan ke email akun yang sedang masuk
-- (yang diundang belum anggota, jadi belum boleh membaca tabel books).
create or replace function public.invite_book_names(ids uuid[]) returns table (id uuid, name text)
language sql stable security definer set search_path = public as $$
  select b.id, b.name from books b join book_invites i on i.book_id = b.id
  where b.id = any(ids) and i.email = lower(auth.jwt()->>'email')
$$;

-- ---------- izin tabel ----------
-- Proyek Supabase baru tidak otomatis memberi izin tabel. Pengguna yang sudah masuk
-- (role "authenticated") diberi akses; batasan per baris tetap diatur RLS di atas.
-- Pengunjung yang belum masuk (role "anon") tidak diberi akses sama sekali.
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.docs to authenticated;
grant select, insert, update, delete on public.books to authenticated;
grant select, delete on public.book_members to authenticated;
grant select, insert, delete on public.book_invites to authenticated;
grant select, update on public.profiles to authenticated;
grant execute on function public.accept_invite(uuid) to authenticated;
grant execute on function public.invite_book_names(uuid[]) to authenticated;
grant execute on function public.is_member(uuid) to authenticated;
grant execute on function public.is_book_owner(uuid) to authenticated;
grant execute on function public.can_access(text, text) to authenticated;
revoke all on public.docs, public.books, public.book_members, public.book_invites, public.profiles from anon;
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
-- Bot Telegram Al A'raf Family.
-- Pengguna menghubungkan akun lewat kode sekali pakai dari aplikasi; bot (Edge Function
-- "telegram", memakai service role) lalu mencatat transaksi ke buku pribadi akun itu.

create table if not exists public.telegram_links (
  user_id uuid primary key references auth.users on delete cascade,
  chat_id bigint not null unique,
  tg_name text,
  last_tx_path text,
  daily_report boolean not null default true,
  linked_at timestamptz not null default now()
);
alter table public.telegram_links enable row level security;
drop policy if exists "lihat tautan sendiri" on public.telegram_links;
create policy "lihat tautan sendiri" on public.telegram_links for select using (user_id = auth.uid());
drop policy if exists "putus tautan sendiri" on public.telegram_links;
create policy "putus tautan sendiri" on public.telegram_links for delete using (user_id = auth.uid());
grant select, delete on public.telegram_links to authenticated;

create table if not exists public.telegram_codes (
  code text primary key,
  user_id uuid not null unique references auth.users on delete cascade,
  expires_at timestamptz not null
);
alter table public.telegram_codes enable row level security; -- hanya lewat fungsi di bawah

-- Kode 6 karakter, berlaku 15 menit.
create or replace function public.create_telegram_code() returns text
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  c := upper(substr(translate(encode(gen_random_bytes(8), 'base64'), '+/=0O1I', ''), 1, 6));
  insert into telegram_codes (code, user_id, expires_at) values (c, auth.uid(), now() + interval '15 minutes')
  on conflict (user_id) do update set code = excluded.code, expires_at = excluded.expires_at;
  return c;
end $$;
revoke all on function public.create_telegram_code() from public, anon;
grant execute on function public.create_telegram_code() to authenticated;

-- Pengaturan bot yang dibuat oleh bot sendiri (mis. kunci untuk laporan terjadwal).
create table if not exists public.bot_config (
  key text primary key,
  value text not null
);
alter table public.bot_config enable row level security; -- tanpa policy: hanya service role
