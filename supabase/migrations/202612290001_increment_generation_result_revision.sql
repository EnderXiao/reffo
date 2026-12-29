-- Supabase parity with the SQLite worker: every committed generation result
-- (analysis/matching/optimized history snapshot) and every finished interview
-- transition must advance result_revision. Otherwise the client result page sees
-- the same revision 0 for every SSE update and ignores the new history snapshot,
-- leaving only the initial analysis rendered until the page is re-entered.

create or replace function public.commit_resume_generation_job(
  p_owner_id uuid, p_job_id text, p_lease text, p_stage text, p_next jsonb, p_history jsonb
) returns jsonb language plpgsql security definer set search_path=public as $$
declare job public.resume_generation_jobs; history_key text; saved jsonb; enqueue_interview boolean := false;
begin
  select * into job from public.resume_generation_jobs where user_id=p_owner_id and id=p_job_id for update;
  if not found then return '{}'::jsonb; end if;
  history_key := coalesce(job.history_id, 'JD-' || job.id);
  if p_next->>'history_id' is distinct from history_key then return '{}'::jsonb; end if;
  if job.status='completed' and p_next->>'status'='completed' and exists (
    select 1 from public.resume_history_commits where owner_id=p_owner_id and history_id=history_key
      and commit_id=p_history->>'p_commit_id' and request_digest=p_history->>'p_request_digest'
  ) then return jsonb_build_object('job',to_jsonb(job)); end if;
  if job.status<>'running' or job.stage is distinct from p_stage or p_lease is null
    or job.lease_token is distinct from p_lease or job.lease_expires_at <= clock_timestamp() then return '{}'::jsonb; end if;
  if p_next->>'status' not in ('running','completed') then raise exception 'invalid generation transition'; end if;
  if p_history is not null then
    if p_history#>>'{p_record,id}' is distinct from history_key then raise exception 'generation history mismatch'; end if;
    if exists (select 1 from public.resume_histories where user_id=p_owner_id and id=history_key and btrim(optimized_content)<>'') then
      return jsonb_build_object('conflict','version');
    end if;
    saved := public.commit_resume_history(p_owner_id,p_history->'p_record',p_history->>'p_commit_id',
      p_history->>'p_request_digest',nullif(p_history->'p_expected','null'::jsonb),p_history->'p_tasks',
      p_source_digest => p_history->>'p_source_digest');
    if saved ? 'conflict' then return saved; end if;
    if saved#>>'{record,id}' is distinct from history_key then raise exception 'generation history commit missing'; end if;
    enqueue_interview := coalesce(saved#>>'{record,process_result,server_interview_task}' ~ '^[a-f0-9]{64}$', false);
  elsif not exists (select 1 from public.resume_histories where user_id=p_owner_id and id=history_key) then
    return '{}'::jsonb;
  end if;
  if p_next ? 'interviewRecovery' then
    update public.resume_histories set process_result=jsonb_set(process_result,'{server_interview_task}',
      to_jsonb(p_next#>>'{interviewRecovery,version}')),
      progress=jsonb_set(coalesce(progress,'{}'::jsonb),'{interview}','"pending"'::jsonb), updated_at=clock_timestamp()
    where user_id=p_owner_id and id=history_key and updated_at=(p_next#>>'{interviewRecovery,expectedUpdatedAt}')::timestamptz
      and process_result#>>'{server_interview_basis,version}'='interview-generation-basis-v1'
      and process_result->>'server_interview_task' is null and process_result->'interview' is null;
    if not found then return jsonb_build_object('conflict','version'); end if;
    enqueue_interview := true;
  end if;
  update public.resume_generation_jobs set stage=p_next->>'stage', status=p_next->>'status',
    payload=p_next->'payload', history_id=history_key, error=null,
    lease_token=case when p_next->>'status'='completed' then null else job.lease_token end,
    interview_status=case when enqueue_interview then coalesce(job.interview_status,'pending') else job.interview_status end,
    interview_available_at=case when enqueue_interview and job.interview_status is null
      then clock_timestamp() else job.interview_available_at end,
    result_revision = result_revision + 1,
    updated_at=clock_timestamp()
    where user_id=p_owner_id and id=p_job_id returning * into job;
  return jsonb_build_object('job',to_jsonb(job));
end;
$$;

create or replace function public.finish_resume_generation_interview(
  p_owner_id uuid, p_job_id text, p_lease text, p_status text, p_result jsonb
) returns jsonb language plpgsql security definer set search_path=public as $$
declare job public.resume_generation_jobs; history public.resume_histories;
begin
  if p_status not in ('done','failed','unavailable') or (p_status='done' and jsonb_typeof(p_result) is distinct from 'object')
    then raise exception 'invalid interview transition'; end if;
  select * into job from public.resume_generation_jobs where user_id=p_owner_id and id=p_job_id
    and status='completed' and interview_status='running' and interview_lease_token=p_lease
    and interview_available_at>clock_timestamp() for update;
  if not found then return '{}'::jsonb; end if;
  select * into history from public.resume_histories where user_id=p_owner_id and id=job.history_id for update;
  if job.interview_available_at<=clock_timestamp() then return '{}'::jsonb; end if;
  if not found or history.process_result->>'server_interview_task' is null then
    p_status := 'unavailable';
  elsif jsonb_typeof(history.process_result->'interview')='object' then
    p_status := 'done';
  else
    update public.resume_histories set
      process_result=case when p_status='done' then jsonb_set(process_result,'{interview}',p_result) else process_result end,
      progress=jsonb_set(coalesce(progress,'{}'::jsonb),'{interview}',to_jsonb(case when p_status='done' then 'done' else 'failed' end)),
      updated_at=case when p_status='done' then updated_at else clock_timestamp() end
      where user_id=p_owner_id and id=job.history_id;
  end if;
  update public.resume_generation_jobs set interview_status=p_status,interview_lease_token=null,interview_available_at=null,
    result_revision = result_revision + 1,
    updated_at=clock_timestamp() where user_id=p_owner_id and id=p_job_id returning * into job;
  return jsonb_build_object('job',to_jsonb(job));
end;
$$;
revoke all on function public.commit_resume_generation_job(uuid,text,text,text,jsonb,jsonb),
  public.finish_resume_generation_interview(uuid,text,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.commit_resume_generation_job(uuid,text,text,text,jsonb,jsonb),
  public.finish_resume_generation_interview(uuid,text,text,text,jsonb) to service_role;
