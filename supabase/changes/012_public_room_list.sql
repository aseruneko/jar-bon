-- 012_public_room_list
create or replace function public.list_public_finished_rooms()
returns jsonb
language sql
security definer
set search_path = public
stable
as $$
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
        'ownerUsername', p.username
      ) order by ordered.member_index), '[]'::jsonb) as novels
    from public.rooms r
    join public.novels n on n.room_id = r.id
    join public.profiles p on p.id = n.owner_id
    join (
      select
        rm.room_id,
        rm.user_id,
        row_number() over (
          partition by rm.room_id
          order by rm.joined_at, rm.user_id
        ) - 1 as member_index
      from public.room_members rm
    ) ordered
      on ordered.room_id = r.id
     and ordered.user_id = n.owner_id
    where r.current_phase = 'finished'
      and r.is_public = true
    group by r.id, r.created_at, r.updated_at
  ) room_rows;
$$;

grant execute on function public.list_public_finished_rooms() to anon;
grant execute on function public.list_public_finished_rooms() to authenticated;
