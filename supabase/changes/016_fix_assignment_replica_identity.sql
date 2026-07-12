-- 016_fix_assignment_replica_identity
-- Realtime publishes DELETE events from this table. Since AI participants made
-- the author key nullable, use the full previous row as the replica identity.
alter table public.novel_page_assignments replica identity full;
