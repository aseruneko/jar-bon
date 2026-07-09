-- 011_delete_owned_rooms
create or replace function public.delete_owned_room(target_room_id uuid)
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

  delete from public.rooms
  where id = target_room_id
    and owner_id = current_user_id;

  if not found then
    raise exception 'Only the owner can delete this room';
  end if;
end;
$$;

grant execute on function public.delete_owned_room(uuid) to authenticated;
