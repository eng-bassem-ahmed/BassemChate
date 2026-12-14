-- ============================================================
--  BASSEM — قاعدة البيانات + الحماية (RLS)
--  الصق الملف كله في: Supabase → SQL Editor → Run
-- ============================================================

-- 1) جدول الملفات الشخصية
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 40),
  username text,
  avatar_url text,
  created_at timestamptz not null default now()
);

-- لو الجدول موجود من نسخة قديمة: نضيف عمود اسم المستخدم
alter table public.profiles add column if not exists username text;
alter table public.profiles add column if not exists avatar_url text;
alter table public.profiles add column if not exists location text check (char_length(location) <= 60);
alter table public.profiles add column if not exists last_seen_at timestamptz;
alter table public.profiles add column if not exists show_last_seen boolean not null default true;

create unique index if not exists profiles_username_key
  on public.profiles (lower(username))
  where username is not null;

-- إنشاء بروفايل تلقائيًا عند التسجيل
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.profiles (id, display_name, username)
  values (
    new.id,
    coalesce(
      nullif(new.raw_user_meta_data->>'display_name', ''),
      split_part(coalesce(new.email, 'مستخدم'), '@', 1)
    ),
    nullif(new.raw_user_meta_data->>'username', '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 2) المحادثات
create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  is_group boolean not null default false,
  title text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

-- 3) أعضاء المحادثات
create table if not exists public.conversation_members (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  joined_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

-- 4) الرسائل
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  attachment_url text,
  created_at timestamptz not null default now()
);

create index if not exists messages_conv_created_idx
  on public.messages (conversation_id, created_at desc);
create index if not exists conv_members_user_idx
  on public.conversation_members (user_id);

-- 5) دالة مساعدة: هل المستخدم الحالي عضو في المحادثة؟
create or replace function public.is_conversation_member(conv uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.conversation_members m
    where m.conversation_id = conv and m.user_id = auth.uid()
  );
$$;

revoke all on function public.is_conversation_member(uuid) from public;
grant execute on function public.is_conversation_member(uuid) to authenticated;

-- 5.5) طلبات المحادثة (لازم الطرف التاني يوافق قبل ما المحادثة تفتح)
create table if not exists public.chat_requests (
  id uuid primary key default gen_random_uuid(),
  from_user uuid not null references auth.users(id) on delete cascade,
  to_user uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  check (from_user <> to_user)
);

create unique index if not exists chat_requests_pending_pair_idx
  on public.chat_requests (least(from_user, to_user), greatest(from_user, to_user))
  where status = 'pending';
create index if not exists chat_requests_to_idx
  on public.chat_requests (to_user, status, created_at desc);
create index if not exists chat_requests_from_idx
  on public.chat_requests (from_user, status, created_at desc);

alter table public.chat_requests enable row level security;

drop policy if exists "chat_requests_select_own" on public.chat_requests;
create policy "chat_requests_select_own" on public.chat_requests
  for select to authenticated using (from_user = auth.uid() or to_user = auth.uid());

drop policy if exists "chat_requests_insert_sender" on public.chat_requests;
create policy "chat_requests_insert_sender" on public.chat_requests
  for insert to authenticated with check (from_user = auth.uid() and from_user <> to_user);

drop policy if exists "chat_requests_update_recipient" on public.chat_requests;
create policy "chat_requests_update_recipient" on public.chat_requests
  for update to authenticated
  using (to_user = auth.uid())
  with check (to_user = auth.uid());

drop policy if exists "chat_requests_delete_own" on public.chat_requests;
create policy "chat_requests_delete_own" on public.chat_requests
  for delete to authenticated using (from_user = auth.uid() or to_user = auth.uid());

-- بعت طلب محادثة لمستخدم (أو رجّع حالته لو فيه محادثة/طلب موجود)
create or replace function public.send_chat_request(target uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  me uuid := auth.uid();
  conv uuid;
  req_id uuid;
  req_from uuid;
begin
  if me is null then
    raise exception 'لازم تسجل دخول';
  end if;
  if target = me then
    raise exception 'مش ممكن تبعت طلب محادثة لنفسك';
  end if;
  if not exists (select 1 from public.profiles p where p.id = target) then
    raise exception 'المستخدم غير موجود';
  end if;

  select c.id into conv
  from public.conversations c
  join public.conversation_members m1 on m1.conversation_id = c.id and m1.user_id = me
  join public.conversation_members m2 on m2.conversation_id = c.id and m2.user_id = target
  where c.is_group = false
  limit 1;
  if conv is not null then
    return jsonb_build_object('status', 'exists', 'conversation_id', conv);
  end if;

  select r.id, r.from_user into req_id, req_from
  from public.chat_requests r
  where r.status = 'pending'
    and ((r.from_user = me and r.to_user = target) or (r.from_user = target and r.to_user = me))
  limit 1;
  if req_id is not null then
    return jsonb_build_object(
      'status', case when req_from = me then 'pending' else 'incoming' end,
      'request_id', req_id
    );
  end if;

  -- لو فيه طلب مرفوض قبل كده من نفس المرسل للهدف: نعيد استخدامه
  select r.id into req_id
  from public.chat_requests r
  where r.from_user = me and r.to_user = target and r.status = 'declined'
  order by r.created_at desc
  limit 1;
  if req_id is not null then
    update public.chat_requests
      set status = 'pending', created_at = now(), responded_at = null
      where id = req_id;
  else
    insert into public.chat_requests (from_user, to_user)
    values (me, target)
    returning id into req_id;
  end if;

  return jsonb_build_object('status', 'sent', 'request_id', req_id);
end;
$$;

revoke all on function public.send_chat_request(uuid) from public;
grant execute on function public.send_chat_request(uuid) to authenticated;

-- الرد على طلب محادثة (قبول ينشئ المحادثة، رفض يقفل الطلب)
create or replace function public.respond_chat_request(req uuid, accept boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  me uuid := auth.uid();
  r public.chat_requests%rowtype;
  conv uuid;
begin
  if me is null then
    raise exception 'لازم تسجل دخول';
  end if;

  select * into r from public.chat_requests where id = req for update;
  if not found then
    raise exception 'الطلب غير موجود';
  end if;
  if r.to_user <> me then
    raise exception 'الطلب ده مش ليك';
  end if;
  if r.status <> 'pending' then
    return jsonb_build_object('status', r.status, 'conversation_id', null);
  end if;

  if accept then
    update public.chat_requests
      set status = 'accepted', responded_at = now()
      where id = req;

    select c.id into conv
    from public.conversations c
    join public.conversation_members m1 on m1.conversation_id = c.id and m1.user_id = r.from_user
    join public.conversation_members m2 on m2.conversation_id = c.id and m2.user_id = r.to_user
    where c.is_group = false
    limit 1;

    if conv is null then
      insert into public.conversations (is_group, created_by)
      values (false, r.from_user)
      returning id into conv;

      insert into public.conversation_members (conversation_id, user_id)
      values (conv, r.from_user), (conv, r.to_user);
    end if;

    update public.chat_requests
      set status = 'declined', responded_at = now()
      where status = 'pending' and id <> req
        and ((from_user = r.from_user and to_user = r.to_user)
          or (from_user = r.to_user and to_user = r.from_user));

    return jsonb_build_object('status', 'accepted', 'conversation_id', conv);
  else
    update public.chat_requests
      set status = 'declined', responded_at = now()
      where id = req;
    return jsonb_build_object('status', 'declined', 'conversation_id', null);
  end if;
end;
$$;

revoke all on function public.respond_chat_request(uuid, boolean) from public;
grant execute on function public.respond_chat_request(uuid, boolean) to authenticated;

-- 6) دالة: بدء محادثة خاصة (أو رجّع الموجودة) --
create or replace function public.start_dm(other_user uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  conv uuid;
begin
  if auth.uid() is null then
    raise exception 'لازم تسجل دخول';
  end if;
  if other_user = auth.uid() then
    raise exception 'مش ممكن تبدأ محادثة مع نفسك';
  end if;
  if not exists (select 1 from public.profiles p where p.id = other_user) then
    raise exception 'المستخدم غير موجود';
  end if;

  select c.id into conv
  from public.conversations c
  join public.conversation_members m1 on m1.conversation_id = c.id and m1.user_id = auth.uid()
  join public.conversation_members m2 on m2.conversation_id = c.id and m2.user_id = other_user
  where c.is_group = false
  limit 1;

  if conv is not null then
    return conv;
  end if;

  if not exists (
    select 1 from public.chat_requests r
    where r.status = 'accepted'
      and ((r.from_user = auth.uid() and r.to_user = other_user)
        or (r.from_user = other_user and r.to_user = auth.uid()))
  ) then
    raise exception 'لازم تبعت طلب محادثة والطرف التاني يوافق عليه الأول';
  end if;

  insert into public.conversations (is_group, created_by)
  values (false, auth.uid())
  returning id into conv;

  insert into public.conversation_members (conversation_id, user_id)
  values (conv, auth.uid()), (conv, other_user);

  return conv;
end;
$$;

revoke all on function public.start_dm(uuid) from public;
grant execute on function public.start_dm(uuid) to authenticated;

-- ============================================================
--  تصليح RLS
-- ============================================================
alter table public.profiles enable row level security;
alter table public.conversations enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages enable row level security;

-- profiles: الكل يقدر يشوف الأسماء، وتعديل بياناتك أنت بس
drop policy if exists "profiles_select" on public.profiles;
create policy "profiles_select" on public.profiles
  for select to authenticated using (true);

drop policy if exists "profiles_insert_self" on public.profiles;
create policy "profiles_insert_self" on public.profiles
  for insert to authenticated with check (id = auth.uid());

drop policy if exists "profiles_update_self" on public.profiles;
create policy "profiles_update_self" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- conversations: أعضاء المحادثة بس
drop policy if exists "conversations_select_member" on public.conversations;
create policy "conversations_select_member" on public.conversations
  for select to authenticated using (public.is_conversation_member(id));

drop policy if exists "conversations_insert_self" on public.conversations;
create policy "conversations_insert_self" on public.conversations
  for insert to authenticated with check (created_by = auth.uid());

drop policy if exists "conversations_update_member" on public.conversations;
create policy "conversations_update_member" on public.conversations
  for update to authenticated using (public.is_conversation_member(id));

-- conversation_members
drop policy if exists "members_select_mine" on public.conversation_members;
create policy "members_select_mine" on public.conversation_members
  for select to authenticated using (public.is_conversation_member(conversation_id));

drop policy if exists "members_insert_self" on public.conversation_members;
create policy "members_insert_self" on public.conversation_members
  for insert to authenticated
  with check (user_id = auth.uid() or public.is_conversation_member(conversation_id));

drop policy if exists "members_update_self" on public.conversation_members;
create policy "members_update_self" on public.conversation_members
  for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- messages
drop policy if exists "messages_select_member" on public.messages;
create policy "messages_select_member" on public.messages
  for select to authenticated using (public.is_conversation_member(conversation_id));

drop policy if exists "messages_insert_member" on public.messages;
create policy "messages_insert_member" on public.messages
  for insert to authenticated
  with check (sender_id = auth.uid() and public.is_conversation_member(conversation_id));

drop policy if exists "messages_delete_own" on public.messages;
create policy "messages_delete_own" on public.messages
  for delete to authenticated using (sender_id = auth.uid());

-- ============================================================
--  الستوريهات (قصص 24 ساعة)
-- ============================================================
create table if not exists public.stories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  media_url text not null,
  media_type text not null check (media_type in ('image', 'video')),
  caption text check (char_length(caption) <= 120),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '24 hours'
);

create index if not exists stories_created_idx on public.stories (created_at desc);
create index if not exists stories_user_idx on public.stories (user_id, created_at desc);

create table if not exists public.story_views (
  story_id uuid not null references public.stories(id) on delete cascade,
  viewer_id uuid not null references auth.users(id) on delete cascade,
  viewed_at timestamptz not null default now(),
  primary key (story_id, viewer_id)
);

alter table public.stories enable row level security;
alter table public.story_views enable row level security;

drop policy if exists "stories_read" on public.stories;
create policy "stories_read" on public.stories
  for select to authenticated using (expires_at > now());

drop policy if exists "stories_insert_own" on public.stories;
create policy "stories_insert_own" on public.stories
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists "stories_delete_own" on public.stories;
create policy "stories_delete_own" on public.stories
  for delete to authenticated using (user_id = auth.uid());

drop policy if exists "story_views_insert_self" on public.story_views;
create policy "story_views_insert_self" on public.story_views
  for insert to authenticated with check (viewer_id = auth.uid());

drop policy if exists "story_views_read" on public.story_views;
create policy "story_views_read" on public.story_views
  for select to authenticated using (
    viewer_id = auth.uid()
    or exists (
      select 1 from public.stories s
      where s.id = story_views.story_id and s.user_id = auth.uid()
    )
  );

-- ============================================================
--  المكالمات (صوت وفيديو) — سجل المكالمة + إشارات WebRTC
--  الإشارات نفسها بتمشي على قناة Broadcast اسمها = id المكالمة (UUID)
--  واللي بيوصلها بس الطرفين عن طريق صف محمي بـ RLS
-- ============================================================
create table if not exists public.calls (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  caller_id uuid not null references auth.users(id) on delete cascade,
  callee_id uuid not null references auth.users(id) on delete cascade,
  kind text not null default 'audio' check (kind in ('audio', 'video')),
  status text not null default 'ringing'
    check (status in ('ringing', 'accepted', 'declined', 'ended', 'missed')),
  created_at timestamptz not null default now(),
  answered_at timestamptz,
  ended_at timestamptz
);

create index if not exists calls_callee_idx on public.calls (callee_id, created_at desc);
create index if not exists calls_caller_idx on public.calls (caller_id, created_at desc);

-- فحص العضوية لأي مستخدم (بدون recursion في RLS)
create or replace function public.is_conversation_member_of(conv uuid, who uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.conversation_members m
    where m.conversation_id = conv and m.user_id = who
  );
$$;

grant execute on function public.is_conversation_member_of(uuid, uuid) to authenticated;

alter table public.calls enable row level security;

drop policy if exists "calls_read_participant" on public.calls;
create policy "calls_read_participant" on public.calls
  for select to authenticated using (
    caller_id = auth.uid() or callee_id = auth.uid()
  );

drop policy if exists "calls_insert_caller" on public.calls;
create policy "calls_insert_caller" on public.calls
  for insert to authenticated with check (
    caller_id = auth.uid()
    and public.is_conversation_member_of(conversation_id, auth.uid())
    and public.is_conversation_member_of(conversation_id, callee_id)
    and caller_id <> callee_id
  );

drop policy if exists "calls_update_participant" on public.calls;
create policy "calls_update_participant" on public.calls
  for update to authenticated
  using (caller_id = auth.uid() or callee_id = auth.uid())
  with check (caller_id = auth.uid() or callee_id = auth.uid());

drop policy if exists "calls_delete_caller" on public.calls;
create policy "calls_delete_caller" on public.calls
  for delete to authenticated using (caller_id = auth.uid());

-- ============================================================
--  الستريك (أيام متتالية الاتنين بعتوا فيها)
-- ============================================================
create or replace function public.my_streaks()
returns table(conversation_id uuid, days int, last_day date)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with me as (select auth.uid() as uid),
  my_convs as (
    select m.conversation_id
    from public.conversation_members m
    join public.conversations c on c.id = m.conversation_id
    join me on true
    where m.user_id = me.uid and not c.is_group
  ),
  both_days as (
    select mc.conversation_id, (msg.created_at at time zone 'utc')::date as d
    from my_convs mc
    join public.messages msg on msg.conversation_id = mc.conversation_id
    join me on true
    group by mc.conversation_id, (msg.created_at at time zone 'utc')::date
    having bool_or(msg.sender_id = me.uid) and bool_or(msg.sender_id <> me.uid)
  ),
  ranked as (
    select conversation_id, d,
      d - (row_number() over (partition by conversation_id order by d desc))::int as grp
    from both_days
  ),
  streaks as (
    select conversation_id, count(*)::int as days, max(d) as last_day
    from ranked
    group by conversation_id, grp
  )
  select s.conversation_id, s.days, s.last_day
  from streaks s
  where s.last_day >= ((now() at time zone 'utc')::date - 1)
  order by s.days desc;
$$;

grant execute on function public.my_streaks() to authenticated;

-- ============================================================
--  التخزين (صور المرفقات + الستوريهات)
-- ============================================================
insert into storage.buckets (id, name, public)
values ('attachments', 'attachments', true)
on conflict (id) do nothing;

drop policy if exists "attachments_read" on storage.objects;
create policy "attachments_read" on storage.objects
  for select using (bucket_id = 'attachments');

drop policy if exists "attachments_insert_own" on storage.objects;
create policy "attachments_insert_own" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'attachments'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "attachments_delete_own" on storage.objects;
create policy "attachments_delete_own" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'attachments'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- ============================================================
--  البث المباشر (Realtime) للرسائل
-- ============================================================
do $$
begin
  begin
    alter publication supabase_realtime add table public.messages;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.conversations;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.conversation_members;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.stories;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.calls;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.chat_requests;
  exception when duplicate_object then null;
  end;
end $$;

-- ============================================================
--  صلاحيات API للمستخدمين المسجّلين
--  (مشاريع Supabase الجديدة مش بتدي صلاحيات على الجداول تلقائيًا)
-- ============================================================
grant usage on schema public to authenticated;

grant select, insert, update on public.profiles to authenticated;
grant select, insert, update on public.conversations to authenticated;
grant select, insert, update on public.conversation_members to authenticated;
grant select, insert, delete on public.messages to authenticated;
grant select, insert, delete on public.stories to authenticated;
grant select, insert on public.story_views to authenticated;
grant select, insert, update, delete on public.calls to authenticated;
grant select, insert, update, delete on public.chat_requests to authenticated;

revoke all on function public.my_streaks() from public;
grant execute on function public.my_streaks() to authenticated;

revoke all on function public.is_conversation_member_of(uuid, uuid) from public;
grant execute on function public.is_conversation_member_of(uuid, uuid) to authenticated;

revoke all on function public.handle_new_user() from public, anon, authenticated;

-- خلاص ✅
