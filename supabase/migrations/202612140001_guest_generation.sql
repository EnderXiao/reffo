-- Isolated short-lived anonymous generation capabilities and jobs.
create table if not exists public.guest_generation_sessions (
  id uuid primary key,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  risk_key_hash text,
  binding_digest text,
  job_id text unique,
  claimed_by uuid references auth.users(id) on delete set null,
  retry_count integer not null default 0 check (retry_count between 0 and 1),
  parse_hash text,
  parse_id text,
  parse_status text check (parse_status in ('reserved','completed','failed')),
  parse_result jsonb,
  parse_error text,
  parse_started_at timestamptz,
  claim_context text,
  claim_context_expires_at timestamptz
);
create index if not exists guest_generation_sessions_expiry on public.guest_generation_sessions(expires_at);
create index if not exists guest_generation_sessions_risk on public.guest_generation_sessions(risk_key_hash, created_at desc);

create table if not exists public.guest_generation_rate_limits (
  scope_key text not null,
  window_kind text not null check (window_kind in ('hour','day')),
  window_start timestamptz not null,
  used_count integer not null check (used_count >= 0),
  primary key (scope_key, window_kind, window_start)
);
create index if not exists guest_generation_rate_limits_expiry on public.guest_generation_rate_limits(window_start);

create table if not exists public.guest_generation_jobs (
  id text primary key,
  session_id uuid not null references public.guest_generation_sessions(id) on delete cascade,
  principal_kind text not null default 'guest' check (principal_kind = 'guest'),
  user_id text not null,
  status text not null check (status in ('queued','running','completed','failed','cancelled')),
  stage text not null check (stage in ('analysis','matching','optimized','interview','saving')),
  substage text,
  version integer not null default 1,
  result_revision integer not null default 0,
  claimed_by uuid references auth.users(id) on delete set null,
  background boolean not null default false,
  read_at timestamptz,
  confirmed_at timestamptz,
  history_id text,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  lease_token text,
  lease_expires_at timestamptz not null default now(),
  quota_charged boolean not null default true,
  payload jsonb not null,
  binding_digest text not null,
  retry_count integer not null default 0 check (retry_count between 0 and 1),
  expires_at timestamptz not null
);
create unique index if not exists guest_generation_jobs_session on public.guest_generation_jobs(session_id);
create index if not exists guest_generation_jobs_pending on public.guest_generation_jobs(status, lease_expires_at, created_at);
create index if not exists guest_generation_jobs_owner on public.guest_generation_jobs(user_id, created_at desc);
create index if not exists guest_generation_jobs_expiry on public.guest_generation_jobs(expires_at);

-- Extra database-only ownership, binding and TTL fields remain private to the repository mapper.
alter table public.resume_generation_jobs add column if not exists principal_kind text not null default 'user' check (principal_kind in ('user','guest'));
alter table public.resume_generation_jobs add column if not exists version integer not null default 1;
alter table public.resume_generation_jobs add column if not exists substage text check (substage is null or substage in ('resume_analysis','job_analysis','matching','generation','interview','saving'));
alter table public.resume_generation_jobs add column if not exists result_revision integer not null default 0;
alter table public.resume_generation_jobs add column if not exists claimed_by uuid references auth.users(id) on delete set null;
-- Guest session/binding/retry/TTL columns live only on the isolated guest tables.

alter table public.guest_generation_sessions enable row level security;
alter table public.guest_generation_rate_limits enable row level security;
alter table public.guest_generation_jobs enable row level security;
revoke all on public.guest_generation_sessions, public.guest_generation_rate_limits, public.guest_generation_jobs from anon, authenticated;
grant select, insert, update, delete on public.guest_generation_sessions, public.guest_generation_rate_limits, public.guest_generation_jobs to service_role;

create or replace function public.issue_guest_generation_session(p_session jsonb, p_limits jsonb)
returns setof public.guest_generation_sessions
language plpgsql security definer set search_path = public as $$
declare
  now_at timestamptz := now();
  hour_start timestamptz := date_trunc('hour', now());
  day_start timestamptz := date_trunc('day', now());
  risk_hash text := nullif(p_session->>'risk_key_hash','');
  v_scope text;
  v_used integer;
  v_hour_cap integer;
  v_day_cap integer;
begin
  if p_session->>'id' is null or p_session->>'token_hash' is null or p_session->>'expires_at' is null then
    raise exception 'invalid guest session';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('guest-generation:global', 0));
  if risk_hash is not null then perform pg_advisory_xact_lock(hashtextextended('guest-generation:risk:' || risk_hash, 0)); end if;
  for v_scope in select unnest(array['global', case when risk_hash is null then null else 'risk:' || risk_hash end]) loop
    if v_scope is null then continue; end if;
    v_hour_cap := case when v_scope = 'global' then (p_limits->>'globalHourlyCap')::integer else (p_limits->>'riskHourlyCap')::integer end;
    v_day_cap := case when v_scope = 'global' then (p_limits->>'globalDailyCap')::integer else (p_limits->>'riskDailyCap')::integer end;
    select used_count into v_used from guest_generation_rate_limits where scope_key=v_scope and window_kind='hour' and window_start=hour_start;
    if coalesce(v_used,0) >= v_hour_cap then return; end if;
    select used_count into v_used from guest_generation_rate_limits where scope_key=v_scope and window_kind='day' and window_start=day_start;
    if coalesce(v_used,0) >= v_day_cap then return; end if;
  end loop;
  for v_scope in select unnest(array['global', case when risk_hash is null then null else 'risk:' || risk_hash end]) loop
    if v_scope is null then continue; end if;
    insert into guest_generation_rate_limits(scope_key,window_kind,window_start,used_count) values(v_scope,'hour',hour_start,1)
      on conflict(scope_key,window_kind,window_start) do update set used_count=guest_generation_rate_limits.used_count+1;
    insert into guest_generation_rate_limits(scope_key,window_kind,window_start,used_count) values(v_scope,'day',day_start,1)
      on conflict(scope_key,window_kind,window_start) do update set used_count=guest_generation_rate_limits.used_count+1;
  end loop;
  return query insert into guest_generation_sessions(id,token_hash,created_at,expires_at,risk_key_hash)
    values((p_session->>'id')::uuid,p_session->>'token_hash',now_at,(p_session->>'expires_at')::timestamptz,risk_hash) returning *;
end; $$;

create or replace function public.create_guest_generation_job(p_session_id uuid, p_token_hash text, p_binding_digest text, p_job jsonb)
returns setof public.guest_generation_jobs
language plpgsql security definer set search_path = public as $$
declare sess public.guest_generation_sessions; existing public.guest_generation_jobs; requested_id text; expires_at_value timestamptz;
begin
  requested_id := p_job->>'id';
  expires_at_value := (p_job->>'expires_at')::timestamptz;
  if requested_id is null or requested_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' or (p_job->>'user_id') is distinct from ('guest:'||p_session_id::text) or p_job->'payload' is null or expires_at_value is null then
    raise exception 'invalid guest job';
  end if;
  select * into sess from guest_generation_sessions where id=p_session_id and token_hash=p_token_hash and expires_at>now() for update;
  if not found then raise exception 'guest capability unavailable'; end if;
  if sess.job_id is not null then
    if sess.job_id <> requested_id or sess.binding_digest is distinct from p_binding_digest then raise exception 'guest capability already consumed'; end if;
    select * into existing from guest_generation_jobs where id=sess.job_id and session_id=sess.id and binding_digest=p_binding_digest and expires_at>now();
    if not found then raise exception 'guest job expired'; end if;
    return next existing; return;
  end if;
  if sess.binding_digest is not null and sess.binding_digest <> p_binding_digest then raise exception 'guest input binding mismatch'; end if;
  insert into guest_generation_jobs(id,session_id,principal_kind,user_id,status,stage,substage,version,result_revision,claimed_by,background,read_at,confirmed_at,history_id,error,created_at,updated_at,lease_token,lease_expires_at,quota_charged,payload,binding_digest,retry_count,expires_at)
  values(requested_id,p_session_id,'guest','guest:'||p_session_id::text,'queued','analysis','resume_analysis',1,0,null,false,null,null,null,null,now(),now(),null,now(),true,
    p_job->'payload',p_binding_digest,0,expires_at_value) returning * into existing;
  update guest_generation_sessions set job_id=existing.id,binding_digest=p_binding_digest where id=p_session_id;
  return next existing;
end; $$;

create or replace function public.claim_guest_generation_job(p_now timestamptz, p_lease_token text, p_lease_expires_at timestamptz)
returns setof public.guest_generation_jobs
language sql security definer set search_path = public as $$
  with candidate as (
    select id from public.guest_generation_jobs
    where principal_kind='guest' and claimed_by is null and status in ('queued','running') and lease_expires_at < p_now and expires_at > p_now
    order by created_at for update skip locked limit 1
  )
  update public.guest_generation_jobs j set status='running',lease_token=p_lease_token,lease_expires_at=p_lease_expires_at,updated_at=p_now,version=version+1
  from candidate where j.id=candidate.id and j.principal_kind='guest' and j.claimed_by is null returning j.*;
$$;

create or replace function public.retry_guest_generation_job(p_session_id uuid, p_token_hash text, p_job_id text, p_changes jsonb)
returns setof public.guest_generation_jobs
language plpgsql security definer set search_path = public as $$
declare sess public.guest_generation_sessions; job public.guest_generation_jobs; now_at timestamptz := now();
begin
  select * into sess from guest_generation_sessions where id=p_session_id and token_hash=p_token_hash and expires_at>now_at for update;
  if not found or sess.claimed_by is not null or sess.job_id is distinct from p_job_id or sess.retry_count >= 1 then return; end if;
  select * into job from guest_generation_jobs where id=p_job_id and session_id=p_session_id and (status='failed' or (status='completed' and jsonb_typeof(payload->'interviewFailure')='object')) and claimed_by is null and retry_count=0 and expires_at>now_at for update;
  if not found or job.retry_count >= 1 then return; end if;
  update guest_generation_sessions set retry_count=retry_count+1 where id=p_session_id;
  return query update guest_generation_jobs set status='queued',error=null,lease_token=null,lease_expires_at=now_at,updated_at=now_at,
    stage=coalesce(p_changes->>'stage',stage),substage=coalesce(p_changes->>'substage',substage),payload=coalesce(p_changes->'payload',payload),retry_count=1,version=version+1
    where id=p_job_id and session_id=p_session_id and retry_count=0 and claimed_by is null
      and (status='failed' or (status='completed' and jsonb_typeof(payload->'interviewFailure')='object')) returning *;
end; $$;

create or replace function public.claim_guest_generation_job_owner(p_session_id uuid,p_token_hash text,p_job_id text,p_user_id uuid,p_binding_digest text,p_now timestamptz)
returns table(claimed boolean) language plpgsql security definer set search_path=public as $$
declare sess public.guest_generation_sessions; job public.guest_generation_jobs; updated_count integer; session_count integer;
begin
  select * into sess from guest_generation_sessions where id=p_session_id and token_hash=p_token_hash and job_id=p_job_id and binding_digest=p_binding_digest and expires_at>p_now for update;
  if not found then return query select false; return; end if;
  select * into job from guest_generation_jobs where id=p_job_id and session_id=p_session_id and principal_kind='guest' and user_id=('guest:'||p_session_id::text) and binding_digest=p_binding_digest and expires_at>p_now for update;
  if not found or job.status not in ('completed','failed') or btrim(coalesce(job.payload#>>'{optimized,optimized_resume}',''))='' then return query select false; return; end if;
  if sess.claimed_by is not null then return query select (sess.claimed_by=p_user_id and job.claimed_by=p_user_id); return; end if;
  if job.claimed_by is not null then return query select false; return; end if;
  update guest_generation_jobs set claimed_by=p_user_id,version=version+1,updated_at=p_now where id=p_job_id and session_id=p_session_id and principal_kind='guest' and claimed_by is null;
  get diagnostics updated_count = row_count;
  if updated_count <> 1 then return query select false; return; end if;
  update guest_generation_sessions set claimed_by=p_user_id where id=p_session_id and claimed_by is null;
  get diagnostics session_count = row_count;
  if session_count <> 1 then raise exception 'guest claim session CAS failed'; end if;
  return query select true;
end; $$;

create or replace function public.reserve_guest_generation_parse(p_session_id uuid, p_token_hash text, p_file_hash text, p_parse_id text, p_stale_ms bigint default 300000)
returns table(parse_id text, reserved boolean)
language plpgsql security definer set search_path = public as $$
declare sess public.guest_generation_sessions; now_at timestamptz := now();
begin
  select * into sess from guest_generation_sessions where id=p_session_id and token_hash=p_token_hash and expires_at>now_at for update;
  if not found then return query select null::text,false; return; end if;
  if sess.parse_hash is not null then
    if sess.parse_hash is distinct from p_file_hash then return query select null::text,false; return; end if;
    -- An interrupted paid call has uncertain outcome: fail closed, never charge a second OCR call.
    if sess.parse_status='reserved' and coalesce(sess.parse_started_at,sess.created_at) + (greatest(300000,p_stale_ms)*interval '1 millisecond') < now_at then
      update guest_generation_sessions set parse_status='failed',parse_error='OCR_INTERRUPTED' where id=p_session_id and parse_status='reserved';
      sess.parse_status := 'failed';
    end if;
    if sess.parse_status='failed' then return query select sess.parse_id,false; return; end if;
    return query select sess.parse_id,false; return;
  end if;
  update guest_generation_sessions set parse_hash=p_file_hash,parse_id=p_parse_id,parse_status='reserved',parse_started_at=now_at,parse_result=null,parse_error=null where id=p_session_id;
  return query select p_parse_id,true;
end; $$;


create or replace function public.complete_guest_generation_parse(p_session_id uuid,p_token_hash text,p_file_hash text,p_parse_id text,p_result jsonb)
returns boolean language plpgsql security definer set search_path=public as $$
declare changed integer;
begin
  update guest_generation_sessions set parse_status='completed',parse_result=p_result,parse_error=null
    where id=p_session_id and token_hash=p_token_hash and parse_hash=p_file_hash and parse_id=p_parse_id
      and parse_status='reserved' and expires_at>now();
  get diagnostics changed=row_count;
  return changed=1;
end; $$;

create or replace function public.fail_guest_generation_parse(p_session_id uuid,p_token_hash text,p_file_hash text,p_parse_id text,p_error text)
returns boolean language plpgsql security definer set search_path=public as $$
declare changed integer;
begin
  update guest_generation_sessions set parse_status='failed',parse_result=null,parse_error=left(coalesce(p_error,'OCR_FAILED'),80)
    where id=p_session_id and token_hash=p_token_hash and parse_hash=p_file_hash and parse_id=p_parse_id
      and parse_status='reserved' and expires_at>now();
  get diagnostics changed=row_count;
  return changed=1;
end; $$;

create or replace function public.begin_guest_generation_claim(p_session_id uuid,p_token_hash text,p_job_id text,p_user_id uuid,p_binding_digest text,p_now timestamptz,p_lease_until timestamptz)
returns table(acquired boolean,claimed_by uuid,claim_context text)
language plpgsql security definer set search_path=public as $$
declare sess public.guest_generation_sessions;
begin
  select * into sess from guest_generation_sessions where id=p_session_id and token_hash=p_token_hash
    and job_id=p_job_id and binding_digest=p_binding_digest and expires_at>p_now for update;
  if not found then return query select false,null::uuid,null::text; return; end if;
  if sess.claimed_by is not null and sess.claimed_by<>p_user_id then return query select false,sess.claimed_by,null::text; return; end if;
  if sess.claim_context is not null and sess.claim_context_expires_at>p_now then
    return query select false,sess.claimed_by,null::text; return;
  end if;
  update guest_generation_sessions set claim_context=gen_random_uuid()::text,claim_context_expires_at=p_lease_until
    where id=p_session_id returning * into sess;
  return query select true,sess.claimed_by,sess.claim_context;
end; $$;

create or replace function public.update_generation_interview_sidecar(
  p_owner_id uuid,p_history_id text,p_expected_updated_at timestamptz,
  p_expected_process_result jsonb,p_process_metadata jsonb,p_progress jsonb
) returns jsonb language plpgsql security definer set search_path=public as $$
declare current_row public.resume_histories; next_process jsonb;
begin
  select * into current_row from public.resume_histories
    where user_id=p_owner_id and id=p_history_id for update;
  if not found or current_row.updated_at is distinct from p_expected_updated_at
    or current_row.process_result is distinct from p_expected_process_result then
    return jsonb_build_object('conflict','version');
  end if;
  -- Existing keys are authoritative; only add metadata missing from the stored projection.
  next_process:=coalesce(p_process_metadata,'{}'::jsonb)||coalesce(current_row.process_result,'{}'::jsonb);
  update public.resume_histories set process_result=next_process,progress=p_progress,updated_at=now()
    where user_id=p_owner_id and id=p_history_id returning * into current_row;
  return jsonb_build_object('record',to_jsonb(current_row));
end; $$;


-- Worker origin is private and cannot be forged through resume_histories RLS writes.
create table if not exists public.resume_generation_history_origins (
  owner_id uuid not null references auth.users(id) on delete cascade, job_id text not null, history_id text not null,
  input_digest text not null check(input_digest ~ '^[a-f0-9]{64}$'), created_at timestamptz not null default now(),
  primary key(owner_id,job_id), unique(owner_id,history_id),
  foreign key(owner_id,history_id) references public.resume_histories(user_id,id) on delete cascade
);
alter table public.resume_generation_history_origins enable row level security;
revoke all on public.resume_generation_history_origins from public,anon,authenticated;
grant select,insert,update,delete on public.resume_generation_history_origins to service_role;

create or replace function public.commit_generated_resume_history(p_owner_id uuid,p_job_id text,p_input_digest text,p_record jsonb,p_tasks jsonb,p_source_digest text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare current_row public.resume_histories; new_record public.resume_histories; commit_result jsonb; origin public.resume_generation_history_origins;
begin
  if p_owner_id is null or p_job_id is null or p_input_digest is null or p_record->>'user_id' is distinct from p_owner_id::text or p_record->>'id' is distinct from 'JD-'||p_job_id
    or p_input_digest !~ '^[a-f0-9]{64}$' then return jsonb_build_object('conflict','origin'); end if;
  perform pg_advisory_xact_lock(hashtextextended('generation-history:'||p_owner_id::text||':'||p_job_id,0));
  select * into origin from public.resume_generation_history_origins where owner_id=p_owner_id and job_id=p_job_id for update;
  if found then
    if origin.history_id is distinct from p_record->>'id' or origin.input_digest is distinct from p_input_digest then return jsonb_build_object('conflict','origin'); end if;
    select * into current_row from public.resume_histories where user_id=p_owner_id and id=origin.history_id for update;
    if not found then return jsonb_build_object('conflict','origin'); end if;
    return jsonb_build_object('record',to_jsonb(current_row));
  end if;
  -- A unique insert arbitrates same-ID races against manual saves; never upsert a generated body.
  new_record:=jsonb_populate_record(null::public.resume_histories,p_record);
  insert into public.resume_histories select new_record.* on conflict do nothing returning * into current_row;
  if not found then return jsonb_build_object('conflict','origin'); end if;
  insert into public.resume_generation_history_origins(owner_id,job_id,history_id,input_digest) values(p_owner_id,p_job_id,current_row.id,p_input_digest);
  -- Reuse review/ack outbox transaction; marker and body roll back together on any failure.
  commit_result:=public.commit_resume_history(p_owner_id,to_jsonb(current_row),'generation-origin-'||p_job_id,p_input_digest,
    jsonb_build_object('updatedAt',current_row.updated_at,'documentId',current_row.process_result#>'{optimized,completion_document,documentId}',
      'revision',current_row.process_result#>'{optimized,completion_document,revision}','resolvedDigest',current_row.process_result#>'{optimized,resolved_action_plan,resolvedDigest}'),
    p_tasks,259200000,p_source_digest);
  if commit_result ? 'conflict' then raise exception 'generated history acknowledgement conflict'; end if;
  return jsonb_build_object('record',to_jsonb(current_row));
end; $$;

revoke all on function public.issue_guest_generation_session(jsonb,jsonb), public.create_guest_generation_job(uuid,text,text,jsonb), public.claim_guest_generation_job(timestamptz,text,timestamptz), public.retry_guest_generation_job(uuid,text,text,jsonb), public.claim_guest_generation_job_owner(uuid,text,text,uuid,text,timestamptz), public.reserve_guest_generation_parse(uuid,text,text,text,bigint) from public, anon, authenticated;
grant execute on function public.issue_guest_generation_session(jsonb,jsonb), public.create_guest_generation_job(uuid,text,text,jsonb), public.claim_guest_generation_job(timestamptz,text,timestamptz), public.retry_guest_generation_job(uuid,text,text,jsonb), public.claim_guest_generation_job_owner(uuid,text,text,uuid,text,timestamptz), public.reserve_guest_generation_parse(uuid,text,text,text,bigint) to service_role;
revoke all on function public.complete_guest_generation_parse(uuid,text,text,text,jsonb), public.fail_guest_generation_parse(uuid,text,text,text,text), public.begin_guest_generation_claim(uuid,text,text,uuid,text,timestamptz,timestamptz), public.update_generation_interview_sidecar(uuid,text,timestamptz,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.complete_guest_generation_parse(uuid,text,text,text,jsonb), public.fail_guest_generation_parse(uuid,text,text,text,text), public.begin_guest_generation_claim(uuid,text,text,uuid,text,timestamptz,timestamptz), public.update_generation_interview_sidecar(uuid,text,timestamptz,jsonb,jsonb,jsonb) to service_role;
revoke all on function public.commit_generated_resume_history(uuid,text,text,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.commit_generated_resume_history(uuid,text,text,jsonb,jsonb,text) to service_role;

