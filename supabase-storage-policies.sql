-- Allow the browser role to attempt these operations; the policies below enforce ownership.
grant insert, select, delete on table storage.objects to anon;

-- A Firebase-authenticated user may upload only into their own attachments folder.
drop policy if exists "Firebase users upload their own attachments" on storage.objects;
create policy "Firebase users upload their own attachments"
on storage.objects
for insert
to anon
with check (
  bucket_id = 'attachments'
  and (storage.foldername(name))[1] = (select auth.jwt()->>'sub')
  and (select auth.jwt()->>'iss') = 'https://securetoken.google.com/journal-c5be2'
  and (select auth.jwt()->>'aud') = 'journal-c5be2'
);

-- Reads are restricted to the same Firebase subject, project, and private bucket.
drop policy if exists "Firebase users read their own attachments" on storage.objects;
create policy "Firebase users read their own attachments"
on storage.objects
for select
to anon
using (
  bucket_id = 'attachments'
  and (storage.foldername(name))[1] = (select auth.jwt()->>'sub')
  and (select auth.jwt()->>'iss') = 'https://securetoken.google.com/journal-c5be2'
  and (select auth.jwt()->>'aud') = 'journal-c5be2'
);

-- Deletion uses the same ownership checks so users cannot remove another user's file.
drop policy if exists "Firebase users delete their own attachments" on storage.objects;
create policy "Firebase users delete their own attachments"
on storage.objects
for delete
to anon
using (
  bucket_id = 'attachments'
  and (storage.foldername(name))[1] = (select auth.jwt()->>'sub')
  and (select auth.jwt()->>'iss') = 'https://securetoken.google.com/journal-c5be2'
  and (select auth.jwt()->>'aud') = 'journal-c5be2'
);
