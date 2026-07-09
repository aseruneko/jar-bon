create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null check (
    char_length(username) between 2 and 24
    and username !~ '[\r\n\t]'
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.rooms (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'waiting' check (status in ('waiting', 'started')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz
);

create table if not exists public.room_members (
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

create or replace function public.is_room_member(
  check_room_id uuid,
  check_user_id uuid
)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1
    from public.room_members
    where room_id = check_room_id
      and user_id = check_user_id
  );
$$;

create or replace function public.room_is_waiting(check_room_id uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1
    from public.rooms
    where id = check_room_id
      and status = 'waiting'
  );
$$;

create or replace function public.join_room(target_room_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
begin
  if current_user_id is null then
    raise exception 'Authentication is required';
  end if;

  if not exists (
    select 1
    from public.profiles
    where id = current_user_id
  ) then
    raise exception 'Profile is required';
  end if;

  if not exists (
    select 1
    from public.rooms
    where id = target_room_id
      and status = 'waiting'
  ) then
    raise exception 'Room is not accepting members';
  end if;

  insert into public.room_members (room_id, user_id)
  values (target_room_id, current_user_id)
  on conflict (room_id, user_id) do nothing;
end;
$$;

grant execute on function public.join_room(uuid) to authenticated;

-- 003_game_flow
alter table public.rooms
add column if not exists page_count integer not null default 8
check (page_count between 1 and 20);

alter table public.rooms
add column if not exists current_phase text not null default 'waiting'
check (current_phase in ('waiting', 'title', 'page', 'finished'));

alter table public.rooms
add column if not exists current_page integer not null default 0
check (current_page between 0 and 20);

create table if not exists public.novels (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  title text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (room_id, owner_id),
  check (title is null or char_length(title) between 1 and 80)
);

create table if not exists public.novel_pages (
  id uuid primary key default gen_random_uuid(),
  novel_id uuid not null references public.novels(id) on delete cascade,
  room_id uuid not null references public.rooms(id) on delete cascade,
  page_number integer not null check (page_number between 1 and 20),
  author_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (novel_id, page_number),
  unique (room_id, page_number, author_id)
);

alter table public.novels enable row level security;
alter table public.novel_pages enable row level security;

drop policy if exists "Room members can view novels"
on public.novels;

drop policy if exists "Room members can view pages"
on public.novel_pages;

create policy "Room members can view novels"
on public.novels
for select
to authenticated
using (public.is_room_member(room_id, auth.uid()));

create policy "Room members can view pages"
on public.novel_pages
for select
to authenticated
using (public.is_room_member(room_id, auth.uid()));

create or replace function public.set_room_page_count(
  target_room_id uuid,
  next_page_count integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
begin
  if current_user_id is null then
    raise exception 'Authentication is required';
  end if;

  if next_page_count < 1 or next_page_count > 20 then
    raise exception 'Page count must be between 1 and 20';
  end if;

  update public.rooms
  set page_count = next_page_count,
      updated_at = now()
  where id = target_room_id
    and owner_id = current_user_id
    and current_phase = 'waiting'
    and status = 'waiting';

  if not found then
    raise exception 'Only the owner can change page count while waiting';
  end if;
end;
$$;

create or replace function public.start_game(target_room_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  member_count integer;
begin
  if current_user_id is null then
    raise exception 'Authentication is required';
  end if;

  select count(*) into member_count
  from public.room_members
  where room_id = target_room_id;

  if member_count < 2 then
    raise exception 'At least two members are required';
  end if;

  update public.rooms
  set status = 'started',
      current_phase = 'title',
      current_page = 0,
      started_at = coalesce(started_at, now()),
      updated_at = now()
  where id = target_room_id
    and owner_id = current_user_id
    and status = 'waiting'
    and current_phase = 'waiting';

  if not found then
    raise exception 'Only the owner can start a waiting room';
  end if;

  insert into public.novels (room_id, owner_id)
  select target_room_id, user_id
  from public.room_members
  where room_id = target_room_id
  on conflict (room_id, owner_id) do nothing;
end;
$$;

create or replace function public.submit_title(
  target_room_id uuid,
  next_title text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  member_count integer;
  submitted_count integer;
begin
  if current_user_id is null then
    raise exception 'Authentication is required';
  end if;

  next_title := btrim(next_title);

  if char_length(next_title) < 1 or char_length(next_title) > 80 then
    raise exception 'Title must be between 1 and 80 characters';
  end if;

  if not public.is_room_member(target_room_id, current_user_id) then
    raise exception 'Only room members can submit';
  end if;

  if not exists (
    select 1
    from public.rooms
    where id = target_room_id
      and current_phase = 'title'
  ) then
    raise exception 'Room is not accepting titles';
  end if;

  update public.novels
  set title = next_title,
      updated_at = now()
  where room_id = target_room_id
    and owner_id = current_user_id;

  if not found then
    raise exception 'Novel was not initialized';
  end if;

  select count(*) into member_count
  from public.room_members
  where room_id = target_room_id;

  select count(*) into submitted_count
  from public.novels
  where room_id = target_room_id
    and title is not null;

  if submitted_count = member_count then
    update public.rooms
    set current_phase = 'page',
        current_page = 1,
        updated_at = now()
    where id = target_room_id;
  end if;
end;
$$;

create or replace function public.submit_page(
  target_room_id uuid,
  next_body text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  current_page_number integer;
  configured_page_count integer;
  member_count integer;
  submitted_count integer;
  writer_index integer;
  target_owner_index integer;
  target_novel_id uuid;
begin
  if current_user_id is null then
    raise exception 'Authentication is required';
  end if;

  next_body := btrim(next_body);

  if char_length(next_body) < 1 or char_length(next_body) > 4000 then
    raise exception 'Body must be between 1 and 4000 characters';
  end if;

  if not public.is_room_member(target_room_id, current_user_id) then
    raise exception 'Only room members can submit';
  end if;

  select current_page, page_count
  into current_page_number, configured_page_count
  from public.rooms
  where id = target_room_id
    and current_phase = 'page';

  if current_page_number is null then
    raise exception 'Room is not accepting pages';
  end if;

  create temporary table temp_member_order on commit drop as
  select user_id, row_number() over (order by joined_at, user_id) - 1 as member_index
  from public.room_members
  where room_id = target_room_id;

  select count(*) into member_count
  from temp_member_order;

  select member_index into writer_index
  from temp_member_order
  where user_id = current_user_id;

  target_owner_index := mod(writer_index + current_page_number, member_count);

  select n.id into target_novel_id
  from public.novels n
  join temp_member_order m on m.user_id = n.owner_id
  where n.room_id = target_room_id
    and m.member_index = target_owner_index;

  insert into public.novel_pages (
    novel_id,
    room_id,
    page_number,
    author_id,
    body
  )
  values (
    target_novel_id,
    target_room_id,
    current_page_number,
    current_user_id,
    next_body
  )
  on conflict (room_id, page_number, author_id)
  do update set body = excluded.body,
                updated_at = now();

  select count(*) into submitted_count
  from public.novel_pages
  where room_id = target_room_id
    and page_number = current_page_number;

  if submitted_count = member_count then
    if current_page_number >= configured_page_count then
      update public.rooms
      set current_phase = 'finished',
          updated_at = now()
      where id = target_room_id;
    else
      update public.rooms
      set current_page = current_page_number + 1,
          updated_at = now()
      where id = target_room_id;
    end if;
  end if;
end;
$$;

create or replace function public.get_room_game_state(target_room_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  current_user_id uuid := auth.uid();
  room_record public.rooms%rowtype;
  member_count integer;
  writer_index integer;
  target_owner_index integer;
  target_novel public.novels%rowtype;
  previous_body text;
  has_submitted boolean := false;
begin
  if current_user_id is null then
    raise exception 'Authentication is required';
  end if;

  if not public.is_room_member(target_room_id, current_user_id) then
    raise exception 'Only room members can view game state';
  end if;

  select * into room_record
  from public.rooms
  where id = target_room_id;

  create temporary table temp_member_order on commit drop as
  select
    rm.user_id,
    rm.joined_at,
    p.username,
    row_number() over (order by rm.joined_at, rm.user_id) - 1 as member_index
  from public.room_members rm
  join public.profiles p on p.id = rm.user_id
  where rm.room_id = target_room_id;

  select count(*) into member_count
  from temp_member_order;

  if room_record.current_phase = 'title' then
    select n.title is not null into has_submitted
    from public.novels n
    where n.room_id = target_room_id
      and n.owner_id = current_user_id;
  elsif room_record.current_phase = 'page' then
    select exists (
      select 1
      from public.novel_pages np
      where np.room_id = target_room_id
        and np.page_number = room_record.current_page
        and np.author_id = current_user_id
    ) into has_submitted;

    select member_index into writer_index
    from temp_member_order
    where user_id = current_user_id;

    target_owner_index := mod(writer_index + room_record.current_page, member_count);

    select n.* into target_novel
    from public.novels n
    join temp_member_order m on m.user_id = n.owner_id
    where n.room_id = target_room_id
      and m.member_index = target_owner_index;

    if room_record.current_page > 1 then
      select np.body into previous_body
      from public.novel_pages np
      where np.novel_id = target_novel.id
        and np.page_number = room_record.current_page - 1;
    end if;
  end if;

  return jsonb_build_object(
    'room', jsonb_build_object(
      'id', room_record.id,
      'ownerId', room_record.owner_id,
      'status', room_record.status,
      'pageCount', room_record.page_count,
      'currentPhase', room_record.current_phase,
      'currentPage', room_record.current_page
    ),
    'members', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'userId', m.user_id,
        'username', m.username,
        'joinedAt', m.joined_at,
        'hasSubmitted',
          case
            when room_record.current_phase = 'title' then n.title is not null
            when room_record.current_phase = 'page' then np.id is not null
            else false
          end
      ) order by m.member_index), '[]'::jsonb)
      from temp_member_order m
      left join public.novels n
        on n.room_id = target_room_id
       and n.owner_id = m.user_id
      left join public.novel_pages np
        on np.room_id = target_room_id
       and np.page_number = room_record.current_page
       and np.author_id = m.user_id
    ),
    'assignment',
      case
        when room_record.current_phase = 'page' then jsonb_build_object(
          'novelId', target_novel.id,
          'title', target_novel.title,
          'previousPage', previous_body
        )
        else null
      end,
    'hasSubmitted', has_submitted
  );
end;
$$;

grant execute on function public.set_room_page_count(uuid, integer) to authenticated;
grant execute on function public.start_game(uuid) to authenticated;
grant execute on function public.submit_title(uuid, text) to authenticated;
grant execute on function public.submit_page(uuid, text) to authenticated;
grant execute on function public.get_room_game_state(uuid) to authenticated;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'novels'
  ) then
    alter publication supabase_realtime add table public.novels;
  end if;

  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'novel_pages'
  ) then
    alter publication supabase_realtime add table public.novel_pages;
  end if;
end $$;

-- 004_fix_game_state_function
create or replace function public.get_room_game_state(target_room_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  current_user_id uuid := auth.uid();
  room_record public.rooms%rowtype;
  member_count integer;
  writer_index integer;
  target_owner_index integer;
  target_novel public.novels%rowtype;
  previous_body text;
  has_submitted boolean := false;
  members_json jsonb := '[]'::jsonb;
begin
  if current_user_id is null then
    raise exception 'Authentication is required';
  end if;

  if not public.is_room_member(target_room_id, current_user_id) then
    raise exception 'Only room members can view game state';
  end if;

  select * into room_record
  from public.rooms
  where id = target_room_id;

  select count(*) into member_count
  from public.room_members
  where room_id = target_room_id;

  if room_record.current_phase = 'title' then
    select n.title is not null into has_submitted
    from public.novels n
    where n.room_id = target_room_id
      and n.owner_id = current_user_id;
  elsif room_record.current_phase = 'page' then
    select exists (
      select 1
      from public.novel_pages np
      where np.room_id = target_room_id
        and np.page_number = room_record.current_page
        and np.author_id = current_user_id
    ) into has_submitted;

    select ordered.member_index into writer_index
    from (
      select
        rm.user_id,
        row_number() over (order by rm.joined_at, rm.user_id) - 1 as member_index
      from public.room_members rm
      where rm.room_id = target_room_id
    ) ordered
    where ordered.user_id = current_user_id;

    target_owner_index := mod(writer_index + room_record.current_page, member_count);

    select n.* into target_novel
    from public.novels n
    join (
      select
        rm.user_id,
        row_number() over (order by rm.joined_at, rm.user_id) - 1 as member_index
      from public.room_members rm
      where rm.room_id = target_room_id
    ) ordered on ordered.user_id = n.owner_id
    where n.room_id = target_room_id
      and ordered.member_index = target_owner_index;

    if room_record.current_page > 1 then
      select np.body into previous_body
      from public.novel_pages np
      where np.novel_id = target_novel.id
        and np.page_number = room_record.current_page - 1;
    end if;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'userId', member_rows.user_id,
    'username', member_rows.username,
    'joinedAt', member_rows.joined_at,
    'hasSubmitted',
      case
        when room_record.current_phase = 'title' then member_rows.title is not null
        when room_record.current_phase = 'page' then member_rows.page_id is not null
        else false
      end
  ) order by member_rows.member_index), '[]'::jsonb)
  into members_json
  from (
    select
      rm.user_id,
      rm.joined_at,
      p.username,
      row_number() over (order by rm.joined_at, rm.user_id) - 1 as member_index,
      n.title,
      np.id as page_id
    from public.room_members rm
    join public.profiles p on p.id = rm.user_id
    left join public.novels n
      on n.room_id = target_room_id
     and n.owner_id = rm.user_id
    left join public.novel_pages np
      on np.room_id = target_room_id
     and np.page_number = room_record.current_page
     and np.author_id = rm.user_id
    where rm.room_id = target_room_id
  ) member_rows;

  return jsonb_build_object(
    'room', jsonb_build_object(
      'id', room_record.id,
      'ownerId', room_record.owner_id,
      'status', room_record.status,
      'pageCount', room_record.page_count,
      'currentPhase', room_record.current_phase,
      'currentPage', room_record.current_page
    ),
    'members', members_json,
    'assignment',
      case
        when room_record.current_phase = 'page' then jsonb_build_object(
          'novelId', target_novel.id,
          'title', target_novel.title,
          'previousPage', previous_body
        )
        else null
      end,
    'hasSubmitted', has_submitted
  );
end;
$$;

grant execute on function public.get_room_game_state(uuid) to authenticated;

alter table public.profiles enable row level security;
alter table public.rooms enable row level security;
alter table public.room_members enable row level security;

drop policy if exists "Profiles are visible to signed-in users"
on public.profiles;

drop policy if exists "Users can insert their own profile"
on public.profiles;

drop policy if exists "Users can update their own profile"
on public.profiles;

create policy "Profiles are visible to signed-in users"
on public.profiles
for select
to authenticated
using (true);

create policy "Users can insert their own profile"
on public.profiles
for insert
to authenticated
with check (id = auth.uid());

create policy "Users can update their own profile"
on public.profiles
for update
to authenticated
using (id = auth.uid())
with check (id = auth.uid());

drop policy if exists "Members can view their rooms"
on public.rooms;

drop policy if exists "Users can create owned rooms"
on public.rooms;

drop policy if exists "Owners can update waiting rooms"
on public.rooms;

create policy "Members can view their rooms"
on public.rooms
for select
to authenticated
using (
  owner_id = auth.uid()
  or public.is_room_member(id, auth.uid())
);

create policy "Users can create owned rooms"
on public.rooms
for insert
to authenticated
with check (owner_id = auth.uid());

create policy "Owners can update waiting rooms"
on public.rooms
for update
to authenticated
using (owner_id = auth.uid())
with check (owner_id = auth.uid());

drop policy if exists "Room members can view each other"
on public.room_members;

drop policy if exists "Users can join waiting rooms"
on public.room_members;

create policy "Room members can view each other"
on public.room_members
for select
to authenticated
using (public.is_room_member(room_id, auth.uid()));

create policy "Users can join waiting rooms"
on public.room_members
for insert
to authenticated
with check (
  user_id = auth.uid()
  and public.room_is_waiting(room_id)
);

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'rooms'
  ) then
    alter publication supabase_realtime add table public.rooms;
  end if;

  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'room_members'
  ) then
    alter publication supabase_realtime add table public.room_members;
  end if;
end $$;

-- 002_allow_existing_members_to_reopen_started_rooms
create or replace function public.join_room(target_room_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
begin
  if current_user_id is null then
    raise exception 'Authentication is required';
  end if;

  if not exists (
    select 1
    from public.profiles
    where id = current_user_id
  ) then
    raise exception 'Profile is required';
  end if;

  if exists (
    select 1
    from public.room_members
    where room_id = target_room_id
      and user_id = current_user_id
  ) then
    return;
  end if;

  if not exists (
    select 1
    from public.rooms
    where id = target_room_id
      and status = 'waiting'
  ) then
    raise exception 'Room is not accepting members';
  end if;

  insert into public.room_members (room_id, user_id)
  values (target_room_id, current_user_id);
end;
$$;

grant execute on function public.join_room(uuid) to authenticated;
