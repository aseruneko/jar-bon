-- 014_ai_generation_setting
alter table public.rooms
add column if not exists ai_generation_enabled boolean not null default true;

create or replace function public.set_room_ai_generation_enabled(
  target_room_id uuid,
  next_ai_generation_enabled boolean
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
  set ai_generation_enabled = next_ai_generation_enabled,
      updated_at = now()
  where id = target_room_id
    and owner_id = current_user_id
    and current_phase = 'waiting'
    and status = 'waiting';

  if not found then
    raise exception 'Only the owner can change AI generation while waiting';
  end if;
end;
$$;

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
      and ai_generation_enabled = true
  ) then
    raise exception 'AI generation is disabled for this room';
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

create or replace function public.save_novel_ai_illustration(
  target_room_id uuid,
  target_novel_id uuid,
  next_image_base64 text,
  next_mime_type text,
  next_prompt_text text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  saved_illustration public.novel_ai_illustrations%rowtype;
begin
  if current_user_id is null then
    raise exception 'Authentication is required';
  end if;

  next_image_base64 := btrim(next_image_base64);
  next_mime_type := btrim(next_mime_type);
  next_prompt_text := btrim(next_prompt_text);

  if char_length(next_image_base64) < 1 then
    raise exception 'Image is required';
  end if;

  if next_mime_type not in ('image/png', 'image/jpeg', 'image/webp') then
    raise exception 'Unsupported image type';
  end if;

  if char_length(next_prompt_text) < 1 or char_length(next_prompt_text) > 4000 then
    raise exception 'Prompt must be between 1 and 4000 characters';
  end if;

  if not public.is_room_member(target_room_id, current_user_id) then
    raise exception 'Only room members can save AI illustrations';
  end if;

  if not exists (
    select 1
    from public.rooms
    where id = target_room_id
      and current_phase = 'finished'
      and ai_generation_enabled = true
  ) then
    raise exception 'AI generation is disabled for this room';
  end if;

  if not exists (
    select 1
    from public.novels
    where id = target_novel_id
      and room_id = target_room_id
  ) then
    raise exception 'Novel does not belong to this room';
  end if;

  insert into public.novel_ai_illustrations (
    room_id,
    novel_id,
    requested_by,
    image_base64,
    mime_type,
    prompt_text
  )
  values (
    target_room_id,
    target_novel_id,
    current_user_id,
    next_image_base64,
    next_mime_type,
    next_prompt_text
  )
  on conflict (room_id, novel_id)
  do nothing;

  select * into saved_illustration
  from public.novel_ai_illustrations
  where room_id = target_room_id
    and novel_id = target_novel_id;

  return jsonb_build_object(
    'imageBase64', saved_illustration.image_base64,
    'mimeType', saved_illustration.mime_type,
    'promptText', saved_illustration.prompt_text,
    'createdAt', saved_illustration.created_at
  );
end;
$$;

grant execute on function public.set_room_ai_generation_enabled(uuid, boolean) to authenticated;
grant execute on function public.save_novel_ai_review(uuid, uuid, text) to authenticated;
grant execute on function public.save_novel_ai_illustration(uuid, uuid, text, text, text) to authenticated;
