-- 017_ai_personalities
alter table public.room_ai_participants
add column if not exists personality text;

update public.room_ai_participants
set personality = 'normal',
    display_name = 'ふつうAI',
    updated_at = now()
where personality is null;

alter table public.room_ai_participants
alter column personality set default 'normal';

alter table public.room_ai_participants
alter column personality set not null;

alter table public.room_ai_participants
drop constraint if exists room_ai_participants_personality_check;

alter table public.room_ai_participants
add constraint room_ai_participants_personality_check
check (personality in (
  'normal',
  'weird',
  'wild',
  'romance',
  'battle',
  'detective',
  'space',
  'surveillance'
));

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
      display_name,
      personality
    )
    values (
      target_room_id,
      slot_value,
      'ふつうAI',
      'normal'
    )
    on conflict (room_id, slot) do nothing;
  end loop;
end;
$$;

create or replace function public.set_room_ai_participant_personality(
  target_room_id uuid,
  target_ai_participant_id uuid,
  next_personality text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  next_display_name text;
begin
  if current_user_id is null then
    raise exception 'Authentication is required';
  end if;

  next_display_name := case next_personality
    when 'normal' then 'ふつうAI'
    when 'weird' then 'へんなAI'
    when 'wild' then 'あばれAI'
    when 'romance' then '恋愛AI'
    when 'battle' then 'バトルAI'
    when 'detective' then '探偵AI'
    when 'space' then '宇宙AI'
    when 'surveillance' then '監視AI'
    else null
  end;

  if next_display_name is null then
    raise exception 'Unknown AI personality';
  end if;

  if not exists (
    select 1
    from public.rooms
    where id = target_room_id
      and owner_id = current_user_id
      and current_phase = 'waiting'
      and status = 'waiting'
  ) then
    raise exception 'Only the owner can change AI personalities while waiting';
  end if;

  update public.room_ai_participants
  set personality = next_personality,
      display_name = next_display_name,
      updated_at = now()
  where id = target_ai_participant_id
    and room_id = target_room_id;

  if not found then
    raise exception 'AI participant does not belong to this room';
  end if;
end;
$$;

grant execute on function public.set_room_ai_participant_count(uuid, integer)
to authenticated;

grant execute on function public.set_room_ai_participant_personality(uuid, uuid, text)
to authenticated;
