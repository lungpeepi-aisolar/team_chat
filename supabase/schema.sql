-- Team Chat (ทีมแชท) · โครงฐานข้อมูล Supabase · โดย ลุงพี
-- รันใน SQL Editor ของ project ที่จะใช้ (รันซ้ำได้ ไม่ลบข้อมูลเดิม)
-- ทุกตารางขึ้นต้น tc_ จึงวางรวมกับ project เดิมได้โดยไม่ชนกัน

-- ห้องแชท (ลบ = ใส่ deleted_at · ไฟล์ใน Drive ไม่ถูกลบ)
create table if not exists public.tc_channels (
  id               text primary key,
  name             text not null,
  icon             text default '💬',
  notify           boolean default true,      -- แจ้งเข้ากลุ่ม Telegram
  created_by       text,
  created_by_name  text,
  drive_folder_id  text,                      -- โฟลเดอร์ที่ไฟล์ของห้องนี้จะเข้าไปเก็บ
  visibility       text not null default 'all' check (visibility in ('all', 'selected')), -- all = ทุกคนในทีม · selected = เฉพาะใน tc_room_members
  sort             int default 0,
  created_at       timestamptz default now(),
  deleted_at       timestamptz
);

-- โฟลเดอร์ย่อยใน Google Drive บริษัท ที่สร้างผ่าน Team Chat · ชื่อ "[ชื่องาน] - [ผู้สร้าง]"
create table if not exists public.tc_folders (
  id               bigint generated always as identity primary key,
  channel_id       text references public.tc_channels(id),
  name             text not null,
  drive_id         text not null unique,
  web_link         text,
  visibility       text not null default 'all' check (visibility in ('all', 'selected')), -- all = ตามห้อง · selected = เฉพาะใน tc_folder_members
  created_by       text,
  created_by_name  text,
  created_at       timestamptz default now(),
  deleted_at       timestamptz
);

create table if not exists public.tc_messages (
  id           bigint generated always as identity primary key,
  channel_id   text not null references public.tc_channels(id),
  author_id    text not null,                 -- 'tg:<telegram id>' หรือ 'web:<ชื่อ>'
  author_name  text not null,
  kind         text not null default 'text',  -- text | file | report | approval | checklist | workorder | appointment
  body         text,
  data         jsonb default '{}'::jsonb,
  file_ids     text[] default '{}',           -- ไอดีไฟล์ Drive ในข้อความ (ใช้ตรวจสิทธิ์เปิดไฟล์)
  reply_to     bigint,
  pinned       boolean default false,
  pinned_by    text,
  source       text default 'app',            -- app | telegram
  created_at   timestamptz default now(),
  edited_at    timestamptz,
  deleted_at   timestamptz,
  deleted_by   text,
  search_text  text generated always as (lower(coalesce(body, '') || ' ' || coalesce(data::text, ''))) stored
);
create index if not exists tc_messages_channel_idx on public.tc_messages(channel_id, id desc);
create index if not exists tc_messages_files_idx on public.tc_messages using gin(file_ids);

-- สมาชิก + บทบาท (admin = ผู้ดูแล) + สิทธิ์อนุมัติ
create table if not exists public.tc_members (
  user_id     text primary key,               -- 'tg:<id>' (Telegram) หรืออีเมลผู้ใช้ทีม (Supabase Auth)
  email       text,                           -- อีเมลของผู้ใช้ทีม (เฉพาะทางเบราว์เซอร์)
  auth_id     uuid,                           -- Supabase Auth user id (เติมอัตโนมัติตอนล็อกอินครั้งแรก)
  name        text not null,
  role        text not null default 'member' check (role in ('admin', 'member')),
  approver    boolean default false,
  last_seen   timestamptz default now()
);
create unique index if not exists tc_members_email_uq on public.tc_members (lower(email)) where email is not null;

-- ผู้เห็นห้อง/โฟลเดอร์แบบเฉพาะคนที่เลือก (visibility = 'selected')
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

create table if not exists public.tc_settings (
  key    text primary key,
  value  text
);

insert into public.tc_channels(id, name, icon, sort) values ('general', 'ทั่วไป', '💬', 1) on conflict (id) do nothing;
insert into public.tc_settings(key, value) values ('approve_policy', 'admin') on conflict (key) do nothing;

-- รายชื่อผู้เข้าแอปทางอีเมล (Supabase Auth) — บัญชีล็อกอินสร้างใน Supabase Auth หรือผู้ดูแลเชิญจาก ⚙️ ในแอป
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

-- ── สิทธิ์ ──────────────────────────────────────────────
-- เขียนได้ทางเดียว: Edge Function "teamchat" (service role + ตรวจ Supabase Auth / Telegram initData + กติกาสิทธิ์)
-- อ่านตรงจากตาราง: เฉพาะผู้ใช้ทีมที่ล็อกอินอีเมล (authenticated + อยู่ในรายชื่อ) และเห็นเฉพาะห้อง/โฟลเดอร์ที่ตนมีสิทธิ์
-- anon อ่านไม่ได้แล้ว (หน้าเว็บอ่าน/เขียนทั้งหมดผ่าน Edge Function /read/* และ /op/*)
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
