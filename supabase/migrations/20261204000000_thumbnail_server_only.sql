-- Project thumbnails are written only by the server's render job now (B1.7). A client that sets
-- projects.thumbnail_path through the Data API could point it at another project's private file
-- (thumbnails and uploads share the bucket), and the server would sign that file in project
-- listings and delete it on the next render (review on #103; same hole as files.storage_path, #60).
-- Clients keep read access and can still edit the other project details.

revoke update (thumbnail_path) on public.projects from authenticated;
revoke update (thumbnail_path) on public.projects from anon;
