-- Rollback for 20261202000001_storage_user_projects.sql
DROP POLICY IF EXISTS "user_projects_select_own" ON storage.objects;
DROP POLICY IF EXISTS "user_projects_insert_own" ON storage.objects;
DROP POLICY IF EXISTS "user_projects_update_own" ON storage.objects;
DROP POLICY IF EXISTS "user_projects_delete_own" ON storage.objects;

DELETE FROM storage.buckets WHERE id = 'user-projects';
