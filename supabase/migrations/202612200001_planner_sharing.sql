begin;

create table if not exists public.planner_data (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.calendar_members (
  owner_id uuid not null references auth.users (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('viewer', 'editor')),
  created_at timestamptz not null default now(),
  primary key (owner_id, user_id),
  check (owner_id <> user_id)
);

create table if not exists public.shared_invites (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  recipient_user_id uuid references auth.users (id) on delete set null,
  target_email text not null,
  scope text not null check (scope in ('calendar', 'items')),
  role text not null check (role in ('viewer', 'editor')),
  payload jsonb not null default '[]'::jsonb,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  revoked_at timestamptz,
  check (scope <> 'items' or role = 'viewer'),
  check (jsonb_typeof(payload) = 'array')
);

create table if not exists public.public_share_links (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  title text not null,
  content jsonb not null check (jsonb_typeof(content) = 'array'),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create unique index if not exists shared_invites_active_owner_email_scope
on public.shared_invites (owner_id, lower(target_email), scope)
where revoked_at is null;
create index if not exists calendar_members_user_owner on public.calendar_members (user_id, owner_id);
create index if not exists shared_invites_recipient_active on public.shared_invites (recipient_user_id, created_at desc)
where revoked_at is null;

create or replace function public.touch_planner_data_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists planner_data_touch_updated_at on public.planner_data;
create trigger planner_data_touch_updated_at
before update on public.planner_data
for each row execute function public.touch_planner_data_updated_at();

alter table public.planner_data enable row level security;
alter table public.calendar_members enable row level security;
alter table public.shared_invites enable row level security;
alter table public.public_share_links enable row level security;

drop policy if exists planner_data_select_accessible on public.planner_data;
create policy planner_data_select_accessible
on public.planner_data for select to authenticated
using (
  owner_id = (select auth.uid())
  or exists (
    select 1 from public.calendar_members as member
    where member.owner_id = planner_data.owner_id
      and member.user_id = (select auth.uid())
  )
);

drop policy if exists planner_data_insert_owner on public.planner_data;
create policy planner_data_insert_owner
on public.planner_data for insert to authenticated
with check (owner_id = (select auth.uid()));

drop policy if exists planner_data_update_owner_or_editor on public.planner_data;
create policy planner_data_update_owner_or_editor
on public.planner_data for update to authenticated
using (
  owner_id = (select auth.uid())
  or exists (
    select 1 from public.calendar_members as member
    where member.owner_id = planner_data.owner_id
      and member.user_id = (select auth.uid())
      and member.role = 'editor'
  )
)
with check (
  owner_id = (select auth.uid())
  or exists (
    select 1 from public.calendar_members as member
    where member.owner_id = planner_data.owner_id
      and member.user_id = (select auth.uid())
      and member.role = 'editor'
  )
);

drop policy if exists planner_data_delete_owner on public.planner_data;
create policy planner_data_delete_owner
on public.planner_data for delete to authenticated
using (owner_id = (select auth.uid()));

drop policy if exists calendar_members_select_related on public.calendar_members;
create policy calendar_members_select_related
on public.calendar_members for select to authenticated
using (owner_id = (select auth.uid()) or user_id = (select auth.uid()));

drop policy if exists shared_invites_select_owner_or_recipient on public.shared_invites;
create policy shared_invites_select_owner_or_recipient
on public.shared_invites for select to authenticated
using (
  owner_id = (select auth.uid())
  or (recipient_user_id = (select auth.uid()) and revoked_at is null)
);

drop policy if exists public_share_links_select_owner on public.public_share_links;
create policy public_share_links_select_owner
on public.public_share_links for select to authenticated
using (owner_id = (select auth.uid()));

revoke all on public.planner_data, public.calendar_members, public.shared_invites, public.public_share_links from anon;
revoke all on public.planner_data, public.calendar_members, public.shared_invites, public.public_share_links from authenticated;
grant select, insert, update, delete on public.planner_data to authenticated;
grant select on public.calendar_members to authenticated;
grant select (id, owner_id, recipient_user_id, target_email, scope, role, payload, created_at, accepted_at, revoked_at)
on public.shared_invites to authenticated;
grant select (id, owner_id, title, created_at, revoked_at)
on public.public_share_links to authenticated;

create or replace function public.create_planner_invite(
  p_invite_token_hash text,
  p_target_email text,
  p_scope text,
  p_role text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  created_id uuid;
  clean_scope text := lower(coalesce(p_scope, ''));
  clean_role text := lower(coalesce(p_role, ''));
  clean_payload jsonb := coalesce(p_payload, '[]'::jsonb);
begin
  if auth.uid() is null then
    raise exception 'Sign in before creating an invitation.';
  end if;
  if p_invite_token_hash !~ '^[0-9a-fA-F]{64}$' then
    raise exception 'Invalid invitation token.';
  end if;
  if p_target_email is null or length(btrim(p_target_email)) > 320
     or btrim(p_target_email) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'Enter a valid invitee email address.';
  end if;
  if clean_scope not in ('calendar', 'items') or clean_role not in ('viewer', 'editor') then
    raise exception 'Unsupported invitation access.';
  end if;
  if clean_scope = 'items' and clean_role <> 'viewer' then
    raise exception 'Selected-item invitations are read-only.';
  end if;
  if jsonb_typeof(clean_payload) <> 'array' then
    raise exception 'Shared content must be a JSON array.';
  end if;
  if jsonb_array_length(clean_payload) > 100 or octet_length(clean_payload::text) > 262144 then
    raise exception 'Select no more than 100 items and keep the shared snapshot under 256 KB.';
  end if;
  if clean_scope = 'items' and jsonb_array_length(clean_payload) = 0 then
    raise exception 'Select at least one item for an item-only invitation.';
  end if;

  update public.shared_invites
  set revoked_at = now()
  where owner_id = (select auth.uid())
    and lower(target_email) = lower(btrim(p_target_email))
    and scope = clean_scope
    and revoked_at is null;
  if clean_scope = 'calendar' then
    delete from public.calendar_members as member
    using auth.users as invited_user
    where member.owner_id = (select auth.uid())
      and member.user_id = invited_user.id
      and lower(invited_user.email) = lower(btrim(p_target_email));
  end if;

  insert into public.shared_invites (owner_id, target_email, scope, role, payload, token_hash)
  values (
    (select auth.uid()),
    lower(btrim(p_target_email)),
    clean_scope,
    clean_role,
    case when clean_scope = 'items' then clean_payload else '[]'::jsonb end,
    lower(p_invite_token_hash)
  )
  returning id into created_id;

  return jsonb_build_object('id', created_id);
end;
$$;

create or replace function public.accept_planner_invite(p_invite_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  invite public.shared_invites%rowtype;
  signed_in_email text;
  is_verified boolean;
begin
  if auth.uid() is null then
    raise exception 'Sign in with the invited email address first.';
  end if;
  select lower(coalesce(user_row.email, '')), user_row.email_confirmed_at is not null
  into signed_in_email, is_verified
  from auth.users as user_row
  where user_row.id = (select auth.uid());
  if signed_in_email = '' or not is_verified then
    raise exception 'Confirm your email address before accepting this invitation.';
  end if;
  if p_invite_token_hash !~ '^[0-9a-fA-F]{64}$' then
    raise exception 'This invitation link is invalid.';
  end if;

  select * into invite
  from public.shared_invites
  where token_hash = lower(p_invite_token_hash)
    and lower(target_email) = signed_in_email
    and revoked_at is null
    and (recipient_user_id is null or recipient_user_id = (select auth.uid()))
  for update;

  if not found then
    raise exception 'This invitation is revoked, expired, or belongs to a different email address.';
  end if;

  update public.shared_invites
  set recipient_user_id = (select auth.uid()),
      accepted_at = coalesce(accepted_at, now())
  where id = invite.id;

  if invite.scope = 'calendar' then
    insert into public.calendar_members (owner_id, user_id, role)
    values (invite.owner_id, (select auth.uid()), invite.role)
    on conflict (owner_id, user_id) do update set role = excluded.role;
  end if;

  return jsonb_build_object(
    'owner_id', invite.owner_id,
    'scope', invite.scope,
    'role', invite.role,
    'payload', invite.payload
  );
end;
$$;

create or replace function public.revoke_planner_invite(p_invite_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  invite public.shared_invites%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Sign in before revoking an invitation.';
  end if;
  select * into invite from public.shared_invites
  where id = p_invite_id and owner_id = (select auth.uid())
  for update;
  if not found then
    return false;
  end if;
  update public.shared_invites set revoked_at = coalesce(revoked_at, now()) where id = invite.id;
  if invite.scope = 'calendar' and invite.recipient_user_id is not null then
    delete from public.calendar_members
    where owner_id = invite.owner_id and user_id = invite.recipient_user_id;
  end if;
  return true;
end;
$$;

create or replace function public.create_public_share(
  p_share_token_hash text,
  p_title text,
  p_content jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  created_id uuid;
  clean_content jsonb := coalesce(p_content, '[]'::jsonb);
begin
  if auth.uid() is null then
    raise exception 'Sign in before creating a public link.';
  end if;
  if p_share_token_hash !~ '^[0-9a-fA-F]{64}$' then
    raise exception 'Invalid public-link token.';
  end if;
  if jsonb_typeof(clean_content) <> 'array' then
    raise exception 'Shared content must be a JSON array.';
  end if;
  if jsonb_array_length(clean_content) = 0
     or jsonb_array_length(clean_content) > 100
     or octet_length(clean_content::text) > 262144 then
    raise exception 'Select between 1 and 100 items and keep the shared snapshot under 256 KB.';
  end if;
  if p_title is null or length(btrim(p_title)) = 0 or length(p_title) > 160 then
    raise exception 'Enter a short title for this share.';
  end if;

  insert into public.public_share_links (owner_id, title, content, token_hash)
  values ((select auth.uid()), btrim(p_title), clean_content, lower(p_share_token_hash))
  returning id into created_id;
  return jsonb_build_object('id', created_id);
end;
$$;

create or replace function public.get_public_share(p_share_token_hash text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'title', link.title,
    'content', link.content,
    'created_at', link.created_at
  )
  from public.public_share_links as link
  where p_share_token_hash ~ '^[0-9a-fA-F]{64}$'
    and link.token_hash = lower(p_share_token_hash)
    and link.revoked_at is null
  limit 1;
$$;

create or replace function public.revoke_public_share(p_share_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  affected integer;
begin
  if auth.uid() is null then
    raise exception 'Sign in before revoking a public link.';
  end if;
  update public.public_share_links
  set revoked_at = coalesce(revoked_at, now())
  where id = p_share_id and owner_id = (select auth.uid());
  get diagnostics affected = row_count;
  return affected > 0;
end;
$$;

revoke all on function public.create_planner_invite(text, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.accept_planner_invite(text) from public, anon, authenticated;
revoke all on function public.revoke_planner_invite(uuid) from public, anon, authenticated;
revoke all on function public.create_public_share(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.get_public_share(text) from public, anon, authenticated;
revoke all on function public.revoke_public_share(uuid) from public, anon, authenticated;

grant execute on function public.create_planner_invite(text, text, text, text, jsonb) to authenticated;
grant execute on function public.accept_planner_invite(text) to authenticated;
grant execute on function public.revoke_planner_invite(uuid) to authenticated;
grant execute on function public.create_public_share(text, text, jsonb) to authenticated;
grant execute on function public.get_public_share(text) to anon, authenticated;
grant execute on function public.revoke_public_share(uuid) to authenticated;

commit;
