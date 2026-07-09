-- 005_random_assignments
alter table public.rooms
add column if not exists assignment_mode text not null default 'fixed'
check (assignment_mode in ('fixed', 'random'));

create table if not exists public.novel_page_assignments (
  room_id uuid not null references public.rooms(id) on delete cascade,
  page_number integer not null check (page_number between 1 and 20),
  author_id uuid not null references public.profiles(id) on delete cascade,
  novel_id uuid not null references public.novels(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (room_id, page_number, author_id),
  unique (room_id, page_number, novel_id)
);

alter table public.novel_page_assignments enable row level security;

drop policy if exists "Room members can view assignments"
on public.novel_page_assignments;

create policy "Room members can view assignments"
on public.novel_page_assignments
for select
to authenticated
using (public.is_room_member(room_id, auth.uid()));

create or replace function public.set_room_assignment_mode(
  target_room_id uuid,
  next_assignment_mode text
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

  if next_assignment_mode not in ('fixed', 'random') then
    raise exception 'Assignment mode must be fixed or random';
  end if;

  update public.rooms
  set assignment_mode = next_assignment_mode,
      updated_at = now()
  where id = target_room_id
    and owner_id = current_user_id
    and current_phase = 'waiting'
    and status = 'waiting';

  if not found then
    raise exception 'Only the owner can change assignment mode while waiting';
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
  configured_page_count integer;
  configured_assignment_mode text;
  page_number_value integer;
  attempt_number integer;
  author_record record;
  candidate_novel_id uuid;
  page_failed boolean;
  page_done boolean;
begin
  if current_user_id is null then
    raise exception 'Authentication is required';
  end if;

  select
    count(*),
    max(r.page_count),
    max(r.assignment_mode)
  into member_count, configured_page_count, configured_assignment_mode
  from public.rooms r
  join public.room_members rm on rm.room_id = r.id
  where r.id = target_room_id;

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

  delete from public.novel_page_assignments
  where room_id = target_room_id;

  drop table if exists temp_room_member_order;
  create temporary table temp_room_member_order on commit drop as
  select
    rm.user_id,
    row_number() over (order by rm.joined_at, rm.user_id) - 1 as member_index
  from public.room_members rm
  where rm.room_id = target_room_id;

  if configured_assignment_mode = 'fixed' then
    insert into public.novel_page_assignments (
      room_id,
      page_number,
      author_id,
      novel_id
    )
    select
      target_room_id,
      pages.page_number,
      author_order.user_id,
      n.id
    from generate_series(1, configured_page_count) as pages(page_number)
    join temp_room_member_order author_order on true
    join temp_room_member_order owner_order
      on owner_order.member_index =
        mod(author_order.member_index + pages.page_number, member_count)
    join public.novels n
      on n.room_id = target_room_id
     and n.owner_id = owner_order.user_id;

    return;
  end if;

  for page_number_value in 1..configured_page_count loop
    page_done := false;

    for attempt_number in 1..50 loop
      page_failed := false;

      delete from public.novel_page_assignments
      where room_id = target_room_id
        and page_number = page_number_value;

      for author_record in
        select author_order.user_id
        from temp_room_member_order author_order
        order by (
          select count(*)
          from temp_room_member_order owner_order
          join public.novels n
            on n.room_id = target_room_id
           and n.owner_id = owner_order.user_id
          where (page_number_value > 1 or owner_order.user_id <> author_order.user_id)
            and not exists (
              select 1
              from public.novel_page_assignments used_assignment
              where used_assignment.room_id = target_room_id
                and used_assignment.page_number = page_number_value
                and used_assignment.novel_id = n.id
            )
            and (
              page_number_value = 1
              or not exists (
                select 1
                from public.novel_page_assignments previous_assignment
                where previous_assignment.room_id = target_room_id
                  and previous_assignment.page_number = page_number_value - 1
                  and previous_assignment.novel_id = n.id
                  and previous_assignment.author_id = author_order.user_id
              )
            )
        ),
        random()
      loop
        candidate_novel_id := null;

        select n.id into candidate_novel_id
        from temp_room_member_order owner_order
        join public.novels n
          on n.room_id = target_room_id
         and n.owner_id = owner_order.user_id
        where (page_number_value > 1 or owner_order.user_id <> author_record.user_id)
          and not exists (
            select 1
            from public.novel_page_assignments used_assignment
            where used_assignment.room_id = target_room_id
              and used_assignment.page_number = page_number_value
              and used_assignment.novel_id = n.id
          )
          and (
            page_number_value = 1
            or not exists (
              select 1
              from public.novel_page_assignments previous_assignment
              where previous_assignment.room_id = target_room_id
                and previous_assignment.page_number = page_number_value - 1
                and previous_assignment.novel_id = n.id
                and previous_assignment.author_id = author_record.user_id
            )
          )
        order by
          case
            when exists (
              select 1
              from public.novel_page_assignments previous_write
              where previous_write.room_id = target_room_id
                and previous_write.author_id = author_record.user_id
                and previous_write.novel_id = n.id
            )
            then 1
            else 0
          end,
          random()
        limit 1;

        if candidate_novel_id is null then
          page_failed := true;
          exit;
        end if;

        insert into public.novel_page_assignments (
          room_id,
          page_number,
          author_id,
          novel_id
        )
        values (
          target_room_id,
          page_number_value,
          author_record.user_id,
          candidate_novel_id
        );
      end loop;

      if not page_failed
        and (
          select count(*)
          from public.novel_page_assignments
          where room_id = target_room_id
            and page_number = page_number_value
        ) = member_count
      then
        page_done := true;
        exit;
      end if;
    end loop;

    if not page_done then
      raise exception 'Could not generate random assignments. Please try starting again.';
    end if;
  end loop;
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

  select novel_id into target_novel_id
  from public.novel_page_assignments
  where room_id = target_room_id
    and page_number = current_page_number
    and author_id = current_user_id;

  if target_novel_id is null then
    raise exception 'Page assignment was not initialized';
  end if;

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

  select count(*) into member_count
  from public.room_members
  where room_id = target_room_id;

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

    select n.* into target_novel
    from public.novel_page_assignments npa
    join public.novels n on n.id = npa.novel_id
    where npa.room_id = target_room_id
      and npa.page_number = room_record.current_page
      and npa.author_id = current_user_id;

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
      'phaseStartedAt', room_record.phase_started_at,
      'assignmentMode', room_record.assignment_mode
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

grant execute on function public.set_room_assignment_mode(uuid, text) to authenticated;
grant execute on function public.start_game(uuid) to authenticated;
grant execute on function public.submit_page(uuid, text) to authenticated;
grant execute on function public.get_room_game_state(uuid) to authenticated;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'novel_page_assignments'
  ) then
    alter publication supabase_realtime add table public.novel_page_assignments;
  end if;
end $$;
