import {expect,test} from 'bun:test'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

function isolated(script:string,provider='sqlite') {
  const dir=mkdtempSync(join(tmpdir(),'reffo-generation-origin-'))
  try {
    const result=Bun.spawnSync([process.execPath,'-e',script],{cwd:join(import.meta.dir,'../..'),env:{...process.env,APP_ENV:'local',DATABASE_PROVIDER:provider,AUTH_REQUIRED:'false',SUPABASE_URL:'http://127.0.0.1',SUPABASE_SECRET_KEY:'test-secret',SQLITE_DATABASE_PATH:join(dir,'history.sqlite'),HARNESS_DATABASE_PATH:join(dir,'harness.sqlite')},stdout:'pipe',stderr:'pipe'})
    expect({code:result.exitCode,stderr:result.stderr.toString()}).toEqual({code:0,stderr:''})
  }finally{rmSync(dir,{recursive:true,force:true})}
}
const fixture=String.raw`
  import assert from 'node:assert/strict'
  import {createCanonicalDigest} from './src/harness/run-context.ts'
  const owner={userId:'owner-origin',useServiceRole:true}
  const jobId='11111111-1111-4111-8111-111111111111',digest=createCanonicalDigest({resume:'source',jd:'target'})
  const input={id:'JD-'+jobId,company:'公司',position:'岗位',name:'候选人',created_at:new Date().toISOString(),quality_score:80,match_score:70,tags:[],resume_content:'source',jd_content:'target',optimized_content:'generated resume',server_generated:true,generation_origin:{jobId,inputDigest:digest},process_result:{analysis:{},optimized:{optimized_resume:'generated resume'}}}
`
test('SQLite provenance rejects manual same-ID rows and same-job different inputs atomically',()=>{isolated(fixture+String.raw`
  import {SqliteResumeHistoryRepository} from './src/repositories/resume-history-repository.sqlite.ts'
  import {getDatabase} from './src/repositories/database.ts'
  const repo=new SqliteResumeHistoryRepository()
  repo.save(owner,{...input,generation_origin:undefined,optimized_content:'manual resume'})
  assert.throws(()=>repo.saveGenerated(owner,jobId,digest,input),error=>error.code==='RESUME_GENERATION_ORIGIN_CONFLICT')
  assert.equal(repo.findById(owner,input.id).optimized_content,'manual resume')
  repo.delete(owner,input.id)
  const first=repo.saveGenerated(owner,jobId,digest,input)
  assert.equal(first.optimized_content,'generated resume')
  assert.throws(()=>repo.saveGenerated(owner,jobId,createCanonicalDigest('changed'),input),error=>error.code==='RESUME_GENERATION_ORIGIN_CONFLICT')
  assert.equal(getDatabase().query('SELECT input_digest FROM resume_generation_history_origins WHERE owner_id=? AND job_id=?').get(owner.userId,jobId).input_digest,digest)
  const edited={...input,generation_origin:undefined,optimized_content:'user edited resume',process_result:{analysis:{},optimized:{optimized_resume:'user edited resume'}}}
  repo.save(owner,edited)
  const replay=repo.saveGenerated(owner,jobId,digest,{...input,optimized_content:'old model resume'})
  assert.equal(replay.optimized_content,'user edited resume')
  assert.equal(repo.findGenerated(owner,jobId,digest).optimized_content,'user edited resume')
  assert.throws(()=>repo.saveGenerated({...owner,useServiceRole:false},jobId,digest,input),error=>error.code==='RESUME_GENERATION_ORIGIN_CONFLICT')
`)});
test('Supabase generated history uses one atomic service-only RPC and never blind-reads conflict rows',()=>{isolated(fixture+String.raw`
  import {SupabaseResumeHistoryRepository} from './src/repositories/resume-history-repository.supabase.ts'
  const repo=new SupabaseResumeHistoryRepository(),calls=[]
  let current=null
  globalThis.fetch=async(url,init)=>{
    assert.equal(new URL(url).pathname,'/rest/v1/rpc/commit_generated_resume_history')
    const body=JSON.parse(init.body);calls.push(body)
    assert.equal(body.p_job_id,jobId);assert.equal(body.p_input_digest,digest)
    assert.equal(body.p_record.user_id,owner.userId);assert.equal(body.p_record.id,input.id)
    if(current?.manual)return Response.json({conflict:'origin'})
    current??={...body.p_record,generation_job_id:jobId,generation_input_digest:digest}
    return Response.json({record:current})
  }
  const first=await repo.saveGenerated(owner,jobId,digest,input)
  current={...current,optimized_content:'user edited resume'}
  const retry=await repo.saveGenerated(owner,jobId,digest,input)
  assert.equal(retry.optimized_content,'user edited resume')
  current={...current,manual:true}
  await assert.rejects(repo.saveGenerated(owner,jobId,digest,input),error=>error.code==='RESUME_GENERATION_ORIGIN_CONFLICT')
  assert.equal(calls.length,3)
`,'supabase')});
test('guest migration ACLs follow every RPC definition and provenance SQL only inserts once',()=>{
  const sql=readFileSync(join(import.meta.dir,'../../../supabase/migrations/202612140001_guest_generation.sql'),'utf8')
  const functions=[...sql.matchAll(/create or replace function public\.(\w+)\s*\(/g)].map(m=>({name:m[1]!,offset:m.index!}))
  expect(functions.some(f=>f.name==='commit_generated_resume_history')).toBe(true)
  for(const fn of functions){
    const revoke=sql.lastIndexOf('revoke all on function')
    const grant=sql.lastIndexOf('grant execute on function')
    expect(revoke).toBeGreaterThan(fn.offset);expect(grant).toBeGreaterThan(fn.offset)
  }
  expect(sql).toContain('insert into public.resume_histories select new_record.* on conflict do nothing')
  expect(sql).toContain('origin.input_digest is distinct from p_input_digest')
  expect(sql).toContain('revoke all on public.resume_generation_history_origins from public,anon,authenticated')
  expect(sql).toContain('grant execute on function public.commit_generated_resume_history(uuid,text,text,jsonb,jsonb,text) to service_role')
});
