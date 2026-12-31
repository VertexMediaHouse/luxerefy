-- Luxerefy CRM schema: the single source of truth (there are no separate migration files).
-- Run it in the Supabase SQL Editor (Dashboard > SQL Editor) on a new or an existing project.
-- Safe to re-run: everything is "if not exists" or "create or replace", except policies, which are
-- dropped and re-created.
--
-- To change the schema, edit this file so a re-run upgrades an existing database too: a new column
-- also gets an "add column if not exists" line below, a changed constraint is dropped and re-added.
--
-- Ids are text (the app generates crypto.randomUUID() and stage ids like 'pl-1-new').
-- profiles.id is the Supabase Auth user id, so everything that points at a person is uuid.

-- ───────────────────────── 1. TABLES ─────────────────────────

create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  email text not null default '',
  phone text not null default '',
  role text not null default 'sales',
  active boolean not null default true,
  created_by uuid references profiles(id) on delete set null,
  last_login timestamptz,
  -- Set by an admin on a new account. my_role() is NULL until the user picks a new password.
  must_change_password boolean not null default false
);

alter table profiles drop constraint if exists profiles_role_check;
alter table profiles add constraint profiles_role_check check (role in ('owner', 'admin', 'manager', 'sales'));

create table if not exists pipelines (
  id text primary key default gen_random_uuid()::text,
  name text not null,
  position int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists stages (
  id text primary key,
  pipeline_id text not null references pipelines(id) on delete cascade,
  label text not null,
  tone text not null default 'slate' check (tone in ('slate', 'blue', 'violet', 'amber', 'green', 'red')),
  position int not null default 0,
  kind text not null check (kind in ('entry', 'open', 'won', 'lost'))
);

create table if not exists contacts (
  id text primary key default gen_random_uuid()::text,
  name text not null,
  phone text not null unique,
  email text,
  kind text not null default 'lead' check (kind in ('client', 'lead', 'vendor')),
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists properties (
  id text primary key default gen_random_uuid()::text,
  slug text not null unique,
  title text not null,
  project text not null default '',
  config text not null default '',
  area_sqft numeric not null default 0,
  price numeric not null default 0,
  segment text not null default 'residential' check (segment in ('residential', 'commercial')),
  category text not null default 'apartment' check (category in ('apartment', 'plot', 'bungalow', 'weekend_villa', 'weekend_plot')),
  locality text not null default '',
  city text not null default '',
  description text not null default '',
  amenities text[] not null default '{}',
  specs jsonb not null default '{}',
  images text[] not null default '{}',
  status text not null default 'available' check (status in ('available', 'reserved', 'sold', 'off_market')),
  is_public boolean not null default false,
  -- Map pin. Null until someone drops one; such a listing is simply left off the map.
  lat double precision check (lat between -90 and 90),
  lng double precision check (lng between -180 and 180),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Lead sources are rows a manager can rename, hide and add to. Built-in ids are seeded below:
-- webhooks, the sales form and capture_leads send them by id, so the app never deletes those.
create table if not exists lead_sources (
  id text primary key,
  label text not null,
  position int not null default 0,
  active boolean not null default true
);

create table if not exists leads (
  id text primary key default gen_random_uuid()::text,
  contact_id text not null references contacts(id) on delete cascade,
  source text not null references lead_sources(id) on update cascade,
  pipeline_id text not null references pipelines(id),
  status text not null, -- a stage id; no FK so a lead survives its stage being removed (see stages.ts)
  property_ids text[] not null default '{}',
  property_interest text,
  locality text,
  project text,
  lead_type text check (lead_type in ('apartment', 'bungalow', 'villa', 'weekend_apartment', 'weekend_villa')),
  budget_min numeric,
  budget_max numeric,
  city text,
  assigned_to uuid references profiles(id) on delete set null,
  -- Stamped by the stamp_lead_assignment trigger, never by the client.
  assigned_by uuid references profiles(id) on delete set null,
  assigned_at timestamptz,
  assignment_method text not null default 'manual'
    check (assignment_method in ('manual', 'group', 'filter', 'round_robin', 'quota', 'csv')),
  external_ref text,
  referral_detail text,
  notes text not null default '',
  lost_reason text,
  raw_payload jsonb, -- untouched webhook body, for audit / re-parsing if a portal changes its format
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One open lead per contact (open = stage id not ending in -won / -lost, same as isOpen in rules.ts).
create unique index if not exists leads_one_open_per_contact on leads(contact_id) where status !~ '-(won|lost)$';

create table if not exists lead_activities (
  id text primary key default gen_random_uuid()::text,
  lead_id text not null references leads(id) on delete cascade,
  type text not null check (type in ('created', 'enquiry', 'call', 'text', 'note', 'status_change', 'assignment', 'follow_up')),
  body text not null default '',
  meta jsonb not null default '{}',
  actor_id uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists lead_activities_lead on lead_activities(lead_id);

-- Lead assignment audit table, written only by the track_lead_assignment trigger.
create table if not exists lead_assignment_history (
  id uuid primary key default gen_random_uuid(),
  lead_id text not null references leads(id) on delete cascade,
  assigned_from uuid references profiles(id) on delete set null,
  assigned_to uuid references profiles(id) on delete set null,
  assigned_by uuid references profiles(id) on delete set null,
  assignment_method text not null default 'manual'
    check (assignment_method in ('manual', 'group', 'filter', 'round_robin', 'quota', 'csv')),
  created_at timestamptz not null default now()
);
create index if not exists lead_assignment_history_lead on lead_assignment_history(lead_id);
create index if not exists lead_assignment_history_assigned_to on lead_assignment_history(assigned_to);

create table if not exists lead_groups (
  id text primary key default gen_random_uuid()::text,
  name text not null,
  description text not null default '',
  color text not null default 'blue',
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists lead_group_members (
  id text primary key default gen_random_uuid()::text,
  group_id text not null references lead_groups(id) on delete cascade,
  lead_id text not null references leads(id) on delete cascade,
  added_by uuid references profiles(id) on delete set null,
  added_at timestamptz not null default now(),
  unique (group_id, lead_id)
);
create index if not exists lead_group_members_group on lead_group_members(group_id);
create index if not exists lead_group_members_lead on lead_group_members(lead_id);

create table if not exists tasks (
  id text primary key default gen_random_uuid()::text,
  title text not null,
  kind text not null check (kind in ('call', 'text', 'follow_up', 'site_visit', 'meeting', 'other')),
  lead_id text references leads(id) on delete cascade,
  property_id text references properties(id) on delete set null,
  assigned_to uuid not null references profiles(id),
  due_at timestamptz not null,
  ends_at timestamptz,
  status text not null default 'pending' check (status in ('pending', 'done', 'cancelled')),
  description text not null default '',
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  completed_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists tickets (
  id text primary key default gen_random_uuid()::text,
  number int not null,
  title text not null,
  description text not null default '',
  images text[] not null default '{}', -- JPEG data URLs, shrunk in the browser
  status text not null default 'pending' check (status in ('pending', 'in_progress', 'resolved')),
  priority text check (priority in ('low', 'normal', 'high', 'urgent')),
  lead_id text references leads(id) on delete cascade,
  property_id text references properties(id) on delete set null,
  raised_by uuid not null references profiles(id),
  assigned_to uuid references profiles(id) on delete set null,
  sla_due_at timestamptz,
  escalation_level int,
  escalated_at timestamptz,
  in_progress_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists doc_folders (
  id text primary key default gen_random_uuid()::text,
  name text not null,
  parent_id text references doc_folders(id) on delete cascade,
  color text,
  icon text,
  created_at timestamptz not null default now()
);

create table if not exists documents (
  id text primary key default gen_random_uuid()::text,
  lead_id text references leads(id) on delete cascade,
  property_id text references properties(id) on delete set null,
  folder text not null default 'General Documents',
  folder_id text references doc_folders(id) on delete set null,
  name text not null,
  size bigint not null default 0,
  mime text not null default 'application/octet-stream',
  storage_path text not null, -- key in the private 'documents' storage bucket
  uploaded_by uuid references profiles(id) on delete set null,
  starred boolean not null default false,
  created_at timestamptz not null default now()
);

-- One target per (period, metric, user_id); user_id NULL is the team-wide goal.
create table if not exists goals (
  id text primary key default gen_random_uuid()::text,
  period text not null check (period in ('weekly', 'monthly', 'yearly')),
  metric text not null check (metric in ('potential_visits', 'site_visits', 'builder_meetings', 'revenue')),
  target numeric not null default 0,
  manual numeric not null default 0,
  user_id uuid references profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- PostgREST upsert needs a real constraint, not an expression index (Postgres 15+).
  constraint goals_period_metric_user_key unique nulls not distinct (period, metric, user_id)
);

create table if not exists audit_log (
  id text primary key default gen_random_uuid()::text,
  actor_id uuid references profiles(id) on delete set null,
  action text not null,
  entity_type text not null default '',
  entity_id text not null default '',
  details jsonb not null default '{}',
  ip_address text,
  created_at timestamptz not null default now()
);

-- WhatsApp inbox: imported chat exports, grouped by the manager, reviewed before any become leads.
create table if not exists wa_groups (
  id text primary key default gen_random_uuid()::text,
  name text not null,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists wa_chats (
  id text primary key default gen_random_uuid()::text,
  group_id text not null references wa_groups(id) on delete cascade,
  name text not null,
  messages jsonb not null default '[]', -- [{date, sender, text}] as parsed from the export
  message_count int not null default 0,
  phones jsonb not null default '{}', -- sender name key -> mobile, from a contacts .vcf
  status text not null default 'new' check (status in ('new', 'converted', 'dismissed')),
  lead_count int not null default 0,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists wa_chats_group on wa_chats(group_id);

-- ───────────────────── additive column migrations ─────────────────────
-- "create table if not exists" above skips the whole statement on a project that already has the
-- table, so a column added to this file later never reaches an existing database. Each column added
-- after the first deployment gets an "add column if not exists" line here too.
alter table goals add column if not exists manual numeric not null default 0;
alter table goals add column if not exists user_id uuid references profiles(id) on delete cascade;
alter table profiles add column if not exists created_by uuid references profiles(id) on delete set null;
alter table profiles add column if not exists last_login timestamptz;
alter table profiles add column if not exists must_change_password boolean not null default false;
alter table leads add column if not exists assigned_by uuid references profiles(id) on delete set null;
alter table leads add column if not exists assigned_at timestamptz;
alter table leads add column if not exists assignment_method text not null default 'manual'
  check (assignment_method in ('manual', 'group', 'filter', 'round_robin', 'quota', 'csv'));
alter table tasks add column if not exists description text not null default '';
alter table tasks add column if not exists priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent'));
alter table tasks add column if not exists completed_at timestamptz;
alter table tickets add column if not exists images text[] not null default '{}';
alter table properties add column if not exists lat double precision check (lat between -90 and 90);
alter table properties add column if not exists lng double precision check (lng between -180 and 180);

-- ───────────────────────── 2. SEED DATA ─────────────────────────

-- Built-in lead sources (webhooks and forms send these ids)
insert into lead_sources (id, label, position) values
  ('99acres', '99acres', 0), ('magic_bricks', 'Magic Bricks', 1), ('social_media', 'Social media', 2),
  ('website', 'Website', 3), ('property_page', 'Property page', 4), ('print_ad', 'Print Ad', 5),
  ('jbn', 'JBN', 6), ('referral', 'Referral', 7), ('walk_in', 'Walk-in', 8),
  ('sales_form', 'Sales form', 9), ('other', 'Other', 10), ('whatsapp', 'WhatsApp', 11)
on conflict (id) do nothing;

-- leads.source used to be a fixed CHECK list. Any lead_sources row is valid now, and a source that
-- still has leads cannot be deleted.
alter table leads drop constraint if exists leads_source_check;
alter table leads drop constraint if exists leads_source_fkey;
alter table leads add constraint leads_source_fkey foreign key (source) references lead_sources(id) on update cascade;

-- Default board. The app needs at least one pipeline with these stage ids (see seed.ts / rules.ts entryOf).
insert into pipelines (id, name, position) values ('pl-1', 'Sales pipeline', 0) on conflict do nothing;
insert into stages (id, pipeline_id, label, tone, position, kind) values
  ('pl-1-new', 'pl-1', 'New Lead', 'slate', 0, 'entry'),
  ('pl-1-visit', 'pl-1', 'Potential Visit', 'blue', 1, 'open'),
  ('pl-1-udnb', 'pl-1', 'UDNB', 'amber', 2, 'open'),
  ('pl-1-meeting', 'pl-1', 'Potential Meeting', 'violet', 3, 'open'),
  ('pl-1-future', 'pl-1', 'Future Leads', 'slate', 4, 'open'),
  ('pl-1-won', 'pl-1', 'Won', 'green', 5, 'won'),
  ('pl-1-lost', 'pl-1', 'Lost', 'red', 6, 'lost')
on conflict do nothing;

-- Default document folder structure
insert into doc_folders (id, name, parent_id, color, icon) values
  ('f-clients', 'Client Files', null, 'blue', 'folder'),
  ('f-projects', 'Project Files', null, 'purple', 'building'),
  ('f-design', 'Design Assets', null, 'rose', 'image'),
  ('f-video', 'Video Assets', null, 'amber', 'video'),
  ('f-documents', 'Documents', null, 'emerald', 'file-text'),
  ('f-team', 'Team Resources', null, 'slate', 'users')
on conflict do nothing;

-- ───────────────────────── 3. INDEXES ─────────────────────────

create index if not exists tasks_assigned_to on tasks(assigned_to);
create index if not exists tasks_lead on tasks(lead_id);
create index if not exists tasks_due_status on tasks(due_at, status);
create index if not exists tasks_priority on tasks(priority);
create index if not exists tasks_completed_at on tasks(completed_at) where completed_at is not null;
create index if not exists leads_assigned_to on leads(assigned_to);
create index if not exists leads_pipeline_status on leads(pipeline_id, status);
create index if not exists leads_assigned_at on leads(assigned_at);
create index if not exists leads_assignment_method on leads(assignment_method);
create index if not exists tickets_assigned_to on tickets(assigned_to);
create index if not exists tickets_lead on tickets(lead_id);
create index if not exists properties_is_public on properties(is_public) where is_public = true;
create index if not exists properties_locality on properties(locality);
create index if not exists documents_lead on documents(lead_id);
create index if not exists documents_property on documents(property_id);
create index if not exists contacts_created_by on contacts(created_by);
create index if not exists goals_user on goals(user_id);
create index if not exists profiles_role on profiles(role);
create index if not exists profiles_created_by on profiles(created_by);
create index if not exists audit_log_actor on audit_log(actor_id);
create index if not exists audit_log_entity on audit_log(entity_type, entity_id);
create index if not exists audit_log_created on audit_log(created_at);
create index if not exists audit_log_action on audit_log(action);

-- ───────────────────────── 4. ROLE HELPERS ─────────────────────────

-- Role of the signed-in user. NULL for anon, deactivated staff, and anyone who still has to set a new
-- password, so every RLS check fails for them. Security definer so policies can call it without
-- recursing into profiles' own RLS.
create or replace function my_role() returns text language sql stable security definer set search_path = public as $$
  select role from profiles where id = auth.uid() and active and not must_change_password
$$;

create or replace function is_staff() returns boolean language sql stable as $$ select my_role() is not null $$;
create or replace function is_manager() returns boolean language sql stable security definer set search_path = public as $$
  select my_role() in ('owner', 'admin', 'manager')
$$;
create or replace function is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select my_role() in ('owner', 'admin')
$$;
create or replace function is_sales() returns boolean language sql stable security definer set search_path = public as $$
  select my_role() = 'sales'
$$;

-- ───────────────────────── 5. PROFILE TRIGGERS ─────────────────────────

-- New Auth user -> profiles row. Never read the role from user_metadata: the client controls it at
-- signUp. First account is the owner; anyone else starts as an inactive sales user until an admin
-- activates them. The admin API (service key) sets role/active right after creating a user.
create or replace function handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
declare first_user boolean := not exists (select 1 from profiles);
begin
  insert into profiles (id, full_name, email, phone, role, active)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)),
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data->>'phone', ''),
    case when first_user then 'owner' else 'sales' end,
    first_user
  )
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function handle_new_user();

-- Setting a new password is the only thing that clears must_change_password.
create or replace function clear_password_flag() returns trigger language plpgsql security definer set search_path = public as $$
begin
  update profiles set must_change_password = false where id = new.id and must_change_password;
  return new;
end $$;
drop trigger if exists on_auth_password_changed on auth.users;
create trigger on_auth_password_changed
  after update of encrypted_password on auth.users
  for each row when (new.encrypted_password is distinct from old.encrypted_password)
  execute function clear_password_flag();

-- Users cannot change their own role, status or password flag. The service key (auth.uid() NULL),
-- clear_password_flag() (runs as definer, but auth.uid() is the user, so it may only clear) and admins can.
create or replace function guard_profile() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or is_admin() then return new; end if;
  if new.role is distinct from old.role or new.active is distinct from old.active
     or (new.must_change_password and not old.must_change_password) then
    raise exception 'Only admins can change roles, status or password requirements.';
  end if;
  -- Clearing the flag is allowed only from clear_password_flag(), i.e. after a real password change.
  if old.must_change_password and not new.must_change_password and pg_trigger_depth() < 2 then
    raise exception 'Set a new password to clear this flag.';
  end if;
  return new;
end $$;
drop trigger if exists guard_profile on profiles;
create trigger guard_profile before update on profiles for each row execute function guard_profile();

create or replace function audit_profile_changes() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.role is distinct from old.role then
    insert into audit_log (actor_id, action, entity_type, entity_id, details)
    values (auth.uid(), 'profile.role_change', 'profile', new.id::text, jsonb_build_object('from', old.role, 'to', new.role));
  end if;
  if new.active is distinct from old.active then
    insert into audit_log (actor_id, action, entity_type, entity_id, details)
    values (auth.uid(), 'profile.status_change', 'profile', new.id::text, jsonb_build_object('active', new.active));
  end if;
  return new;
end $$;
drop trigger if exists audit_profile_changes on profiles;
create trigger audit_profile_changes after update on profiles for each row execute function audit_profile_changes();

-- ───────────────────────── 6. LEAD TRIGGERS ─────────────────────────

-- BEFORE: stamp who assigned, when and how. AFTER: log history and the timeline entry.
-- (One trigger doing both wrote history for a lead row that did not exist yet: FK violation.)
drop trigger if exists track_lead_assignment_trg on leads; -- legacy name
create or replace function stamp_lead_assignment() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to then
    if new.assigned_to is not null or tg_op = 'UPDATE' then
      new.assigned_at := now();
      new.assigned_by := auth.uid();
      -- assign_leads() names its method for this transaction; any other write is manual.
      new.assignment_method := coalesce(nullif(current_setting('app.assignment_method', true), ''), 'manual');
    end if;
  end if;
  return new;
end $$;
drop trigger if exists stamp_lead_assignment on leads;
create trigger stamp_lead_assignment before insert or update of assigned_to on leads
  for each row execute function stamp_lead_assignment();

create or replace function track_lead_assignment() returns trigger language plpgsql security definer set search_path = public as $$
declare prev uuid := case when tg_op = 'UPDATE' then old.assigned_to end;
begin
  if tg_op = 'INSERT' and new.assigned_to is null then return null; end if;
  if tg_op = 'UPDATE' and new.assigned_to is not distinct from old.assigned_to then return null; end if;

  insert into lead_assignment_history (lead_id, assigned_from, assigned_to, assigned_by, assignment_method)
  values (new.id, prev, new.assigned_to, new.assigned_by, new.assignment_method);

  if tg_op = 'UPDATE' then
    insert into lead_activities (lead_id, type, body, meta, actor_id)
    values (
      new.id, 'assignment',
      case when new.assigned_to is null then 'Lead unassigned'
           when prev is null then 'Lead assigned'
           else 'Lead reassigned' end,
      jsonb_build_object('from', prev, 'to', new.assigned_to, 'method', new.assignment_method),
      new.assigned_by
    );
  end if;
  return null;
end $$;
drop trigger if exists track_lead_assignment on leads;
create trigger track_lead_assignment after insert or update of assigned_to on leads
  for each row execute function track_lead_assignment();

create or replace function guard_lead_assignment() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if is_sales() and new.assigned_to is distinct from old.assigned_to then
    raise exception 'Sales users cannot reassign leads.';
  end if;
  return new;
end $$;
drop trigger if exists guard_lead_assignment on leads;
create trigger guard_lead_assignment before update of assigned_to on leads for each row execute function guard_lead_assignment();

create or replace function audit_lead_delete() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into audit_log (actor_id, action, entity_type, entity_id, details)
  values (auth.uid(), 'lead.delete', 'lead', old.id,
          jsonb_build_object('contact_id', old.contact_id, 'status', old.status, 'assigned_to', old.assigned_to, 'source', old.source));
  return old;
end $$;
drop trigger if exists audit_lead_delete on leads;
create trigger audit_lead_delete before delete on leads for each row execute function audit_lead_delete();

create or replace function audit_lead_status() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then
    insert into audit_log (actor_id, action, entity_type, entity_id, details)
    values (auth.uid(), 'lead.status_change', 'lead', new.id, jsonb_build_object('from', old.status, 'to', new.status));
  end if;
  return new;
end $$;
drop trigger if exists audit_lead_status on leads;
create trigger audit_lead_status after update of status on leads for each row execute function audit_lead_status();

-- p_assignments: [{"lead_id": "...", "assigned_to": "<uuid>|null"}, ...]
-- One transaction: either every lead moves or none do.
create or replace function assign_leads(p_assignments jsonb, p_method text default 'manual')
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not is_manager() then raise exception 'Only managers can assign leads.'; end if;
  if p_method not in ('manual', 'group', 'filter', 'round_robin', 'quota', 'csv') then
    raise exception 'Unknown assignment method: %', p_method;
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_assignments) a
    where a->>'assigned_to' is not null
      and not exists (select 1 from profiles p where p.id = (a->>'assigned_to')::uuid and p.active and p.role = 'sales')
  ) then
    raise exception 'Leads can only go to active sales users.';
  end if;

  perform set_config('app.assignment_method', p_method, true);
  update leads l set assigned_to = (a->>'assigned_to')::uuid
  from jsonb_array_elements(p_assignments) a
  where l.id = a->>'lead_id';
  get diagnostics n = row_count;
  perform set_config('app.assignment_method', '', true);
  return n;
end $$;
revoke all on function assign_leads(jsonb, text) from public, anon;
grant execute on function assign_leads(jsonb, text) to authenticated;

-- ───────────────────────── 7. OTHER TRIGGERS ─────────────────────────

-- Authorship comes from the session, not the client (an admin impersonating a rep logs as the admin).
-- The service key keeps what it sends.
create or replace function stamp_actor() returns trigger language plpgsql set search_path = public as $$
begin
  if auth.uid() is not null then
    if tg_table_name = 'lead_activities' then new.actor_id := auth.uid();
    else new.created_by := auth.uid(); end if;
  end if;
  return new;
end $$;
drop trigger if exists stamp_actor on lead_activities;
create trigger stamp_actor before insert on lead_activities for each row execute function stamp_actor();
drop trigger if exists stamp_actor on tasks;
create trigger stamp_actor before insert on tasks for each row execute function stamp_actor();

create or replace function track_task_completion() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'done' and (old.status is null or old.status <> 'done') then
    new.completed_at := coalesce(new.completed_at, now());
  elsif new.status <> 'done' then
    new.completed_at := null;
  end if;
  return new;
end $$;
drop trigger if exists track_task_completion on tasks;
create trigger track_task_completion before update of status on tasks for each row execute function track_task_completion();

-- Agents only see their own tickets, so the number the browser picks can collide. Fix it up on insert.
create or replace function ticket_number() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.number is null or exists (select 1 from tickets where number = new.number and id <> new.id) then
    new.number := coalesce((select max(number) from tickets), 0) + 1;
  end if;
  return new;
end $$;
drop trigger if exists ticket_number on tickets;
create trigger ticket_number before insert on tickets for each row execute function ticket_number();

-- Port of normalizePhone in src/lib/rules.ts. Keep the two in sync: contacts dedupe on this value.
create or replace function normalize_phone(raw text) returns text language plpgsql immutable as $$
declare s text := btrim(coalesce(raw, '')); d text := regexp_replace(s, '\D', '', 'g'); l text;
begin
  if s like '+%' and s not like '+91%' then
    return case when length(d) between 8 and 15 then '+' || d end;
  end if;
  l := regexp_replace(d, '^(91|0)(\d{10})$', '\2');
  return case when l ~ '^[6-9]\d{9}$' then '+91' || l end;
end $$;

create or replace function normalize_contact_phone() returns trigger language plpgsql as $$
begin
  new.phone := coalesce(normalize_phone(new.phone), new.phone);
  return new;
end $$;
drop trigger if exists normalize_contact_phone_trg on contacts;
create trigger normalize_contact_phone_trg before insert or update of phone on contacts for each row execute function normalize_contact_phone();

create or replace function set_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists set_properties_updated_at on properties;
create trigger set_properties_updated_at before update on properties for each row execute function set_updated_at();
drop trigger if exists set_leads_updated_at on leads;
create trigger set_leads_updated_at before update on leads for each row execute function set_updated_at();
drop trigger if exists set_goals_updated_at on goals;
create trigger set_goals_updated_at before update on goals for each row execute function set_updated_at();
drop trigger if exists set_lead_groups_updated_at on lead_groups;
create trigger set_lead_groups_updated_at before update on lead_groups for each row execute function set_updated_at();

-- ───────────────────────── 8. LEAD CAPTURE ─────────────────────────

-- Port of captureLead in src/lib/rules.ts: the one entry point for every new enquiry
-- (app form, sheet import, public sales form, property page, 99acres and sheets webhooks).
-- Dedupes by phone: an existing open lead gets an "enquired again" entry instead of a duplicate.
-- No assignee (or an unknown one) lands with the owner; reps see a lead only once it is assigned.
-- Security definer because anon (public forms) must not be able to read or write tables directly.
-- Takes an array of CaptureInput objects; returns one {id, created} or {error} per row, in order.
create or replace function capture_leads(rows jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r jsonb; result jsonb := '[]'; actor uuid := auth.uid(); owner_id uuid; assignee uuid;
  ph text; src text; via text; c_id text; c_name text; l_id text; pl text; due timestamptz; props text[]; born timestamptz;
begin
  if actor is not null and not is_staff() then raise exception 'Your account is not active.'; end if;
  select id into owner_id from profiles where active order by (role = 'owner') desc limit 1;

  for r in select * from jsonb_array_elements(rows) loop
    begin
      ph := normalize_phone(r->>'phone');
      if ph is null then raise exception 'Enter a valid mobile number'; end if;
      src := coalesce(nullif(r->>'source', ''), 'other');
      via := coalesce((select label from lead_sources where id = src), 'Other')
        || coalesce(': "' || nullif(btrim(r->>'message'), '') || '"', '');

      select id, name into c_id, c_name from contacts where phone = ph;
      if c_id is null then
        insert into contacts (name, phone, email, kind, created_by)
        values (coalesce(nullif(btrim(r->>'name'), ''), 'Unknown'), ph, nullif(btrim(r->>'email'), ''), 'lead', actor)
        returning id, name into c_id, c_name;
      end if;

      select id into l_id from leads where contact_id = c_id and status !~ '-(won|lost)$' limit 1;
      if l_id is not null then
        update leads set updated_at = now() where id = l_id;
        insert into lead_activities (lead_id, type, body, actor_id) values (l_id, 'enquiry', 'Enquired again via ' || via, actor);
        result := result || jsonb_build_object('id', l_id, 'created', false);
        continue;
      end if;

      select id into pl from pipelines where id = r->>'pipeline_id';
      if pl is null then select id into pl from pipelines order by position limit 1; end if;
      select id into assignee from profiles where active and id::text = r->>'assigned_to';
      assignee := coalesce(assignee, owner_id);
      select coalesce(array_agg(x), '{}') into props from jsonb_array_elements_text(
        case when jsonb_typeof(r->'property_ids') = 'array' then r->'property_ids' else '[]' end) x where x <> '';
      -- A sheet's Date column becomes the lead's origin date. Staff only: a public form can't backdate,
      -- and nobody can date a lead in the future.
      born := least(coalesce(case when actor is not null then nullif(r->>'created_at', '')::timestamptz end, now()), now());

      insert into leads (contact_id, source, pipeline_id, status, property_ids, property_interest, locality, project, lead_type,
                         budget_min, budget_max, city, assigned_to, external_ref, referral_detail, notes, raw_payload, created_at)
      values (c_id, src, pl, pl || '-new', props, nullif(r->>'property_interest', ''), nullif(r->>'locality', ''),
              nullif(r->>'project', ''), nullif(r->>'lead_type', ''),
              nullif(r->>'budget_min', '')::numeric, nullif(r->>'budget_max', '')::numeric, nullif(r->>'city', ''),
              assignee, nullif(r->>'external_ref', ''),
              case when src in ('referral', 'sales_form') then nullif(btrim(r->>'referral_detail'), '') end,
              coalesce(btrim(r->>'notes'), ''), r->'raw_payload', born)
      returning id into l_id;
      insert into lead_activities (lead_id, type, body, actor_id, created_at) values (l_id, 'created', 'Lead captured from ' || via, actor, born);

      -- Portal leads get a first call booked for 10 AM IST the next day so nothing sits untouched.
      if src = '99acres' and assignee is not null then
        due := (date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day 10 hours') at time zone 'Asia/Kolkata';
        insert into tasks (title, kind, lead_id, property_id, assigned_to, due_at)
        values ('Call ' || c_name || ' (99acres)', 'call', l_id, props[1], assignee, due);
        insert into lead_activities (lead_id, type, body, actor_id)
        values (l_id, 'follow_up', 'Follow-up scheduled for ' || to_char(due at time zone 'Asia/Kolkata', 'DD Mon YYYY, HH12:MI AM'), null);
      end if;

      result := result || jsonb_build_object('id', l_id, 'created', true);
    exception when others then
      result := result || jsonb_build_object('error', sqlerrm);
    end;
  end loop;
  return result;
end $$;
grant execute on function capture_leads(jsonb) to anon, authenticated;

-- ───────────────────────── 9. ROW LEVEL SECURITY ─────────────────────────
-- Mirrors the canSee* rules in src/lib/rules.ts. Sales users are data entry only: they read and edit
-- their assigned leads, log activities on them and manage their own tasks and tickets.

do $$ declare t text; p record; begin
  foreach t in array array['profiles','pipelines','stages','lead_sources','contacts','properties','leads','lead_activities',
    'lead_assignment_history','lead_groups','lead_group_members','tasks','tickets','doc_folders','documents','goals','audit_log','wa_groups','wa_chats'] loop
    execute format('alter table %I enable row level security', t);
    for p in select policyname from pg_policies where schemaname = 'public' and tablename = t loop
      execute format('drop policy %I on %I', p.policyname, t);
    end loop;
  end loop;
end $$;

-- Profiles. A user flagged to change their password is not staff, but still reads their own row to see the flag.
create policy read on profiles for select to authenticated using (is_staff() or id = auth.uid());
create policy add on profiles for insert to authenticated with check (is_admin());
create policy edit on profiles for update to authenticated using (id = auth.uid() or is_admin());

-- Pipelines, stages, lead sources
create policy read on pipelines for select to authenticated using (is_staff());
create policy write on pipelines for all to authenticated using (is_manager()) with check (is_manager());
create policy read on stages for select to authenticated using (is_staff());
create policy write on stages for all to authenticated using (is_manager()) with check (is_manager());
create policy read on lead_sources for select to authenticated using (is_staff());
create policy write on lead_sources for all to authenticated using (is_manager()) with check (is_manager());

-- Properties. The public property page and sales form read listed properties without signing in.
create policy read on properties for select to anon, authenticated using (is_public or is_staff());
create policy add on properties for insert to authenticated with check (is_manager());
create policy edit on properties for update to authenticated using (is_manager());
create policy remove on properties for delete to authenticated using (is_manager());

-- Leads. A sales insert must be assigned to themselves; a sales update cannot move the lead.
create policy see on leads for select to authenticated using (is_manager() or assigned_to = auth.uid());
create policy add on leads for insert to authenticated with check (is_manager() or (is_staff() and assigned_to = auth.uid()));
create policy edit on leads for update to authenticated
  using (is_manager() or assigned_to = auth.uid())
  with check (is_manager() or assigned_to = auth.uid());
create policy remove on leads for delete to authenticated using (is_manager());

-- Contacts. Contacts cascade to their leads, so a rep may only delete a contact they added
-- when no other rep owns a lead on it.
create policy see on contacts for select to authenticated
  using (is_manager() or created_by = auth.uid() or exists (select 1 from leads l where l.contact_id = contacts.id and (is_manager() or l.assigned_to = auth.uid())));
create policy add on contacts for insert to authenticated with check (is_staff());
create policy edit on contacts for update to authenticated
  using (is_manager() or created_by = auth.uid() or exists (select 1 from leads l where l.contact_id = contacts.id and (is_manager() or l.assigned_to = auth.uid())));
create policy remove on contacts for delete to authenticated
  using (is_manager() or (created_by = auth.uid() and not exists (
    select 1 from leads l where l.contact_id = contacts.id and l.assigned_to is distinct from auth.uid())));

-- Lead activities. Sales add and read, never edit or delete: call history is permanent.
create policy see on lead_activities for select to authenticated
  using (is_manager() or exists (select 1 from leads l where l.id = lead_id and l.assigned_to = auth.uid()));
create policy add on lead_activities for insert to authenticated
  with check (is_manager() or exists (select 1 from leads l where l.id = lead_id and l.assigned_to = auth.uid()));
create policy edit on lead_activities for update to authenticated using (is_manager());
create policy remove on lead_activities for delete to authenticated using (is_manager());

-- Assignment history: written by trigger only.
create policy read on lead_assignment_history for select to authenticated using (is_manager() or assigned_to = auth.uid());

-- Lead groups
create policy read on lead_groups for select to authenticated using (is_staff());
create policy add on lead_groups for insert to authenticated with check (is_manager());
create policy edit on lead_groups for update to authenticated using (is_manager());
create policy remove on lead_groups for delete to authenticated using (is_manager());
create policy read on lead_group_members for select to authenticated using (is_staff());
create policy add on lead_group_members for insert to authenticated with check (is_manager());
create policy remove on lead_group_members for delete to authenticated using (is_manager());

-- Tasks
create policy see on tasks for select to authenticated using (is_manager() or assigned_to = auth.uid());
create policy add on tasks for insert to authenticated with check (is_staff() and (is_manager() or assigned_to = auth.uid()));
create policy edit on tasks for update to authenticated using (is_manager() or assigned_to = auth.uid());
create policy remove on tasks for delete to authenticated using (is_manager() or assigned_to = auth.uid());

-- Tickets
create policy see on tickets for select to authenticated using (is_manager() or raised_by = auth.uid() or assigned_to = auth.uid());
create policy add on tickets for insert to authenticated with check (is_staff() and (raised_by = auth.uid() or is_manager()));
create policy edit on tickets for update to authenticated using (is_manager() or raised_by = auth.uid() or assigned_to = auth.uid());
create policy remove on tickets for delete to authenticated using (is_manager() or raised_by = auth.uid());

-- Documents & folders: managers only (the sales UI never uses them).
create policy manager on doc_folders for all to authenticated using (is_manager()) with check (is_manager());
create policy see on documents for select to authenticated using (is_manager());
create policy add on documents for insert to authenticated with check (is_manager());
create policy edit on documents for update to authenticated using (is_manager());
create policy remove on documents for delete to authenticated using (is_manager());

-- WhatsApp inbox: managers only, like documents.
create policy manager on wa_groups for all to authenticated using (is_manager()) with check (is_manager());
create policy manager on wa_chats for all to authenticated using (is_manager()) with check (is_manager());

-- Goals: everyone reads the team goal and their own; only managers write.
create policy read on goals for select to authenticated using (is_manager() or user_id = auth.uid() or user_id is null);
create policy add on goals for insert to authenticated with check (is_manager());
create policy edit on goals for update to authenticated using (is_manager());
create policy remove on goals for delete to authenticated using (is_manager());

-- Audit log: admins and the owner only.
create policy read on audit_log for select to authenticated using (is_admin());

-- ───────────────────────── 10. FILE STORAGE ─────────────────────────
-- Private bucket. A file is readable only if its documents row is (that check runs under documents' RLS).

insert into storage.buckets (id, name, public) values ('documents', 'documents', false) on conflict do nothing;
drop policy if exists "crm docs read" on storage.objects;
drop policy if exists "crm docs upload" on storage.objects;
drop policy if exists "crm docs delete" on storage.objects;
create policy "crm docs read" on storage.objects for select to authenticated
  using (bucket_id = 'documents' and exists (select 1 from public.documents d where d.storage_path = objects.name));
create policy "crm docs upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'documents' and public.is_manager());
create policy "crm docs delete" on storage.objects for delete to authenticated
  using (bucket_id = 'documents' and exists (select 1 from public.documents d where d.storage_path = objects.name
         and (public.is_manager() or d.uploaded_by = auth.uid())));

-- Public bucket for ticket screenshots: the Google Form and the email link to them, so anyone with a
-- link can open one (paths are random UUIDs). Any staff member may upload; nobody may list or delete.
insert into storage.buckets (id, name, public) values ('ticket-images', 'ticket-images', true) on conflict do nothing;
drop policy if exists "crm ticket images upload" on storage.objects;
create policy "crm ticket images upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'ticket-images' and public.is_staff());

-- Public bucket for property photos: the public listing pages show them. Managers upload. Photos used to
-- sit inline in properties.images as data URLs, which every full-table read downloaded again.
insert into storage.buckets (id, name, public) values ('property-images', 'property-images', true) on conflict do nothing;
drop policy if exists "crm property images upload" on storage.objects;
create policy "crm property images upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'property-images' and public.is_manager());

-- Make the API see new tables and columns immediately (avoids PGRST205 "not in the schema cache").
notify pgrst, 'reload schema';
