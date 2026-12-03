-- Files are created only by the server now (B1.3, POST /projects/:id/files), which also writes
-- storage_path after the upload. A client-inserted row could point storage_path at another
-- project's object, and GET /files/:id would sign it (review on #60). Clients keep read access.

drop policy if exists files_insert on public.files;
revoke insert on public.files from authenticated;
