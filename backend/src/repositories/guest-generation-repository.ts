import {randomUUID} from 'node:crypto'
import type {Database} from 'bun:sqlite'
import {env} from '@/config/env'
import type {GenerationJob} from '@/types/generation-job'
import type {OcrParseWorkflowResult} from '@/workflows/ocr-parse-workflow'
import {getDatabase} from './database'
import {createSupabaseRestClient} from './supabase/client'

const JOBS = '/rest/v1/guest_generation_jobs'
const SESSIONS = '/rest/v1/guest_generation_sessions'
const client = () => createSupabaseRestClient({useServiceRole: true})
const leaseMs = 90_000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SHA256 = /^[0-9a-f]{64}$/i

export interface GuestGenerationSession {
  id: string; token_hash: string; created_at: string; expires_at: string; risk_key_hash: string | null
  binding_digest: string | null; job_id: string | null; claimed_by: string | null; retry_count: number
  parse_hash: string | null; parse_id: string | null; claim_context?: string | null; parse_started_at?:string|null; parse_status?:string|null; parse_error?:string|null
}
export interface GuestGenerationLimits {globalHourlyCap: number; globalDailyCap: number; riskHourlyCap: number; riskDailyCap: number}
export interface GuestParseReservation {parse_id: string | null; reserved: boolean}

type GuestJobRow = {
  id: string; principal_kind?: string | null; user_id: string; status: string; stage: string; substage?: string | null
  version?: number | string | null; result_revision?: number | string | null; claimed_by?: string | null
  background?: boolean | number | null; read_at?: string | null; confirmed_at?: string | null; history_id?: string | null
  error?: string | null; created_at: string; updated_at: string; lease_token?: string | null; lease_expires_at: string
  quota_charged?: boolean | number | null; payload: unknown; session_id?: string; binding_digest?: string
  retry_count?: number; expires_at?: string
}

function ensureSchema(database: Database) {
  database.exec(`CREATE TABLE IF NOT EXISTS guest_generation_sessions (id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,created_at TEXT NOT NULL,expires_at TEXT NOT NULL,risk_key_hash TEXT,binding_digest TEXT,job_id TEXT UNIQUE,claimed_by TEXT,retry_count INTEGER NOT NULL DEFAULT 0 CHECK(retry_count BETWEEN 0 AND 1),parse_hash TEXT,parse_id TEXT,parse_status TEXT,parse_result TEXT,parse_error TEXT,parse_started_at TEXT,claim_context TEXT,claim_context_expires_at TEXT); CREATE INDEX IF NOT EXISTS guest_session_expiry ON guest_generation_sessions(expires_at); CREATE TABLE IF NOT EXISTS guest_generation_rate_limits (scope_key TEXT NOT NULL,window_kind TEXT NOT NULL,window_start TEXT NOT NULL,used_count INTEGER NOT NULL,PRIMARY KEY(scope_key,window_kind,window_start)); CREATE TABLE IF NOT EXISTS guest_generation_jobs (id TEXT PRIMARY KEY,session_id TEXT NOT NULL UNIQUE REFERENCES guest_generation_sessions(id) ON DELETE CASCADE,principal_kind TEXT NOT NULL DEFAULT 'guest',user_id TEXT NOT NULL,status TEXT NOT NULL,stage TEXT NOT NULL,substage TEXT,version INTEGER NOT NULL DEFAULT 1,result_revision INTEGER NOT NULL DEFAULT 0,claimed_by TEXT,background INTEGER NOT NULL DEFAULT 0,read_at TEXT,confirmed_at TEXT,history_id TEXT,error TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,lease_token TEXT,lease_expires_at TEXT NOT NULL,quota_charged INTEGER NOT NULL DEFAULT 1,payload TEXT NOT NULL,binding_digest TEXT NOT NULL,retry_count INTEGER NOT NULL DEFAULT 0 CHECK(retry_count BETWEEN 0 AND 1),expires_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS guest_job_pending ON guest_generation_jobs(status,lease_expires_at,created_at); CREATE INDEX IF NOT EXISTS guest_job_owner ON guest_generation_jobs(user_id,created_at DESC); CREATE INDEX IF NOT EXISTS guest_job_expiry ON guest_generation_jobs(expires_at);`)
  const columns = database.query('PRAGMA table_info(guest_generation_sessions)').all() as Array<{name:string}>
  for (const column of ['parse_status','parse_result','parse_error','parse_started_at','claim_context','claim_context_expires_at']) if (!columns.some(item => item.name === column)) database.exec('ALTER TABLE guest_generation_sessions ADD COLUMN ' + column + ' TEXT')
}
function decode(row: GuestJobRow | null | undefined): GenerationJob | null {
  if (!row) return null
  const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) as GenerationJob['payload'] : row.payload as GenerationJob['payload']
  return {
    id: row.id,
    principal_kind: 'guest',
    user_id: row.user_id,
    status: row.status as GenerationJob['status'],
    stage: row.stage as GenerationJob['stage'],
    substage: (row.substage ?? null) as GenerationJob['substage'],
    version: Number(row.version ?? 1),
    result_revision: Number(row.result_revision ?? 0),
    claimed_by: row.claimed_by ?? null,
    background: Boolean(row.background),
    read_at: row.read_at ?? null,
    confirmed_at: row.confirmed_at ?? null,
    history_id: row.history_id ?? null,
    error: row.error ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    lease_token: row.lease_token ?? null,
    lease_expires_at: row.lease_expires_at,
    quota_charged: Boolean(row.quota_charged),
    payload,
  }
}
function sessionIdFromOwner(owner: string) {
  const id = owner.startsWith('guest:') ? owner.slice(6) : ''
  if (!UUID.test(id)) throw new GuestGenerationRepositoryError('INVALID_GUEST_OWNER', '访客任务归属无效', 401)
  return id
}
function assertHash(hash: string) {if (!SHA256.test(hash)) throw new GuestGenerationRepositoryError('INVALID_GUEST_CAPABILITY', '访客访问凭据无效', 401)}
function windowAt(now: Date, kind: 'hour' | 'day') {
  const ms = kind === 'hour' ? Math.floor(now.getTime() / 3600000) * 3600000 : Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  return new Date(ms).toISOString()
}
function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']'
  return '{' + Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => JSON.stringify(key) + ':' + stableJson(child)).join(',') + '}'
}
function hasOptimizedResult(row: GuestJobRow) {
  if (!['completed', 'failed', 'cancelled'].includes(row.status)) return false
  const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) as GenerationJob['payload'] : row.payload as GenerationJob['payload']
  return typeof payload.optimized?.optimized_resume === 'string' && payload.optimized.optimized_resume.trim().length > 0
}
export class GuestGenerationRepositoryError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) {super(message); this.name = 'GuestGenerationRepositoryError'}
}

export class GuestGenerationRepository {
  constructor(private readonly databaseOverride?: Database) {}

  private db() {
    const database = this.databaseOverride ?? getDatabase()
    ensureSchema(database)
    return database
  }
  private useSupabase() {return !this.databaseOverride && env.DATABASE_PROVIDER === 'supabase'}

  async createSession(input: {id: string; token_hash: string; expires_at: string; risk_key_hash: string | null}, limits: GuestGenerationLimits): Promise<GuestGenerationSession | null> {
    if (!UUID.test(input.id) || !SHA256.test(input.token_hash) || (input.risk_key_hash !== null && !SHA256.test(input.risk_key_hash))) throw new GuestGenerationRepositoryError('INVALID_GUEST_SESSION', '访客会话参数无效', 400)
    if (!Number.isFinite(Date.parse(input.expires_at)) || Date.parse(input.expires_at) <= Date.now()) throw new GuestGenerationRepositoryError('INVALID_GUEST_SESSION_TTL', '访客会话期限无效', 400)
    for (const cap of Object.values(limits)) if (!Number.isSafeInteger(cap) || cap < 1) throw new GuestGenerationRepositoryError('INVALID_GUEST_LIMIT', '访客限额配置无效', 503)
    const created = new Date().toISOString()
    if (this.useSupabase()) {
      const rows = await client().request<GuestGenerationSession[]>('/rest/v1/rpc/issue_guest_generation_session', {method: 'POST', body: {p_session: input, p_limits: limits}})
      return rows[0] ?? null
    }
    const database = this.db(), now = new Date(), scopes = ['global', ...(input.risk_key_hash ? ['risk:' + input.risk_key_hash] : [])]
    return database.transaction((): GuestGenerationSession | null => {
      for (const scope of scopes) for (const kind of ['hour','day'] as const) {
        const start = windowAt(now, kind)
        const row = database.query('SELECT used_count FROM guest_generation_rate_limits WHERE scope_key=? AND window_kind=? AND window_start=?').get(scope,kind,start) as {used_count:number}|null
        const cap = scope === 'global' ? (kind === 'hour' ? limits.globalHourlyCap : limits.globalDailyCap) : (kind === 'hour' ? limits.riskHourlyCap : limits.riskDailyCap)
        if ((row?.used_count ?? 0) >= cap) return null
      }
      for (const scope of scopes) for (const kind of ['hour','day'] as const) database.query('INSERT INTO guest_generation_rate_limits VALUES(?,?,?,1) ON CONFLICT(scope_key,window_kind,window_start) DO UPDATE SET used_count=used_count+1').run(scope,kind,windowAt(now,kind))
      database.query('INSERT INTO guest_generation_sessions(id,token_hash,created_at,expires_at,risk_key_hash) VALUES(?,?,?,?,?)').run(input.id,input.token_hash,created,input.expires_at,input.risk_key_hash)
      return {...input,created_at:created,binding_digest:null,job_id:null,claimed_by:null,retry_count:0,parse_hash:null,parse_id:null}
    }).immediate()
  }
  async getSessionByTokenHash(tokenHash: string): Promise<GuestGenerationSession | null> {
    assertHash(tokenHash); const now = new Date().toISOString()
    if (this.useSupabase()) return (await client().request<GuestGenerationSession[]>(SESSIONS,{searchParams:{token_hash:'eq.'+tokenHash,expires_at:'gt.'+now,limit:1}}))[0] ?? null
    return this.db().query('SELECT * FROM guest_generation_sessions WHERE token_hash=? AND expires_at>?').get(tokenHash,now) as GuestGenerationSession|null
  }
  async createJob(sessionId: string, tokenHash: string, job: GenerationJob, bindingDigest: string, expiresAt: string): Promise<GenerationJob> {
    assertHash(tokenHash)
    if (!UUID.test(sessionId) || !UUID.test(job.id) || job.user_id !== 'guest:' + sessionId || !SHA256.test(bindingDigest) || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now()) throw new GuestGenerationRepositoryError('INVALID_GUEST_JOB','访客任务参数无效',400)
    if (this.useSupabase()) {
      const rows = await client().request<GuestJobRow[]>('/rest/v1/rpc/create_guest_generation_job',{method:'POST',body:{p_session_id:sessionId,p_token_hash:tokenHash,p_binding_digest:bindingDigest,p_job:{...job,expires_at:expiresAt}}})
      if (!rows[0]) throw new GuestGenerationRepositoryError('GUEST_CAPABILITY_CONSUMED','访客体验已使用或过期',409)
      return decode(rows[0])!
    }
    const database=this.db(), now=new Date().toISOString()
    return database.transaction(():GenerationJob=>{
      const session=database.query('SELECT * FROM guest_generation_sessions WHERE id=? AND token_hash=? AND expires_at>?').get(sessionId,tokenHash,now) as GuestGenerationSession|null
      if(!session) throw new GuestGenerationRepositoryError('GUEST_CAPABILITY_UNAVAILABLE','访客访问凭据已过期',401)
      if(session.job_id) {
        const existing=database.query('SELECT * FROM guest_generation_jobs WHERE id=? AND session_id=? AND binding_digest=? AND expires_at>?').get(session.job_id,sessionId,bindingDigest,now) as GuestJobRow|null
        if(session.job_id!==job.id || session.binding_digest!==bindingDigest || !existing) throw new GuestGenerationRepositoryError('GUEST_CAPABILITY_CONSUMED','访客体验已绑定其他任务或输入',409)
        return decode(existing)!
      }
const payload=JSON.stringify(job.payload)
      database.query(`INSERT INTO guest_generation_jobs(id,session_id,principal_kind,user_id,status,stage,substage,version,result_revision,claimed_by,background,read_at,confirmed_at,history_id,error,created_at,updated_at,lease_token,lease_expires_at,quota_charged,payload,binding_digest,retry_count,expires_at) VALUES($id,$session_id,'guest',$user_id,'queued','analysis','resume_analysis',1,0,NULL,0,NULL,NULL,NULL,NULL,$created_at,$updated_at,NULL,$lease_expires_at,1,$payload,$binding_digest,0,$expires_at)`).run({$id:job.id,$session_id:sessionId,$user_id:job.user_id,$created_at:job.created_at,$updated_at:job.updated_at,$lease_expires_at:job.lease_expires_at,$payload:payload,$binding_digest:bindingDigest,$expires_at:expiresAt})
      database.query('UPDATE guest_generation_sessions SET job_id=?,binding_digest=? WHERE id=? AND job_id IS NULL').run(job.id,bindingDigest,sessionId)
      const stored=database.query('SELECT * FROM guest_generation_jobs WHERE id=? AND session_id=?').get(job.id,sessionId) as GuestJobRow|null
      return decode(stored)!
    }).immediate()
  }
  async get(owner: string,id: string): Promise<GenerationJob|null> {
    const sessionId=sessionIdFromOwner(owner), now=new Date().toISOString()
    if(this.useSupabase()) { const rows=await client().request<GuestJobRow[]>(JOBS,{searchParams:{id:'eq.'+id,session_id:'eq.'+sessionId,user_id:'eq.'+owner,expires_at:'gt.'+now,limit:1}}); return decode(rows[0]) }
    return decode(this.db().query('SELECT * FROM guest_generation_jobs WHERE id=? AND session_id=? AND user_id=? AND expires_at>?').get(id,sessionId,owner,now) as GuestJobRow|null)
  }
  async list(owner: string): Promise<GenerationJob[]> {
    const sessionId=sessionIdFromOwner(owner), now=new Date().toISOString()
    if(this.useSupabase()) return (await client().request<GuestJobRow[]>(JOBS,{searchParams:{session_id:'eq.'+sessionId,user_id:'eq.'+owner,expires_at:'gt.'+now,order:'created_at.desc',limit:1}})).map(row=>decode(row)!)
    return (this.db().query('SELECT * FROM guest_generation_jobs WHERE session_id=? AND user_id=? AND expires_at>? ORDER BY created_at DESC LIMIT 1').all(sessionId,owner,now) as GuestJobRow[]).map(row=>decode(row)!)
  }
  async patch(owner: string,id: string,changes: Partial<GenerationJob>,guard:{lease?:string;status?:string}={}): Promise<GenerationJob|null> {
    const sessionId=sessionIdFromOwner(owner), allowed=new Set(['status','stage','substage','version','result_revision','background','read_at','confirmed_at','history_id','error','updated_at','lease_token','lease_expires_at','quota_charged','payload'])
    if (!changes || typeof changes !== 'object') throw new GuestGenerationRepositoryError('INVALID_GUEST_JOB_PATCH','访客任务字段无效',400)
    const update:Record<string,unknown>={...changes,updated_at:new Date().toISOString()}; delete update.id
    for(const key of Object.keys(update)) if(!allowed.has(key)) throw new GuestGenerationRepositoryError('INVALID_GUEST_JOB_PATCH','访客任务字段无效',400)
    const now=new Date().toISOString()
    if(this.useSupabase()) {
      const current=await this.get(owner,id)
      if(!current)return null
      if(update.payload && stableJson((update.payload as GenerationJob['payload']).input)!==stableJson(current.payload.input)) throw new GuestGenerationRepositoryError('GUEST_INPUT_IMMUTABLE','访客任务输入不可修改',409)
      const rows=await client().request<GuestJobRow[]>(JOBS,{method:'PATCH',prefer:'return=representation',searchParams:{id:'eq.'+id,session_id:'eq.'+sessionId,user_id:'eq.'+owner,expires_at:'gt.'+now,version:'eq.'+(current.version??1),...(guard.lease?{lease_token:'eq.'+guard.lease}:{}),...(guard.status?{status:'eq.'+guard.status}:{})},body:{...update,version:(current.version??1)+1}})
      return decode(rows[0])
    }
    const database=this.db(),current=database.query('SELECT * FROM guest_generation_jobs WHERE id=? AND session_id=? AND user_id=? AND expires_at>?').get(id,sessionId,owner,now) as GuestJobRow|null
    if(!current)return null
    if(update.payload && stableJson((update.payload as GenerationJob['payload']).input)!==stableJson(decode(current)!.payload.input)) throw new GuestGenerationRepositoryError('GUEST_INPUT_IMMUTABLE','访客任务输入不可修改',409)
    delete update.version
    const entries=Object.entries(update); if(!entries.length)return decode(current)
    const values=entries.map(([key,value])=>key==='payload'?JSON.stringify(value):typeof value==='boolean'?Number(value):value) as Array<string|number|null>
    const query='UPDATE guest_generation_jobs SET '+entries.map(([key])=>key+'=?').join(',')+',version=version+1 WHERE id=? AND session_id=? AND user_id=? AND expires_at>? AND version=? '+(guard.lease?'AND lease_token=? ':'')+(guard.status?'AND status=? ':'')+'RETURNING *'
    return decode(database.query(query).get(...values,id,sessionId,owner,now,Number(current.version??1),...(guard.lease?[guard.lease]:[]),...(guard.status?[guard.status]:[])) as GuestJobRow|null)
  }
  async claim(): Promise<GenerationJob|null> {
    const now=new Date().toISOString(),token=randomUUID(),expires=new Date(Date.now()+leaseMs).toISOString()
    if(this.useSupabase()) return decode((await client().request<GuestJobRow[]>('/rest/v1/rpc/claim_guest_generation_job',{method:'POST',body:{p_now:now,p_lease_token:token,p_lease_expires_at:expires}}))[0])
    return decode(this.db().query("UPDATE guest_generation_jobs SET status='running',lease_token=?,lease_expires_at=?,updated_at=?,version=version+1 WHERE id=(SELECT id FROM guest_generation_jobs WHERE principal_kind='guest' AND claimed_by IS NULL AND status IN ('queued','running') AND lease_expires_at<? AND expires_at>? ORDER BY created_at LIMIT 1) RETURNING *").get(token,expires,now,now,now) as GuestJobRow|null)
  }
  renew(job: GenerationJob) {return this.patch(job.user_id,job.id,{lease_expires_at:new Date(Date.now()+leaseMs).toISOString()},{lease:job.lease_token??undefined,status:'running'})}
  async retry(sessionId:string,tokenHash:string,id:string,changes:Partial<GenerationJob>):Promise<GenerationJob|null> {
    assertHash(tokenHash); if(!UUID.test(sessionId)) throw new GuestGenerationRepositoryError('INVALID_GUEST_OWNER','访客任务归属无效',401)
    if(this.useSupabase()) return decode((await client().request<GuestJobRow[]>('/rest/v1/rpc/retry_guest_generation_job',{method:'POST',body:{p_session_id:sessionId,p_token_hash:tokenHash,p_job_id:id,p_changes:{stage:changes.stage,substage:changes.substage,payload:changes.payload}}}))[0])
    const database=this.db(),now=new Date().toISOString()
    return database.transaction(()=>{
      const session=database.query('SELECT * FROM guest_generation_sessions WHERE id=? AND token_hash=? AND expires_at>?').get(sessionId,tokenHash,now) as GuestGenerationSession|null
      if(!session||session.job_id!==id||session.retry_count>=1||session.claimed_by!==null)return null
      const row=database.query("SELECT * FROM guest_generation_jobs WHERE id=? AND session_id=? AND (status='failed' OR (status='completed' AND json_type(payload,'$.interviewFailure')='object')) AND claimed_by IS NULL AND expires_at>? AND retry_count=0").get(id,sessionId,now) as GuestJobRow|null
      if(!row)return null
      const current=decode(row)!
      if(changes.payload && stableJson(changes.payload.input)!==stableJson(current.payload.input)) throw new GuestGenerationRepositoryError('GUEST_INPUT_IMMUTABLE','访客任务输入不可修改',409)
      database.query('UPDATE guest_generation_sessions SET retry_count=retry_count+1 WHERE id=?').run(sessionId)
      const result=database.query("UPDATE guest_generation_jobs SET status='queued',error=NULL,lease_token=NULL,lease_expires_at=?,updated_at=?,stage=coalesce(?,stage),substage=coalesce(?,substage),payload=coalesce(?,payload),retry_count=1,version=version+1 WHERE id=? AND session_id=? AND claimed_by IS NULL AND retry_count=0 RETURNING *").get(now,now,changes.stage??null,changes.substage??null,changes.payload?JSON.stringify(changes.payload):null,id,sessionId) as GuestJobRow|null
      return decode(result)
    }).immediate()
  }
  async reserveParse(sessionId:string,tokenHash:string,fileHash:string,parseId:string):Promise<GuestParseReservation> {
    assertHash(tokenHash); if(!UUID.test(sessionId)||!SHA256.test(fileHash)||!UUID.test(parseId))throw new GuestGenerationRepositoryError('INVALID_GUEST_PARSE_RESERVATION','访客文件解析预留无效',400)
    if(this.useSupabase()) return (await client().request<GuestParseReservation[]>('/rest/v1/rpc/reserve_guest_generation_parse',{method:'POST',body:{p_session_id:sessionId,p_token_hash:tokenHash,p_file_hash:fileHash,p_parse_id:parseId,p_stale_ms:Math.max(300_000,env.OCR_TIMEOUT_MS*2+60_000)}}))[0]??{parse_id:null,reserved:false}
    const database=this.db(),now=new Date().toISOString()
    return database.transaction(()=>{
      const session=database.query('SELECT * FROM guest_generation_sessions WHERE id=? AND token_hash=? AND expires_at>?').get(sessionId,tokenHash,now) as GuestGenerationSession|null
      if(!session)return{parse_id:null,reserved:false}
      if(session.parse_hash){
        if(session.parse_hash!==fileHash)return{parse_id:null,reserved:false}
        const deadline=Date.parse(session.parse_started_at??session.created_at)+Math.max(300_000,env.OCR_TIMEOUT_MS*2+60_000)
        if(session.parse_status==='reserved'&&deadline<Date.now()){
          database.query("UPDATE guest_generation_sessions SET parse_status='failed',parse_error='OCR_INTERRUPTED' WHERE id=? AND parse_status='reserved'").run(sessionId)
          return{parse_id:session.parse_id,reserved:false}
        }
        if(session.parse_status==='failed')return{parse_id:session.parse_id,reserved:false}
        return{parse_id:session.parse_id,reserved:false}
      }
      const updated=database.query('UPDATE guest_generation_sessions SET parse_hash=?,parse_id=?,parse_status=?,parse_started_at=?,parse_result=NULL,parse_error=NULL WHERE id=? AND parse_hash IS NULL').run(fileHash,parseId,'reserved',now,sessionId)
      return updated.changes===1?{parse_id:parseId,reserved:true}:{parse_id:null,reserved:false}
    }).immediate()
  }
  async loadParseResult(sessionId:string,tokenHash:string,fileHash:string,parseId:string):Promise<OcrParseWorkflowResult|null> {
    assertHash(tokenHash); if(!UUID.test(sessionId)||!SHA256.test(fileHash)||!UUID.test(parseId)) throw new GuestGenerationRepositoryError('INVALID_GUEST_PARSE_RESERVATION','访客文件解析预留无效',400)
    const now=new Date().toISOString()
    if(this.useSupabase()) {
      const rows=await client().request<Array<{parse_result:OcrParseWorkflowResult|null;parse_status:string|null}>>(SESSIONS,{searchParams:{id:'eq.'+sessionId,token_hash:'eq.'+tokenHash,parse_hash:'eq.'+fileHash,parse_id:'eq.'+parseId,expires_at:'gt.'+now,select:'parse_result,parse_status',limit:1}})
      if(rows[0]?.parse_status==='failed') throw new GuestGenerationRepositoryError('GUEST_OCR_FAILED','文件解析失败，访客额度已使用',409)
      return rows[0]?.parse_status==='completed'?rows[0].parse_result:null
    }
    const row=this.db().query('SELECT parse_result,parse_status FROM guest_generation_sessions WHERE id=? AND token_hash=? AND parse_hash=? AND parse_id=? AND expires_at>?').get(sessionId,tokenHash,fileHash,parseId,now) as {parse_result:string|null;parse_status:string|null}|null
    if(row?.parse_status==='failed') throw new GuestGenerationRepositoryError('GUEST_OCR_FAILED','文件解析失败，访客额度已使用',409)
    return row?.parse_status==='completed'&&row.parse_result?JSON.parse(row.parse_result) as OcrParseWorkflowResult:null
  }
  async saveParseResult(sessionId:string,tokenHash:string,fileHash:string,parseId:string,result:OcrParseWorkflowResult):Promise<boolean> {
    assertHash(tokenHash); if(!UUID.test(sessionId)||!SHA256.test(fileHash)||!UUID.test(parseId)) throw new GuestGenerationRepositoryError('INVALID_GUEST_PARSE_RESERVATION','访客文件解析预留无效',400)
    const now=new Date().toISOString()
    if(this.useSupabase()) {
      const rows=await client().request<Array<{id:string}>>(SESSIONS,{method:'PATCH',prefer:'return=representation',searchParams:{id:'eq.'+sessionId,token_hash:'eq.'+tokenHash,parse_hash:'eq.'+fileHash,parse_id:'eq.'+parseId,expires_at:'gt.'+now,parse_status:'eq.reserved',select:'id'},body:{parse_result:result,parse_status:'completed',parse_error:null}})
      return rows.length>0
    }
    return this.db().query("UPDATE guest_generation_sessions SET parse_result=?,parse_status='completed',parse_error=NULL WHERE id=? AND token_hash=? AND parse_hash=? AND parse_id=? AND expires_at>? AND parse_status='reserved'").run(JSON.stringify(result),sessionId,tokenHash,fileHash,parseId,now).changes===1
  }
  async failParse(sessionId:string,tokenHash:string,fileHash:string,parseId:string,errorCode:string):Promise<boolean> {
    assertHash(tokenHash); if(!UUID.test(sessionId)||!SHA256.test(fileHash)||!UUID.test(parseId)) throw new GuestGenerationRepositoryError('INVALID_GUEST_PARSE_RESERVATION','访客文件解析预留无效',400)
    const now=new Date().toISOString(),safeCode=errorCode.slice(0,80)
    if(this.useSupabase()) {
      const rows=await client().request<Array<{id:string}>>(SESSIONS,{method:'PATCH',prefer:'return=representation',searchParams:{id:'eq.'+sessionId,token_hash:'eq.'+tokenHash,parse_hash:'eq.'+fileHash,parse_id:'eq.'+parseId,expires_at:'gt.'+now,parse_status:'eq.reserved',select:'id'},body:{parse_status:'failed',parse_error:safeCode}})
      return rows.length>0
    }
    return this.db().query("UPDATE guest_generation_sessions SET parse_status='failed',parse_error=? WHERE id=? AND token_hash=? AND parse_hash=? AND parse_id=? AND expires_at>? AND parse_status='reserved'").run(safeCode,sessionId,tokenHash,fileHash,parseId,now).changes===1
  }
  async acquireClaimContext(sessionId:string,tokenHash:string,id:string,userId:string,digest:string):Promise<{context:string;owner:string}|null> {
    assertHash(tokenHash); if(!UUID.test(sessionId)||!UUID.test(id)||!UUID.test(userId)||!SHA256.test(digest)) return null
    const context=randomUUID(),now=new Date().toISOString(),leaseEnd=new Date(Date.now()+60_000).toISOString()
    if(this.useSupabase()) {
      const rows=await client().request<Array<{acquired:boolean;claimed_by:string|null;claim_context:string|null}>>('/rest/v1/rpc/begin_guest_generation_claim',{method:'POST',body:{p_session_id:sessionId,p_token_hash:tokenHash,p_job_id:id,p_user_id:userId,p_binding_digest:digest,p_now:now,p_lease_until:leaseEnd}})
      const row=rows[0]
      return row?.acquired&&row.claim_context?{context:row.claim_context,owner:row.claimed_by??userId}:null
    }
    const database=this.db()
    return database.transaction(()=>{
      const session=database.query('SELECT claimed_by,claim_context_expires_at FROM guest_generation_sessions WHERE id=? AND token_hash=? AND job_id=? AND binding_digest=? AND expires_at>?').get(sessionId,tokenHash,id,digest,now) as {claimed_by:string|null;claim_context_expires_at:string|null}|null
      if(!session||session.claimed_by&&session.claimed_by!==userId||session.claim_context_expires_at&&session.claim_context_expires_at>now)return null
      database.query('UPDATE guest_generation_sessions SET claim_context=?,claim_context_expires_at=? WHERE id=?').run(context,leaseEnd,sessionId)
      return{context,owner:session.claimed_by??userId}
    }).immediate()
  }
  async releaseClaimContext(sessionId:string,context:string):Promise<void> {
    if(!UUID.test(sessionId)||!UUID.test(context)) return
    if(this.useSupabase()) {await client().request(SESSIONS,{method:'PATCH',searchParams:{id:'eq.'+sessionId,claim_context:'eq.'+context},body:{claim_context:null,claim_context_expires_at:null}});return}
    this.db().query('UPDATE guest_generation_sessions SET claim_context=NULL,claim_context_expires_at=NULL WHERE id=? AND claim_context=?').run(sessionId,context)
  }
  async claimJob(sessionId:string,tokenHash:string,id:string,userId:string,expectedDigest:string):Promise<boolean> {
    assertHash(tokenHash); if(!UUID.test(sessionId)||!UUID.test(id)||!UUID.test(userId)||!SHA256.test(expectedDigest))return false
    const now=new Date().toISOString()
    if(this.useSupabase()) {
      const rows=await client().request<Array<{claimed:boolean}>>('/rest/v1/rpc/claim_guest_generation_job_owner',{method:'POST',body:{p_session_id:sessionId,p_token_hash:tokenHash,p_job_id:id,p_user_id:userId,p_binding_digest:expectedDigest,p_now:now}})
      return Boolean(rows[0]?.claimed)
    }
    const database=this.db(), claimConflict={}
    try {
      return database.transaction(()=>{
        const session=database.query('SELECT * FROM guest_generation_sessions WHERE id=? AND token_hash=? AND job_id=? AND binding_digest=? AND expires_at>?').get(sessionId,tokenHash,id,expectedDigest,now) as GuestGenerationSession|null
        if(!session)return false
        const row=database.query("SELECT * FROM guest_generation_jobs WHERE id=? AND session_id=? AND principal_kind='guest' AND user_id=? AND binding_digest=? AND expires_at>?").get(id,sessionId,'guest:'+sessionId,expectedDigest,now) as GuestJobRow|null
        if(!row||!['completed','failed'].includes(row.status)||!hasOptimizedResult(row))return false
        if(session.claimed_by!==null)return session.claimed_by===userId&&row.claimed_by===userId
        if(row.claimed_by!==null)return false
        const changed=database.query("UPDATE guest_generation_jobs SET claimed_by=?,version=version+1,updated_at=? WHERE id=? AND session_id=? AND principal_kind='guest' AND user_id=? AND binding_digest=? AND claimed_by IS NULL AND expires_at>?").run(userId,now,id,sessionId,'guest:'+sessionId,expectedDigest,now)
        if(changed.changes!==1)return false
        const sessionChanged=database.query('UPDATE guest_generation_sessions SET claimed_by=? WHERE id=? AND claimed_by IS NULL').run(userId,sessionId)
        if(sessionChanged.changes!==1)throw claimConflict
        return true
      }).immediate()
    } catch(error) {
      if(error===claimConflict)return false
      throw error
    }
  }
  async cleanup(now=new Date().toISOString()) {
    if(this.useSupabase()) {
      await client().request(JOBS,{method:'DELETE',searchParams:{expires_at:'lte.'+now},prefer:'return=minimal'})
      await client().request(SESSIONS,{method:'DELETE',searchParams:{expires_at:'lte.'+now},prefer:'return=minimal'})
      await client().request('/rest/v1/guest_generation_rate_limits',{method:'DELETE',searchParams:{window_start:'lt.'+new Date(Date.parse(now)-172800000).toISOString()},prefer:'return=minimal'}); return
    }
    const database=this.db(); database.transaction(()=>{database.query('DELETE FROM guest_generation_jobs WHERE expires_at<=?').run(now);database.query('DELETE FROM guest_generation_sessions WHERE expires_at<=?').run(now);database.query('DELETE FROM guest_generation_rate_limits WHERE window_start<?').run(new Date(Date.parse(now)-172800000).toISOString())})()
  }
}
export const guestGenerationRepository=new GuestGenerationRepository()
