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
