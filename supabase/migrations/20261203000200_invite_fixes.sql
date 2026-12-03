-- Invite fixes from the review of #54 (B0.7).
--
-- 1. Accepting an invite never changes an existing member's role. Before, a member who had been
--    demoted could re-open a still-valid editor link and get the editor role back.
-- 2. Joining by any invite also marks pending email invites for the same verified address as
--    accepted, so the person isn't listed twice and can't be re-added by claim_email_invites
--    after the owner removes them.
-- 3. Email invites need a verified address, the same rule as claim_email_invites: an unverified
--    signup using the invitee's address can't accept one even with the token.
-- 4. At most one pending email invite per (project, address), enforced by a unique index so
--    concurrent invites can't create duplicates.
-- The server also deletes a project's open link invites when the owner removes or demotes a
-- member (server/src/sharing/service.ts), so a removed member can't walk back in by link.

create or replace function public.accept_invite(p_token text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  inv public.invites;
  me uuid := auth.uid();
  my_email text;
begin
  if me is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  select * into inv from public.invites where token_hash = public.invite_token_hash(p_token) for update;
  if inv.id is null or inv.accepted_at is not null or (inv.expires_at is not null and inv.expires_at < now()) then
    raise exception 'invite_invalid' using errcode = 'P0001';
  end if;
  -- auth.users.email is the verified sign-in address. profiles.email is display data.
  -- Only a verified address counts for email invites.
  select email into my_email from auth.users where id = me and email_confirmed_at is not null;
  if inv.email is not null and lower(inv.email) <> lower(coalesce(my_email, '')) then
    raise exception 'invite_wrong_user' using errcode = '42501';
  end if;

  -- An existing member keeps their role: an invite only ever adds people.
  insert into public.project_members (project_id, user_id, role)
  values (inv.project_id, me, inv.role)
  on conflict (project_id, user_id) do nothing;

  -- Email invites are single use; link invites stay open until they expire or are deleted.
  if inv.email is not null then
    update public.invites set accepted_by = me, accepted_at = now() where id = inv.id;
  end if;
  -- Any pending email invite for this person on this project is now used up.
  if my_email is not null then
    update public.invites set accepted_by = me, accepted_at = now()
     where project_id = inv.project_id and accepted_at is null and lower(email) = lower(my_email);
  end if;
  return inv.project_id;
end
$$;

create unique index invites_one_pending_email on public.invites (project_id, lower(email))
  where email is not null and accepted_at is null;

create or replace function public.claim_email_invites()
returns setof uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  my_email text;
  inv public.invites;
begin
  if me is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  select email into my_email from auth.users where id = me and email_confirmed_at is not null;
  if my_email is null then
    return;
  end if;
  for inv in
    select * from public.invites
     where email is not null and lower(email) = lower(my_email)
       and accepted_at is null and (expires_at is null or expires_at > now())
     for update
  loop
    -- Same rule as accept_invite: an existing member keeps their role.
    insert into public.project_members (project_id, user_id, role)
    values (inv.project_id, me, inv.role)
    on conflict (project_id, user_id) do nothing;
    update public.invites set accepted_by = me, accepted_at = now() where id = inv.id;
    return next inv.project_id;
  end loop;
end
$$;
