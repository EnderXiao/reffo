import {afterEach,beforeEach,describe,expect,test} from 'bun:test'
import {Database} from 'bun:sqlite'
import {randomUUID,createHash} from 'node:crypto'
import {GuestGenerationRepository} from './guest-generation-repository'
import type {GenerationJobPayload} from '@/types/generation-job'

const limits={globalHourlyCap:20,globalDailyCap:20,riskHourlyCap:10,riskDailyCap:10}
const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
const sessionInput=(risk:string|null=null,expiresAt=new Date(Date.now()+3600000).toISOString())=>({id:randomUUID(),token_hash:hash(randomUUID()),expires_at:expiresAt,risk_key_hash:risk})
function job(sessionId:string,id=randomUUID()) {
  const now=new Date().toISOString()
  return {id,user_id:'guest:'+sessionId,status:'queued' as const,stage:'analysis' as const,substage:'resume_analysis' as const,version:1,result_revision:0,principal_kind:'guest' as const,claimed_by:null,background:false,read_at:null,confirmed_at:null,history_id:null,error:null,created_at:now,updated_at:now,lease_token:null,lease_expires_at:now,quota_charged:true,payload:{input:{resume_markdown:'resume content at least 10 chars',jd_text:'some job description',company:'',position:'',location:''}}}
}
let database:Database
let repo:GuestGenerationRepository
beforeEach(()=>{database=new Database(':memory:');database.exec('PRAGMA foreign_keys=ON');repo=new GuestGenerationRepository(database)})
afterEach(()=>database.close())

describe('GuestGenerationRepository',()=>{
  test('atomic issue caps global and isolated per trusted risk key',async()=>{
    const tight={globalHourlyCap:2,globalDailyCap:2,riskHourlyCap:1,riskDailyCap:1}
    const issued=await Promise.all(Array.from({length:4},()=>repo.createSession(sessionInput(),tight)))
    expect(issued.filter(Boolean)).toHaveLength(2)
    // New scope ensures global caps do not mask the distinct risk-limit assertion.
    const riskLimits={globalHourlyCap:20,globalDailyCap:20,riskHourlyCap:1,riskDailyCap:1}
    const sameRisk=await Promise.all([repo.createSession(sessionInput('a'.repeat(64)),riskLimits),repo.createSession(sessionInput('a'.repeat(64)),riskLimits)])
    expect(sameRisk.filter(Boolean)).toHaveLength(1)
  })
  test('one concurrent job per session; same id and digest is idempotent',async()=>{
    const session=sessionInput();await repo.createSession(session,limits)
    const input=job(session.id),digest=hash('bound-input'),expiry=new Date(Date.now()+3600000).toISOString()
    const created=await Promise.allSettled(Array.from({length:8},()=>repo.createJob(session.id,session.token_hash,input,digest,expiry)))
    const fulfilled=created.filter((result):result is PromiseFulfilledResult<Awaited<ReturnType<typeof repo.createJob>>>=>result.status==='fulfilled')
    expect(fulfilled).toHaveLength(8)
    expect(new Set(fulfilled.map(result=>result.value.id)).size).toBe(1)
    await expect(repo.createJob(session.id,session.token_hash,{...input,id:randomUUID()},digest,expiry)).rejects.toMatchObject({code:'GUEST_CAPABILITY_CONSUMED'})
    await expect(repo.createJob(session.id,session.token_hash,input,hash('different digest'),expiry)).rejects.toMatchObject({code:'GUEST_CAPABILITY_CONSUMED'})
    const publicJob=fulfilled[0]!.value as unknown as Record<string,unknown>
    expect(['session_id','binding_digest','retry_count','expires_at'].some(key=>key in publicJob)).toBe(false)
  })
  test('owner-scoped reads and patches cannot cross or alter inputs',async()=>{
    const a=sessionInput(),b=sessionInput();await repo.createSession(a,limits);await repo.createSession(b,limits)
    const jobA=job(a.id),digest=hash('a'),expires=new Date(Date.now()+3600000).toISOString()
    await repo.createJob(a.id,a.token_hash,jobA,digest,expires)
    expect((await repo.get('guest:'+a.id,jobA.id))?.id).toBe(jobA.id)
    expect(await repo.get('guest:'+b.id,jobA.id)).toBeNull()
    expect((await repo.list('guest:'+b.id))).toHaveLength(0)
    expect(await repo.patch('guest:'+b.id,jobA.id,{status:'failed'})).toBeNull()
    await expect(repo.patch('guest:'+a.id,jobA.id,{user_id:'intruder'})).rejects.toMatchObject({code:'INVALID_GUEST_JOB_PATCH'})
    await expect(repo.patch('guest:'+a.id,jobA.id,{principal_kind:'user'})).rejects.toMatchObject({code:'INVALID_GUEST_JOB_PATCH'})
    await expect(repo.patch('guest:'+a.id,jobA.id,{payload:{...jobA.payload,input:{...jobA.payload.input,resume_markdown:'changed'}}})).rejects.toMatchObject({code:'GUEST_INPUT_IMMUTABLE'})
    const raw=database.query('SELECT session_id,binding_digest,retry_count,expires_at FROM guest_generation_jobs WHERE id=?').get(jobA.id) as Record<string,unknown>
    expect(raw.session_id).toBe(a.id);expect(raw.binding_digest).toBe(digest);expect(raw.retry_count).toBe(0);expect(raw.expires_at).toBe(expires)
  })
  test('expiry disables session, jobs, retry and claim',async()=>{
    const session=sessionInput(),past=new Date(Date.now()-1000).toISOString();await repo.createSession(session,limits)
    const input=job(session.id),digest=hash('ttl'),future=new Date(Date.now()+3600000).toISOString()
    await repo.createJob(session.id,session.token_hash,input,digest,future)
    expect(await repo.getSessionByTokenHash(session.token_hash)).not.toBeNull()
    await repo.patch(input.user_id,input.id,{status:'failed',payload:input.payload})
    database.query('UPDATE guest_generation_sessions SET expires_at=? WHERE id=?').run(past,session.id)
    database.query('UPDATE guest_generation_jobs SET expires_at=? WHERE id=?').run(past,input.id)
    expect(await repo.getSessionByTokenHash(session.token_hash)).toBeNull()
    expect(await repo.get(input.user_id,input.id)).toBeNull()
    expect(await repo.retry(session.id,session.token_hash,input.id,{})).toBeNull()
    expect(await repo.claim()).toBeNull()
  })
  test('parse reservation prevents a second parse charge for same file',async()=>{
    const session=sessionInput();await repo.createSession(session,limits)
    const fileHash=hash('file'),parseId=randomUUID()
    expect(await repo.reserveParse(session.id,session.token_hash,fileHash,parseId)).toEqual({parse_id:parseId,reserved:true})
    expect(await repo.reserveParse(session.id,session.token_hash,fileHash,randomUUID())).toEqual({parse_id:parseId,reserved:false})
    expect(await repo.reserveParse(session.id,session.token_hash,hash('different file'),randomUUID())).toEqual({parse_id:null,reserved:false})
  })
  test('stale OCR reservation fails closed without rerunning or charging another parse',async()=>{
    const session=sessionInput();await repo.createSession(session,limits)
    const fileHash=hash('interrupted pdf'),parseId=randomUUID()
    await repo.reserveParse(session.id,session.token_hash,fileHash,parseId)
    database.query('UPDATE guest_generation_sessions SET parse_started_at=? WHERE id=?').run(new Date(Date.now()-3_600_000).toISOString(),session.id)
    expect(await repo.reserveParse(session.id,session.token_hash,fileHash,randomUUID())).toEqual({parse_id:parseId,reserved:false})
    expect((database.query('SELECT parse_status,parse_error FROM guest_generation_sessions WHERE id=?').get(session.id) as {parse_status:string;parse_error:string})).toEqual({parse_status:'failed',parse_error:'OCR_INTERRUPTED'})
    await expect(repo.loadParseResult(session.id,session.token_hash,fileHash,parseId)).rejects.toMatchObject({code:'GUEST_OCR_FAILED'})
    expect((database.query('SELECT parse_status,parse_result FROM guest_generation_sessions WHERE id=?').get(session.id) as {parse_status:string;parse_result:string|null})).toEqual({parse_status:'failed',parse_result:null})
  })
  test('persists actual OCR result only once and never returns blank placeholder',async()=>{
    const session=sessionInput();await repo.createSession(session,limits)
    const fileHash=hash('pdf bytes'),parseId=randomUUID()
    expect(await repo.reserveParse(session.id,session.token_hash,fileHash,parseId)).toEqual({parse_id:parseId,reserved:true})
    expect(await repo.loadParseResult(session.id,session.token_hash,fileHash,parseId)).toBeNull()
    const result={provider:'glm-ocr' as const,fileName:'resume.pdf',fileType:'pdf' as const,rawText:'actual parsed resume',markdown:'actual parsed resume',warnings:[],run_id:randomUUID(),parse_id:parseId,step_statuses:[]}
    expect(await repo.saveParseResult(session.id,session.token_hash,fileHash,parseId,result)).toBe(true)
    expect(await repo.loadParseResult(session.id,session.token_hash,fileHash,parseId)).toEqual(result)
    expect(await repo.saveParseResult(session.id,session.token_hash,fileHash,parseId,{...result,rawText:'overwrite'})).toBe(false)
    await expect(repo.reserveParse(session.id,session.token_hash,hash('other pdf'),randomUUID())).resolves.toEqual({parse_id:null,reserved:false})
  })
  test('guest interview retry is permitted once for completed interview failure',async()=>{
    const session=sessionInput();await repo.createSession(session,limits)
    const source=job(session.id),expiry=new Date(Date.now()+3600000).toISOString()
    await repo.createJob(session.id,session.token_hash,source,hash('interview retry'),expiry)
    await repo.patch(source.user_id,source.id,{status:'completed',payload:{...source.payload,optimized:{...({} as NonNullable<GenerationJobPayload['optimized']>),optimized_resume:'finished result'},interviewFailure:{stage:'interview',issueCodes:['failure'],retryable:true,action:'retry',occurredAt:new Date().toISOString()} as NonNullable<GenerationJobPayload['interviewFailure']>}})
    const retried=await repo.retry(session.id,session.token_hash,source.id,{stage:'interview',substage:'interview',payload:{...source.payload,optimized:{...({} as NonNullable<GenerationJobPayload['optimized']>),optimized_resume:'finished result'}}})
    expect(retried).toMatchObject({status:'queued',stage:'interview',substage:'interview'})
    expect(database.query('SELECT retry_count FROM guest_generation_sessions WHERE id=?').get(session.id)).toEqual({retry_count:1})
    expect(database.query('SELECT retry_count FROM guest_generation_jobs WHERE id=?').get(source.id)).toEqual({retry_count:1})
    expect(await repo.retry(session.id,session.token_hash,source.id,{})).toBeNull()
  })
  test('retry is atomic and capped at one without deleting user histories',async()=>{
    const session=sessionInput();await repo.createSession(session,limits)
    const source=job(session.id),expiry=new Date(Date.now()+3600000).toISOString()
    await repo.createJob(session.id,session.token_hash,source,hash('retry'),expiry)
    await repo.patch(source.user_id,source.id,{status:'failed'})
    const attempts=await Promise.all([repo.retry(session.id,session.token_hash,source.id,{}),repo.retry(session.id,session.token_hash,source.id,{})])
    expect(attempts.filter(Boolean)).toHaveLength(1)
    database.exec('create table resume_histories(id text primary key)');database.query('insert into resume_histories values(?)').run('kept-history')
    await repo.cleanup('2999-01-01T00:00:00.000Z')
    expect(database.query('select id from resume_histories').get()).toEqual({id:'kept-history'})
  })
  test('claim records only claimed_by, requires optimized terminal result, and is idempotent per owner',async()=>{
    const session=sessionInput();await repo.createSession(session,limits)
    const source=job(session.id),digest=hash('claim'),expiry=new Date(Date.now()+3600000).toISOString()
    await repo.createJob(session.id,session.token_hash,source,digest,expiry)
    const userId=randomUUID(),otherUser=randomUUID()
    expect(await repo.claimJob(session.id,session.token_hash,source.id,userId,digest)).toBe(false)
    await repo.patch(source.user_id,source.id,{status:'completed',stage:'optimized',payload:{...source.payload,optimized:{optimized_resume:'finished result'} as NonNullable<GenerationJobPayload['optimized']>}})
    expect(await repo.claimJob(session.id,session.token_hash,source.id,userId,hash('wrong'))).toBe(false)
    expect(await repo.claimJob(session.id,session.token_hash,source.id,userId,digest)).toBe(true)
    expect(await repo.claimJob(session.id,session.token_hash,source.id,userId,digest)).toBe(true)
    expect(await repo.claimJob(session.id,session.token_hash,source.id,otherUser,digest)).toBe(false)
    expect((await repo.get(source.user_id,source.id))?.user_id).toBe(source.user_id)
    const stored=database.query('SELECT user_id,principal_kind,claimed_by FROM guest_generation_jobs WHERE id=?').get(source.id)
    expect(stored).toEqual({user_id:source.user_id,principal_kind:'guest',claimed_by:userId})
  })
  test('claim rejects jobs without optimized results even when terminal',async()=>{
    const session=sessionInput();await repo.createSession(session,limits)
    const source=job(session.id)
    await repo.createJob(session.id,session.token_hash,source,hash('no result'),new Date(Date.now()+3600000).toISOString())
    await repo.patch(source.user_id,source.id,{status:'completed'})
    expect(await repo.claimJob(session.id,session.token_hash,source.id,randomUUID(),hash('no result'))).toBe(false)
  })
})
