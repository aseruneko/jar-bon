-- 015_ai_participants
create table if not exists public.room_ai_participants (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  slot integer not null check (slot between 1 and 4),
  display_name text not null check (char_length(display_name) between 1 and 24),
  joined_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (room_id, slot)
);

alter table public.room_ai_participants enable row level security;

drop policy if exists "Room members can view AI participants"
on public.room_ai_participants;

create policy "Room members can view AI participants"
on public.room_ai_participants
for select
to authenticated
using (public.is_room_member(room_id, auth.uid()));

alter table public.novels
alter column owner_id drop not null;

alter table public.novels
add column if not exists ai_owner_id uuid references public.room_ai_participants(id) on delete cascade;

alter table public.novels
drop constraint if exists novels_one_owner;

alter table public.novels
add constraint novels_one_owner
check ((owner_id is not null) <> (ai_owner_id is not null));

alter table public.novels
drop constraint if exists novels_room_ai_owner_unique;

alter table public.novels
add constraint novels_room_ai_owner_unique unique (room_id, ai_owner_id);

alter table public.novel_pages
alter column author_id drop not null;

alter table public.novel_pages
add column if not exists ai_author_id uuid references public.room_ai_participants(id) on delete cascade;

alter table public.novel_pages
drop constraint if exists novel_pages_one_author;

alter table public.novel_pages
add constraint novel_pages_one_author
check ((author_id is not null) <> (ai_author_id is not null));

alter table public.novel_pages
drop constraint if exists novel_pages_room_page_ai_author_unique;

alter table public.novel_pages
add constraint novel_pages_room_page_ai_author_unique unique (
  room_id,
  page_number,
  ai_author_id
);

alter table public.novel_page_assignments
drop constraint if exists novel_page_assignments_pkey;

alter table public.novel_page_assignments
alter column author_id drop not null;

alter table public.novel_page_assignments
add column if not exists ai_author_id uuid references public.room_ai_participants(id) on delete cascade;

alter table public.novel_page_assignments
drop constraint if exists novel_page_assignments_one_author;

alter table public.novel_page_assignments
add constraint novel_page_assignments_one_author
check ((author_id is not null) <> (ai_author_id is not null));

alter table public.novel_page_assignments
drop constraint if exists novel_page_assignments_room_page_author_unique;

alter table public.novel_page_assignments
add constraint novel_page_assignments_room_page_author_unique unique (
  room_id,
  page_number,
  author_id
);

alter table public.novel_page_assignments
drop constraint if exists novel_page_assignments_room_page_ai_author_unique;

alter table public.novel_page_assignments
add constraint novel_page_assignments_room_page_ai_author_unique unique (
  room_id,
  page_number,
  ai_author_id
);

create or replace function public.set_room_ai_participant_count(
  target_room_id uuid,
  next_ai_participant_count integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  slot_value integer;
begin
  if current_user_id is null then
    raise exception 'Authentication is required';
  end if;

  if next_ai_participant_count < 0 or next_ai_participant_count > 4 then
    raise exception 'AI participant count must be between 0 and 4';
  end if;

  if not exists (
    select 1
    from public.rooms
    where id = target_room_id
      and owner_id = current_user_id
      and current_phase = 'waiting'
      and status = 'waiting'
  ) then
    raise exception 'Only the owner can change AI participants while waiting';
  end if;

  delete from public.room_ai_participants
  where room_id = target_room_id
    and slot > next_ai_participant_count;

  for slot_value in 1..next_ai_participant_count loop
    insert into public.room_ai_participants (
      room_id,
      slot,
      display_name
    )
    values (
      target_room_id,
      slot_value,
      'AI書き手' || slot_value::text
    )
    on conflict (room_id, slot)
    do update set display_name = excluded.display_name,
                  updated_at = now();
  end loop;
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
  participant_count integer;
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

  select page_count, assignment_mode
  into configured_page_count, configured_assignment_mode
  from public.rooms
  where id = target_room_id;

  drop table if exists temp_room_participant_order;
  create temporary table temp_room_participant_order on commit drop as
  select
    rm.user_id,
    null::uuid as ai_participant_id,
    row_number() over (order by rm.joined_at, rm.user_id) - 1 as participant_index
  from public.room_members rm
  where rm.room_id = target_room_id
  union all
  select
    null::uuid as user_id,
    rai.id as ai_participant_id,
    (
      select count(*)
      from public.room_members rm_count
      where rm_count.room_id = target_room_id
    ) + row_number() over (order by rai.slot, rai.id) - 1 as participant_index
  from public.room_ai_participants rai
  where rai.room_id = target_room_id;

  select count(*) into participant_count
  from temp_room_participant_order;

  if participant_count < 2 then
    raise exception 'At least two participants are required';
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
  from temp_room_participant_order
  where user_id is not null
  on conflict (room_id, owner_id) do nothing;

  insert into public.novels (room_id, ai_owner_id)
  select target_room_id, ai_participant_id
  from temp_room_participant_order
  where ai_participant_id is not null
  on conflict (room_id, ai_owner_id) do nothing;

  delete from public.novel_page_assignments
  where room_id = target_room_id;

  if configured_assignment_mode = 'fixed' then
    insert into public.novel_page_assignments (
      room_id,
      page_number,
      author_id,
      ai_author_id,
      novel_id
    )
    select
      target_room_id,
      pages.page_number,
      author_order.user_id,
      author_order.ai_participant_id,
      n.id
    from generate_series(1, configured_page_count) as pages(page_number)
    join temp_room_participant_order author_order on true
    join temp_room_participant_order owner_order
      on owner_order.participant_index =
        mod(author_order.participant_index + pages.page_number, participant_count)
    join public.novels n
      on n.room_id = target_room_id
     and (
       n.owner_id = owner_order.user_id
       or n.ai_owner_id = owner_order.ai_participant_id
     );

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
        select author_order.user_id, author_order.ai_participant_id
        from temp_room_participant_order author_order
        order by (
          select count(*)
          from temp_room_participant_order owner_order
          join public.novels n
            on n.room_id = target_room_id
           and (
             n.owner_id = owner_order.user_id
             or n.ai_owner_id = owner_order.ai_participant_id
           )
          where (
              page_number_value > 1
              or owner_order.user_id is distinct from author_order.user_id
              or owner_order.ai_participant_id is distinct from author_order.ai_participant_id
            )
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
                  and previous_assignment.author_id is not distinct from author_order.user_id
                  and previous_assignment.ai_author_id is not distinct from author_order.ai_participant_id
              )
            )
        ),
        random()
      loop
        candidate_novel_id := null;

        select n.id into candidate_novel_id
        from temp_room_participant_order owner_order
        join public.novels n
          on n.room_id = target_room_id
         and (
           n.owner_id = owner_order.user_id
           or n.ai_owner_id = owner_order.ai_participant_id
         )
        where (
            page_number_value > 1
            or owner_order.user_id is distinct from author_record.user_id
            or owner_order.ai_participant_id is distinct from author_record.ai_participant_id
          )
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
                and previous_assignment.author_id is not distinct from author_record.user_id
                and previous_assignment.ai_author_id is not distinct from author_record.ai_participant_id
            )
          )
        order by
          case
            when exists (
              select 1
              from public.novel_page_assignments previous_write
              where previous_write.room_id = target_room_id
                and previous_write.novel_id = n.id
                and previous_write.author_id is not distinct from author_record.user_id
                and previous_write.ai_author_id is not distinct from author_record.ai_participant_id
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
          ai_author_id,
          novel_id
        )
        values (
          target_room_id,
          page_number_value,
          author_record.user_id,
          author_record.ai_participant_id,
          candidate_novel_id
        );
      end loop;

      if not page_failed
        and (
          select count(*)
          from public.novel_page_assignments
          where room_id = target_room_id
            and page_number = page_number_value
        ) = participant_count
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
  participant_count integer;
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

  select
    (select count(*) from public.room_members where room_id = target_room_id)
    + (select count(*) from public.room_ai_participants where room_id = target_room_id)
  into participant_count;

  select count(*) into submitted_count
  from public.novels
  where room_id = target_room_id
    and title is not null;

  if submitted_count = participant_count then
    update public.rooms
    set current_phase = 'page',
        current_page = 1,
        phase_started_at = now(),
        updated_at = now()
    where id = target_room_id;
  end if;
end;
$$;

create or replace function public.submit_ai_title(
  target_room_id uuid,
  target_ai_participant_id uuid,
  next_title text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  participant_count integer;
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
    raise exception 'Only room members can submit AI writing';
  end if;

  if not exists (
    select 1
    from public.room_ai_participants
    where id = target_ai_participant_id
      and room_id = target_room_id
  ) then
    raise exception 'AI participant does not belong to this room';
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
    and ai_owner_id = target_ai_participant_id
    and title is null;

  select
    (select count(*) from public.room_members where room_id = target_room_id)
    + (select count(*) from public.room_ai_participants where room_id = target_room_id)
  into participant_count;

  select count(*) into submitted_count
  from public.novels
  where room_id = target_room_id
    and title is not null;

  if submitted_count = participant_count then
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
  configured_writing_mode text;
  participant_count integer;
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

  select current_page, page_count, writing_mode
  into current_page_number, configured_page_count, configured_writing_mode
  from public.rooms
  where id = target_room_id
    and current_phase = 'page';

  if current_page_number is null then
    raise exception 'Room is not accepting pages';
  end if;

  if configured_writing_mode <> 'standard' then
    raise exception 'Room is accepting rich text pages';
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
    ai_author_id,
    body,
    body_format,
    body_rich
  )
  values (
    target_novel_id,
    target_room_id,
    current_page_number,
    current_user_id,
    null,
    next_body,
    'standard',
    null
  )
  on conflict (room_id, page_number, author_id)
  do update set body = excluded.body,
                body_format = 'standard',
                body_rich = null,
                updated_at = now();

  select
    (select count(*) from public.room_members where room_id = target_room_id)
    + (select count(*) from public.room_ai_participants where room_id = target_room_id)
  into participant_count;

  select count(*) into submitted_count
  from public.novel_pages
  where room_id = target_room_id
    and page_number = current_page_number;

  if submitted_count = participant_count then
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

create or replace function public.submit_rich_page(
  target_room_id uuid,
  next_body text,
  next_body_rich jsonb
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
  configured_writing_mode text;
  participant_count integer;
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

  if next_body_rich is null or jsonb_typeof(next_body_rich) <> 'object' then
    raise exception 'Rich body must be a JSON object';
  end if;

  if not public.is_room_member(target_room_id, current_user_id) then
    raise exception 'Only room members can submit';
  end if;

  select current_page, page_count, writing_mode
  into current_page_number, configured_page_count, configured_writing_mode
  from public.rooms
  where id = target_room_id
    and current_phase = 'page';

  if current_page_number is null then
    raise exception 'Room is not accepting pages';
  end if;

  if configured_writing_mode <> 'rich' then
    raise exception 'Room is accepting standard text pages';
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
    ai_author_id,
    body,
    body_format,
    body_rich
  )
  values (
    target_novel_id,
    target_room_id,
    current_page_number,
    current_user_id,
    null,
    next_body,
    'rich',
    next_body_rich
  )
  on conflict (room_id, page_number, author_id)
  do update set body = excluded.body,
                body_format = 'rich',
                body_rich = excluded.body_rich,
                updated_at = now();

  select
    (select count(*) from public.room_members where room_id = target_room_id)
    + (select count(*) from public.room_ai_participants where room_id = target_room_id)
  into participant_count;

  select count(*) into submitted_count
  from public.novel_pages
  where room_id = target_room_id
    and page_number = current_page_number;

  if submitted_count = participant_count then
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

create or replace function public.submit_ai_page(
  target_room_id uuid,
  target_ai_participant_id uuid,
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
  participant_count integer;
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
    raise exception 'Only room members can submit AI writing';
  end if;

  if not exists (
    select 1
    from public.room_ai_participants
    where id = target_ai_participant_id
      and room_id = target_room_id
  ) then
    raise exception 'AI participant does not belong to this room';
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
    and ai_author_id = target_ai_participant_id;

  if target_novel_id is null then
    raise exception 'Page assignment was not initialized';
  end if;

  insert into public.novel_pages (
    novel_id,
    room_id,
    page_number,
    author_id,
    ai_author_id,
    body,
    body_format,
    body_rich
  )
  values (
    target_novel_id,
    target_room_id,
    current_page_number,
    null,
    target_ai_participant_id,
    next_body,
    'standard',
    null
  )
  on conflict (room_id, page_number, ai_author_id)
  do nothing;

  select
    (select count(*) from public.room_members where room_id = target_room_id)
    + (select count(*) from public.room_ai_participants where room_id = target_room_id)
  into participant_count;

  select count(*) into submitted_count
  from public.novel_pages
  where room_id = target_room_id
    and page_number = current_page_number;

  if submitted_count = participant_count then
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

grant execute on function public.set_room_ai_participant_count(uuid, integer) to authenticated;
grant execute on function public.start_game(uuid) to authenticated;
grant execute on function public.submit_title(uuid, text) to authenticated;
grant execute on function public.submit_page(uuid, text) to authenticated;
grant execute on function public.submit_rich_page(uuid, text, jsonb) to authenticated;
grant execute on function public.submit_ai_title(uuid, uuid, text) to authenticated;
grant execute on function public.submit_ai_page(uuid, uuid, text) to authenticated;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'room_ai_participants'
  ) then
    alter publication supabase_realtime add table public.room_ai_participants;
  end if;
end $$;

create or replace function public.get_public_finished_room(target_room_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  room_record public.rooms%rowtype;
  results_json jsonb := '[]'::jsonb;
begin
  select * into room_record
  from public.rooms
  where id = target_room_id
    and current_phase = 'finished'
    and is_public = true;

  if room_record.id is null then
    raise exception 'Published room was not found';
  end if;

  drop table if exists temp_public_participant_order;
  create temporary table temp_public_participant_order on commit drop as
  select
    rm.user_id,
    null::uuid as ai_participant_id,
    p.username,
    false as is_ai,
    row_number() over (order by rm.joined_at, rm.user_id) - 1 as participant_index
  from public.room_members rm
  join public.profiles p on p.id = rm.user_id
  where rm.room_id = target_room_id
  union all
  select
    null::uuid as user_id,
    rai.id as ai_participant_id,
    rai.display_name as username,
    true as is_ai,
    (
      select count(*)
      from public.room_members rm_count
      where rm_count.room_id = target_room_id
    ) + row_number() over (order by rai.slot, rai.id) - 1 as participant_index
  from public.room_ai_participants rai
  where rai.room_id = target_room_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'novelId', novel_rows.id,
    'title', novel_rows.title,
    'ownerUsername', novel_rows.owner_username,
    'pages', novel_rows.pages,
    'aiReview', novel_rows.ai_review,
    'aiIllustration', novel_rows.ai_illustration
  ) order by novel_rows.owner_index), '[]'::jsonb)
  into results_json
  from (
    select
      n.id,
      n.title,
      owner_order.username as owner_username,
      owner_order.participant_index as owner_index,
      case
        when nar.review_text is not null then jsonb_build_object(
          'reviewText', nar.review_text,
          'createdAt', nar.created_at
        )
        else null
      end as ai_review,
      case
        when nai.image_base64 is not null then jsonb_build_object(
          'imageBase64', nai.image_base64,
          'mimeType', nai.mime_type,
          'promptText', nai.prompt_text,
          'createdAt', nai.created_at
        )
        else null
      end as ai_illustration,
      (
        select coalesce(jsonb_agg(jsonb_build_object(
          'pageNumber', np.page_number,
          'body', np.body,
          'bodyFormat', np.body_format,
          'bodyRich', np.body_rich,
          'authorUsername', author_order.username
        ) order by np.page_number), '[]'::jsonb)
        from public.novel_pages np
        join temp_public_participant_order author_order
          on author_order.user_id is not distinct from np.author_id
         and author_order.ai_participant_id is not distinct from np.ai_author_id
        where np.novel_id = n.id
      ) as pages
    from public.novels n
    join temp_public_participant_order owner_order
      on owner_order.user_id is not distinct from n.owner_id
     and owner_order.ai_participant_id is not distinct from n.ai_owner_id
    left join public.novel_ai_reviews nar
      on nar.room_id = target_room_id
     and nar.novel_id = n.id
    left join public.novel_ai_illustrations nai
      on nai.room_id = target_room_id
     and nai.novel_id = n.id
    where n.room_id = target_room_id
  ) novel_rows;

  return jsonb_build_object(
    'room', jsonb_build_object(
      'id', room_record.id,
      'currentPhase', room_record.current_phase,
      'isPublic', room_record.is_public
    ),
    'results', results_json
  );
end;
$$;

create or replace function public.list_public_finished_rooms()
returns jsonb
language sql
security definer
set search_path = public
stable
as $$
  with participant_order as (
    select
      rm.room_id,
      rm.user_id,
      null::uuid as ai_participant_id,
      p.username,
      row_number() over (
        partition by rm.room_id
        order by rm.joined_at, rm.user_id
      ) - 1 as participant_index
    from public.room_members rm
    join public.profiles p on p.id = rm.user_id
    union all
    select
      rai.room_id,
      null::uuid as user_id,
      rai.id as ai_participant_id,
      rai.display_name as username,
      human_counts.human_count + row_number() over (
        partition by rai.room_id
        order by rai.slot, rai.id
      ) - 1 as participant_index
    from public.room_ai_participants rai
    join (
      select room_id, count(*) as human_count
      from public.room_members
      group by room_id
    ) human_counts on human_counts.room_id = rai.room_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'roomId', room_rows.id,
    'createdAt', room_rows.created_at,
    'publishedAt', room_rows.updated_at,
    'novelCount', room_rows.novel_count,
    'novels', room_rows.novels
  ) order by room_rows.updated_at desc, room_rows.id), '[]'::jsonb)
  from (
    select
      r.id,
      r.created_at,
      r.updated_at,
      count(n.id) as novel_count,
      coalesce(jsonb_agg(jsonb_build_object(
        'title', n.title,
        'ownerUsername', po.username
      ) order by po.participant_index), '[]'::jsonb) as novels
    from public.rooms r
    join public.novels n on n.room_id = r.id
    join participant_order po
      on po.room_id = r.id
     and po.user_id is not distinct from n.owner_id
     and po.ai_participant_id is not distinct from n.ai_owner_id
    where r.current_phase = 'finished'
      and r.is_public = true
    group by r.id, r.created_at, r.updated_at
  ) room_rows;
$$;

create or replace function public.get_room_game_state(target_room_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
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

  drop table if exists temp_game_participant_order;
  create temporary table temp_game_participant_order on commit drop as
  select
    rm.user_id,
    null::uuid as ai_participant_id,
    p.username,
    false as is_ai,
    rm.joined_at,
    row_number() over (order by rm.joined_at, rm.user_id) - 1 as participant_index
  from public.room_members rm
  join public.profiles p on p.id = rm.user_id
  where rm.room_id = target_room_id
  union all
  select
    null::uuid as user_id,
    rai.id as ai_participant_id,
    rai.display_name as username,
    true as is_ai,
    rai.joined_at,
    (
      select count(*)
      from public.room_members rm_count
      where rm_count.room_id = target_room_id
    ) + row_number() over (order by rai.slot, rai.id) - 1 as participant_index
  from public.room_ai_participants rai
  where rai.room_id = target_room_id;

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
    'userId', coalesce(member_rows.user_id::text, member_rows.ai_participant_id::text),
    'aiParticipantId', member_rows.ai_participant_id,
    'username', member_rows.username,
    'joinedAt', member_rows.joined_at,
    'isAi', member_rows.is_ai,
    'hasSubmitted',
      case
        when room_record.current_phase = 'title' then member_rows.title is not null
        when room_record.current_phase = 'page' then member_rows.page_id is not null
        else false
      end
  ) order by member_rows.participant_index), '[]'::jsonb)
  into members_json
  from (
    select
      po.user_id,
      po.ai_participant_id,
      po.username,
      po.joined_at,
      po.is_ai,
      po.participant_index,
      n.title,
      np.id as page_id
    from temp_game_participant_order po
    left join public.novels n
      on n.room_id = target_room_id
     and n.owner_id is not distinct from po.user_id
     and n.ai_owner_id is not distinct from po.ai_participant_id
    left join public.novel_pages np
      on np.room_id = target_room_id
     and np.page_number = room_record.current_page
     and np.author_id is not distinct from po.user_id
     and np.ai_author_id is not distinct from po.ai_participant_id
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
      'aiReview', novel_rows.ai_review,
      'aiIllustration', novel_rows.ai_illustration
    ) order by novel_rows.owner_index), '[]'::jsonb)
    into results_json
    from (
      select
        n.id,
        n.title,
        owner_order.username as owner_username,
        owner_order.participant_index as owner_index,
        case
          when nar.review_text is not null then jsonb_build_object(
            'reviewText', nar.review_text,
            'createdAt', nar.created_at
          )
          else null
        end as ai_review,
        case
          when nai.image_base64 is not null then jsonb_build_object(
            'imageBase64', nai.image_base64,
            'mimeType', nai.mime_type,
            'promptText', nai.prompt_text,
            'createdAt', nai.created_at
          )
          else null
        end as ai_illustration,
        (
          select coalesce(jsonb_agg(jsonb_build_object(
            'pageNumber', np.page_number,
            'body', np.body,
            'bodyFormat', np.body_format,
            'bodyRich', np.body_rich,
            'authorUsername', author_order.username
          ) order by np.page_number), '[]'::jsonb)
          from public.novel_pages np
          join temp_game_participant_order author_order
            on author_order.user_id is not distinct from np.author_id
           and author_order.ai_participant_id is not distinct from np.ai_author_id
          where np.novel_id = n.id
        ) as pages
      from public.novels n
      join temp_game_participant_order owner_order
        on owner_order.user_id is not distinct from n.owner_id
       and owner_order.ai_participant_id is not distinct from n.ai_owner_id
      left join public.novel_ai_reviews nar
        on nar.room_id = target_room_id
       and nar.novel_id = n.id
      left join public.novel_ai_illustrations nai
        on nai.room_id = target_room_id
       and nai.novel_id = n.id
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
      'votingEnabled', room_record.voting_enabled,
      'aiGenerationEnabled', room_record.ai_generation_enabled,
      'isPublic', room_record.is_public,
      'aiParticipantCount', (
        select count(*)
        from public.room_ai_participants
        where room_id = target_room_id
      )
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

grant execute on function public.get_public_finished_room(uuid) to anon;
grant execute on function public.get_public_finished_room(uuid) to authenticated;
grant execute on function public.list_public_finished_rooms() to anon;
grant execute on function public.list_public_finished_rooms() to authenticated;
grant execute on function public.get_room_game_state(uuid) to authenticated;
