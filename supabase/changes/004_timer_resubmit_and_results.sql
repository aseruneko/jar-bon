-- 004_timer_resubmit_and_results
alter table public.rooms
add column if not exists writing_timer_minutes integer
check (
  writing_timer_minutes is null
  or writing_timer_minutes between 1 and 60
);

alter table public.rooms
add column if not exists phase_started_at timestamptz;

create or replace function public.set_room_writing_timer(
  target_room_id uuid,
  next_timer_minutes integer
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

  if next_timer_minutes is not null
    and (next_timer_minutes < 1 or next_timer_minutes > 60)
  then
    raise exception 'Timer must be empty or between 1 and 60 minutes';
  end if;

  update public.rooms
  set writing_timer_minutes = next_timer_minutes,
      updated_at = now()
  where id = target_room_id
    and owner_id = current_user_id
    and current_phase = 'waiting'
    and status = 'waiting';

  if not found then
    raise exception 'Only the owner can change timer while waiting';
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
      phase_started_at = now(),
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
        phase_started_at = now(),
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

  select ordered.member_index into writer_index
  from (
    select
      rm.user_id,
      row_number() over (order by rm.joined_at, rm.user_id) - 1 as member_index
    from public.room_members rm
    where rm.room_id = target_room_id
  ) ordered
  where ordered.user_id = current_user_id;

  select count(*) into member_count
  from public.room_members
  where room_id = target_room_id;

  target_owner_index := mod(writer_index + current_page_number, member_count);

  select n.id into target_novel_id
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
          phase_started_at = now(),
          updated_at = now()
      where id = target_room_id;
    else
      update public.rooms
      set current_page = current_page_number + 1,
          phase_started_at = now(),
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
  own_title text;
  own_page_body text;
  members_json jsonb := '[]'::jsonb;
  results_json jsonb := '[]'::jsonb;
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

  select n.title into own_title
  from public.novels n
  where n.room_id = target_room_id
    and n.owner_id = current_user_id;

  if room_record.current_phase = 'title' then
    has_submitted := own_title is not null;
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

    select np.body into own_page_body
    from public.novel_pages np
    where np.room_id = target_room_id
      and np.page_number = room_record.current_page
      and np.author_id = current_user_id;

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

  if room_record.current_phase = 'finished' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'novelId', novel_rows.id,
      'title', novel_rows.title,
      'ownerUsername', novel_rows.owner_username,
      'pages', novel_rows.pages
    ) order by novel_rows.owner_index), '[]'::jsonb)
    into results_json
    from (
      select
        n.id,
        n.title,
        p.username as owner_username,
        ordered.member_index as owner_index,
        (
          select coalesce(jsonb_agg(jsonb_build_object(
            'pageNumber', np.page_number,
            'body', np.body,
            'authorUsername', author_profile.username
          ) order by np.page_number), '[]'::jsonb)
          from public.novel_pages np
          join public.profiles author_profile on author_profile.id = np.author_id
          where np.novel_id = n.id
        ) as pages
      from public.novels n
      join public.profiles p on p.id = n.owner_id
      join (
        select
          rm.user_id,
          row_number() over (order by rm.joined_at, rm.user_id) - 1 as member_index
        from public.room_members rm
        where rm.room_id = target_room_id
      ) ordered on ordered.user_id = n.owner_id
      where n.room_id = target_room_id
    ) novel_rows;
  end if;

  return jsonb_build_object(
    'room', jsonb_build_object(
      'id', room_record.id,
      'ownerId', room_record.owner_id,
      'status', room_record.status,
      'pageCount', room_record.page_count,
      'currentPhase', room_record.current_phase,
      'currentPage', room_record.current_page,
      'timerMinutes', room_record.writing_timer_minutes,
      'phaseStartedAt', room_record.phase_started_at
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
    'hasSubmitted', has_submitted,
    'ownTitle', own_title,
    'ownPageBody', own_page_body,
    'results', results_json
  );
end;
$$;

grant execute on function public.set_room_writing_timer(uuid, integer) to authenticated;
grant execute on function public.start_game(uuid) to authenticated;
grant execute on function public.submit_title(uuid, text) to authenticated;
grant execute on function public.submit_page(uuid, text) to authenticated;
grant execute on function public.get_room_game_state(uuid) to authenticated;
