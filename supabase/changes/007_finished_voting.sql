-- 007_finished_voting
alter table public.rooms
add column if not exists voting_enabled boolean not null default false;

create table if not exists public.novel_votes (
  room_id uuid not null references public.rooms(id) on delete cascade,
  voter_id uuid not null references public.profiles(id) on delete cascade,
  category text not null check (category in ('favorite', 'want_sequel', 'chaos')),
  novel_id uuid not null references public.novels(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (room_id, voter_id, category)
);

alter table public.novel_votes enable row level security;

drop policy if exists "Room members can view votes"
on public.novel_votes;

create policy "Room members can view votes"
on public.novel_votes
for select
to authenticated
using (public.is_room_member(room_id, auth.uid()));

create or replace function public.set_room_voting_enabled(
  target_room_id uuid,
  next_voting_enabled boolean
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

  update public.rooms
  set voting_enabled = next_voting_enabled,
      updated_at = now()
  where id = target_room_id
    and owner_id = current_user_id
    and current_phase = 'waiting'
    and status = 'waiting';

  if not found then
    raise exception 'Only the owner can change voting while waiting';
  end if;
end;
$$;

create or replace function public.submit_novel_vote(
  target_room_id uuid,
  vote_category text,
  target_novel_id uuid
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

  if vote_category not in ('favorite', 'want_sequel', 'chaos') then
    raise exception 'Unknown vote category';
  end if;

  if not public.is_room_member(target_room_id, current_user_id) then
    raise exception 'Only room members can vote';
  end if;

  if not exists (
    select 1
    from public.rooms
    where id = target_room_id
      and current_phase = 'finished'
      and voting_enabled = true
  ) then
    raise exception 'Room is not accepting votes';
  end if;

  if not exists (
    select 1
    from public.novels
    where id = target_novel_id
      and room_id = target_room_id
  ) then
    raise exception 'Novel does not belong to this room';
  end if;

  insert into public.novel_votes (
    room_id,
    voter_id,
    category,
    novel_id
  )
  values (
    target_room_id,
    current_user_id,
    vote_category,
    target_novel_id
  )
  on conflict (room_id, voter_id, category)
  do update set novel_id = excluded.novel_id,
                updated_at = now();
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
  previous_body_format text;
  previous_body_rich jsonb;
  has_submitted boolean := false;
  own_title text;
  own_page_body text;
  own_page_body_format text;
  own_page_body_rich jsonb;
  members_json jsonb := '[]'::jsonb;
  results_json jsonb := '[]'::jsonb;
  own_votes_json jsonb := '{}'::jsonb;
  vote_results_json jsonb := '{}'::jsonb;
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

    select np.body, np.body_format, np.body_rich
    into own_page_body, own_page_body_format, own_page_body_rich
    from public.novel_pages np
    where np.room_id = target_room_id
      and np.page_number = room_record.current_page
      and np.author_id = current_user_id;

    if room_record.current_page > 1 then
      select np.body, np.body_format, np.body_rich
      into previous_body, previous_body_format, previous_body_rich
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
            'bodyFormat', np.body_format,
            'bodyRich', np.body_rich,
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

    select coalesce(jsonb_object_agg(category, novel_id), '{}'::jsonb)
    into own_votes_json
    from public.novel_votes
    where room_id = target_room_id
      and voter_id = current_user_id;

    select coalesce(jsonb_object_agg(category_rows.category, category_rows.votes), '{}'::jsonb)
    into vote_results_json
    from (
      select
        counted.category,
        jsonb_agg(jsonb_build_object(
          'novelId', counted.novel_id,
          'voteCount', counted.vote_count
        ) order by counted.vote_count desc, counted.novel_id) as votes
      from (
        select
          nv.category,
          nv.novel_id,
          count(*) as vote_count
        from public.novel_votes nv
        where nv.room_id = target_room_id
        group by nv.category, nv.novel_id
      ) counted
      group by counted.category
    ) category_rows;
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
      'assignmentMode', room_record.assignment_mode,
      'writingMode', room_record.writing_mode,
      'votingEnabled', room_record.voting_enabled
    ),
    'members', members_json,
    'assignment',
      case
        when room_record.current_phase = 'page' then jsonb_build_object(
          'novelId', target_novel.id,
          'title', target_novel.title,
          'previousPage', previous_body,
          'previousPageFormat', coalesce(previous_body_format, 'standard'),
          'previousPageRichContent', previous_body_rich
        )
        else null
      end,
    'hasSubmitted', has_submitted,
    'ownTitle', own_title,
    'ownPageBody', own_page_body,
    'ownPageBodyFormat', coalesce(own_page_body_format, 'standard'),
    'ownPageRichContent', own_page_body_rich,
    'results', results_json,
    'ownVotes', own_votes_json,
    'voteResults', vote_results_json
  );
end;
$$;

grant execute on function public.set_room_voting_enabled(uuid, boolean) to authenticated;
grant execute on function public.submit_novel_vote(uuid, text, uuid) to authenticated;
grant execute on function public.get_room_game_state(uuid) to authenticated;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'novel_votes'
  ) then
    alter publication supabase_realtime add table public.novel_votes;
  end if;
end $$;
