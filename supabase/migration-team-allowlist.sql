-- Team Chat · Migration: รายชื่อผู้ใช้แบบอีเมล (Supabase Auth) + ห้อง/โฟลเดอร์แบบเฉพาะคนที่เลือก
-- โดย ลุงพี · รันใน SQL Editor ของ project teamchat (emlwnczeckucjycwjzmd) เพียงรอบเดียวก่อนอัป Edge Function + เว็บรุ่นใหม่
-- รันซ้ำได้ ไม่ลบข้อมูลเดิม · ตารางเดิมทั้งหมดอยู่ครบ
-- ลิงก์ SQL Editor: https://supabase.com/dashboard/project/emlwnczeckucjycwjzmd/sql/new

-- 1) คอลัมน์ใหม่
alter table public.tc_channels add column if not exists visibility text not null default 'all';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'tc_channels_visibility_chk') then
    alter table public.tc_channels add constraint tc_channels_visibility_chk check (visibility in ('all', 'selected'));
  end if;
end $$;

alter table public.tc_folders add column if not exists visibility text not null default 'all';
alter table public.tc_folders add column if not exists deleted_at timestamptz;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'tc_folders_visibility_chk') then
    alter table public.tc_folders add constraint tc_folders_visibility_chk check (visibility in ('all', 'selected'));
  end if;
end $$;

alter table public.tc_members add column if not exists email text;
alter table public.tc_members add column if not exists auth_id uuid;
create unique index if not exists tc_members_email_uq on public.tc_members (lower(email)) where email is not null;

-- 2) ตารางผู้เห็นห้อง / ผู้เห็นโฟลเดอร์ (เฉพาะโหมด selected)
create table if not exists public.tc_room_members (
  channel_id text not null references public.tc_channels(id) on delete cascade,
  user_id    text not null,
  primary key (channel_id, user_id)
);
create table if not exists public.tc_folder_members (
  folder_id bigint not null references public.tc_folders(id) on delete cascade,
  user_id   text not null,
  primary key (folder_id, user_id)
);

-- 3) รายชื่อผู้เข้าแอปทางอีเมล 7 คน (peerapong + lungpee0945 เป็นผู้ดูแล · ที่เหลือเป็นสมาชิก)
--    บัญชีล็อกอินจริงสร้างใน Supabase Auth (Authentication -> Users) หรือผู้ดูแลเชิญจาก ⚙️ ในแอปรุ่นใหม่
insert into public.tc_members (user_id, email, name, role, approver) values
  ('peerapong@proinventive.co.th', 'peerapong@proinventive.co.th', 'ลุงพี', 'admin', true),
  ('lungpee0945@gmail.com',        'lungpee0945@gmail.com',        'ลุงพี', 'admin', true),
  ('athit@proinventive.co.th',     'athit@proinventive.co.th',     'athit', 'member', false),
  ('chakphanu@proinventive.co.th', 'chakphanu@proinventive.co.th', 'chakphanu', 'member', false),
  ('poonsak@proinventive.co.th',   'poonsak@proinventive.co.th',   'poonsak', 'member', false),
  ('waraporn@proinventive.co.th',  'waraporn@proinventive.co.th',  'waraporn', 'member', false),
  ('sudarat@proinventive.co.th',   'sudarat@proinventive.co.th',   'sudarat', 'member', false)
on conflict (user_id) do update
  set email = excluded.email, role = excluded.role,
      name = coalesce(nullif(public.tc_members.name, ''), excluded.name);

update public.tc_channels set visibility = 'all' where id = 'general' and visibility is null;

-- 4) ฟังก์ชันช่วยตรวจสิทธิ์สำหรับ RLS (SECURITY DEFINER กัน policy วนลูป)
create or replace function public.tc_current_email()
returns text language sql stable as $$
  select lower(coalesce(auth.jwt() ->> 'email', ''))
$$;

create or replace function public.tc_is_allowed()
returns boolean language sql stable security definer set search_path to public as $$
  select public.tc_current_email() <> '' and exists (
    select 1 from public.tc_members m
    where lower(coalesce(m.email, m.user_id)) = public.tc_current_email()
  )
$$;

create or replace function public.tc_is_admin()
returns boolean language sql stable security definer set search_path to public as $$
  select exists (
    select 1 from public.tc_members m
    where lower(coalesce(m.email, m.user_id)) = public.tc_current_email() and m.role = 'admin'
  )
$$;

create or replace function public.tc_can_see_room(p_id text)
returns boolean language sql stable security definer set search_path to public as $$
  select coalesce((
    select public.tc_is_admin()
        or c.created_by = public.tc_current_email()
        or coalesce(c.visibility, 'all') <> 'selected'
        or exists (select 1 from public.tc_room_members r
                   where r.channel_id = c.id and r.user_id = public.tc_current_email())
    from public.tc_channels c
    where c.id = p_id and c.deleted_at is null
  ), false)
$$;

create or replace function public.tc_can_see_folder(p_id bigint)
returns boolean language sql stable security definer set search_path to public as $$
  select coalesce((
    select public.tc_can_see_room(f.channel_id)
       and (public.tc_is_admin()
         or f.created_by = public.tc_current_email()
         or coalesce(f.visibility, 'all') <> 'selected'
         or exists (select 1 from public.tc_folder_members fm
                    where fm.folder_id = f.id and fm.user_id = public.tc_current_email()))
    from public.tc_folders f
    where f.id = p_id and f.deleted_at is null
  ), false)
$$;

-- 5) RLS: ถอดนโยบายเดิมที่เปิดให้ anon อ่านทุกตาราง แล้วเปิดเฉพาะผู้ใช้ทีมที่ล็อกอิน (authenticated + อยู่ในรายชื่อ)
do $$ declare t text; begin
  foreach t in array array['tc_channels','tc_folders','tc_messages','tc_members','tc_settings','tc_room_members','tc_folder_members'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('drop policy if exists %I on public.%I', t || '_team_read', t);
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null; end;
  end loop;
end $$;

create policy tc_channels_team_read on public.tc_channels for select to authenticated
  using (public.tc_is_allowed() and public.tc_can_see_room(id));
create policy tc_messages_team_read on public.tc_messages for select to authenticated
  using (public.tc_is_allowed() and public.tc_can_see_room(channel_id));
create policy tc_folders_team_read on public.tc_folders for select to authenticated
  using (public.tc_is_allowed() and public.tc_can_see_folder(id));
create policy tc_members_team_read on public.tc_members for select to authenticated
  using (public.tc_is_allowed());
create policy tc_settings_team_read on public.tc_settings for select to authenticated
  using (public.tc_is_allowed());
create policy tc_room_members_team_read on public.tc_room_members for select to authenticated
  using (public.tc_is_allowed());
create policy tc_folder_members_team_read on public.tc_folder_members for select to authenticated
  using (public.tc_is_allowed());

-- หมายเหตุ: การเขียนทุกอย่างยังผ่าน Edge Function (service role + ตรวจสิทธิ์ในโค้ด) เหมือนเดิม
-- ผู้ใช้ Telegram (Mini App) ไม่อ่านตารางตรงแล้ว — อ่านผ่าน Edge Function (/read/*) ด้วย initData เหมือนเดิม
