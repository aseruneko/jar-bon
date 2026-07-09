-- 009_ai_reviews
create table if not exists public.novel_ai_reviews (
  room_id uuid not null references public.rooms(id) on delete cascade,
  novel_id uuid not null references public.novels(id) on delete cascade,
  requested_by uuid not null references public.profiles(id) on delete cascade,
  review_text text not null check (char_length(review_text) between 1 and 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (room_id, novel_id)
);

alter table public.novel_ai_reviews enable row level security;

drop policy if exists "Room members can view AI reviews"
on public.novel_ai_reviews;

create policy "Room members can view AI reviews"
on public.novel_ai_reviews
for select
to authenticated
using (public.is_room_member(room_id, auth.uid()));

create or replace function public.save_novel_ai_review(
  target_room_id uuid,
  target_novel_id uuid,
  next_review_text text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  saved_review public.novel_ai_reviews%rowtype;
begin
  if current_user_id is null then
    raise exception 'Authentication is required';
  end if;

  next_review_text := btrim(next_review_text);

  if char_length(next_review_text) < 1 or char_length(next_review_text) > 2000 then
    raise exception 'Review must be between 1 and 2000 characters';
  end if;

  if not public.is_room_member(target_room_id, current_user_id) then
    raise exception 'Only room members can save AI reviews';
  end if;

  if not exists (
    select 1
    from public.rooms
    where id = target_room_id
      and current_phase = 'finished'
  ) then
    raise exception 'Room is not finished';
  end if;

  if not exists (
    select 1
    from public.novels
    where id = target_novel_id
      and room_id = target_room_id
  ) then
    raise exception 'Novel does not belong to this room';
  end if;

  insert into public.novel_ai_reviews (
    room_id,
    novel_id,
    requested_by,
    review_text
  )
  values (
    target_room_id,
    target_novel_id,
    current_user_id,
    next_review_text
  )
  on conflict (room_id, novel_id)
  do nothing;

  select * into saved_review
  from public.novel_ai_reviews
  where room_id = target_room_id
    and novel_id = target_novel_id;

  return jsonb_build_object(
    'reviewText', saved_review.review_text,
    'createdAt', saved_review.created_at
  );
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
  nudges_json jsonb := '[]'::jsonb;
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

  if room_record.current_phase in ('title', 'page') then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', pn.id,
      'message', pn.message,
      'createdAt', pn.created_at
    ) order by pn.created_at), '[]'::jsonb)
    into nudges_json
    from public.progress_nudges pn
    where pn.room_id = target_room_id
      and pn.target_user_id = current_user_id
      and pn.phase = room_record.current_phase
      and pn.page_number = case
        when room_record.current_phase = 'page' then room_record.current_page
        else 0
      end;
  end if;

  if room_record.current_phase = 'finished' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'novelId', novel_rows.id,
      'title', novel_rows.title,
      'ownerUsername', novel_rows.owner_username,
      'pages', novel_rows.pages,
      'aiReview', novel_rows.ai_review
    ) order by novel_rows.owner_index), '[]'::jsonb)
    into results_json
    from (
      select
        n.id,
        n.title,
        p.username as owner_username,
        ordered.member_index as owner_index,
        case
          when nar.review_text is not null then jsonb_build_object(
            'reviewText', nar.review_text,
            'createdAt', nar.created_at
          )
          else null
        end as ai_review,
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
      left join public.novel_ai_reviews nar
        on nar.room_id = target_room_id
       and nar.novel_id = n.id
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
    'voteResults', vote_results_json,
    'nudges', nudges_json
  );
end;
$$;

grant execute on function public.save_novel_ai_review(uuid, uuid, text) to authenticated;
grant execute on function public.get_room_game_state(uuid) to authenticated;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'novel_ai_reviews'
  ) then
    alter publication supabase_realtime add table public.novel_ai_reviews;
  end if;
end $$;
