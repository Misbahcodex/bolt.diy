-- ==============================================================================
-- ORIX STUDIO — SUPABASE STORAGE BUCKET & RLS FOR CLOUD PROJECT SNAPSHOTS
-- Migration: 20261202000001_storage_user_projects.sql
-- Subsystem: Cloud Persistence (S1-12 / S1-13 / S1-14)
-- Target: Supabase PostgreSQL 15+ & Supabase Storage
-- ==============================================================================

-- 1. Create private bucket 'user-projects' with 50 MB max object limit
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'user-projects',
  'user-projects',
  false,
  52428800,
  ARRAY['application/zip', 'application/octet-stream']
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 52428800;

-- 2. Strict tenant-scoped RLS policies on storage.objects
DROP POLICY IF EXISTS "user_projects_select_own" ON storage.objects;
CREATE POLICY "user_projects_select_own"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'user-projects'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "user_projects_insert_own" ON storage.objects;
CREATE POLICY "user_projects_insert_own"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'user-projects'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "user_projects_update_own" ON storage.objects;
CREATE POLICY "user_projects_update_own"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'user-projects'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'user-projects'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "user_projects_delete_own" ON storage.objects;
CREATE POLICY "user_projects_delete_own"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'user-projects'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );
