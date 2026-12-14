import {randomUUID} from 'node:crypto'
import {createCanonicalDigest} from '@/harness/run-context'
import {env} from '@/config/env'
import {getDatabase} from './database'
import {createSupabaseRestClient} from './supabase/client'
import {ResumeQuotaError} from '@/services/resume-quota'
import {referralRewardRepository} from './referral-reward-repository'
import {guestGenerationRepository} from './guest-generation-repository'
import type {GenerationJob, GenerationJobInput} from '@/types/generation-job'

const table = '/rest/v1/resume_generation_jobs'
const service = () => createSupabaseRestClient({useServiceRole: true})
const leaseDuration = 90000

function database() {
  const db = getDatabase()
  db.exec(`CREATE TABLE IF NOT EXISTS resume_generation_jobs (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, status TEXT NOT NULL, stage TEXT NOT NULL,
    principal_kind TEXT, version INTEGER NOT NULL DEFAULT 1, substage TEXT, result_revision INTEGER NOT NULL DEFAULT 0, claimed_by TEXT,
    background INTEGER NOT NULL DEFAULT 0, read_at TEXT, confirmed_at TEXT, history_id TEXT, error TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, lease_token TEXT, lease_expires_at TEXT NOT NULL,
    quota_charged INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL
  ); CREATE INDEX IF NOT EXISTS generation_jobs_owner ON resume_generation_jobs(user_id, created_at);
  CREATE INDEX IF NOT EXISTS generation_jobs_pending ON resume_generation_jobs(status, lease_expires_at);`)
  const columns = db.query('PRAGMA table_info(resume_generation_jobs)').all() as Array<{name:string}>
  const names = new Set(columns.map(column=>column.name))
  for (const [name,definition] of [['principal_kind','TEXT'],['version','INTEGER NOT NULL DEFAULT 1'],['substage','TEXT'],['result_revision','INTEGER NOT NULL DEFAULT 0'],['claimed_by','TEXT']] as const) {
    if (!names.has(name)) db.exec(`ALTER TABLE resume_generation_jobs ADD COLUMN ${name} ${definition}`)
  }
  return db
}

function decode(row: GenerationJob | null): GenerationJob | null {
  if (!row) return null
    return {...row, version:row.version??1, substage:row.substage??null, result_revision:row.result_revision??0, background: Boolean(row.background), quota_charged: Boolean(row.quota_charged),
      payload: typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload}
}

export class GenerationJobRepository {
  async create(userId: string, id: string, input: GenerationJobInput, releaseFingerprint?: string) {
    if (userId.startsWith('guest:')) throw new Error('Guest tasks must be created through guest capabilities')
    const now = new Date().toISOString()
    const job: GenerationJob = {id, user_id: userId, status: 'queued', stage: 'analysis', background: false,
      read_at: null, confirmed_at: null, history_id: null, error: null, created_at: now, updated_at: now,
      lease_token:null,lease_expires_at:now,quota_charged:false,version:1,substage:'resume_analysis',result_revision:0,principal_kind:'user',
      payload: {input, ...(releaseFingerprint ? {releaseFingerprint} : {})}}
    if (env.DATABASE_PROVIDER === 'supabase') {
      await service().request(table, {method: 'POST', searchParams: {on_conflict: 'id'},
        prefer: 'resolution=ignore-duplicates', body: job})
    } else {
      database().query(`INSERT INTO resume_generation_jobs
        (id,user_id,status,stage,created_at,updated_at,lease_expires_at,version,substage,result_revision,principal_kind,payload) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO NOTHING`)
        .run(id, userId, job.status, job.stage, now, now, now, job.version ?? 1, job.substage ?? 'resume_analysis', job.result_revision ?? 0, job.principal_kind ?? 'user', JSON.stringify(job.payload))
    }
    const stored = await this.get(userId, id)
    if (!stored) throw new Error('任务编号不可用')
    if(createCanonicalDigest(stored.payload.input)!==createCanonicalDigest(input))throw Object.assign(new Error('任务编号已绑定其他输入'),{code:'JOB_INPUT_CONFLICT',status:409})
    return stored
  }

  async get(userId: string, id: string): Promise<GenerationJob | null> {
    if (userId.startsWith('guest:')) return guestGenerationRepository.get(userId,id)
    if (env.DATABASE_PROVIDER === 'supabase') {
      const rows = await service().request<GenerationJob[]>(table, {searchParams: {id: `eq.${id}`, user_id: `eq.${userId}`, limit: 1}})
      return rows[0] ?? null
    }
    return decode(database().query('SELECT * FROM resume_generation_jobs WHERE id = ? AND user_id = ?').get(id, userId) as GenerationJob | null)
  }

  async list(userId: string): Promise<GenerationJob[]> {
    if (userId.startsWith('guest:')) return guestGenerationRepository.list(userId)
    if (env.DATABASE_PROVIDER === 'supabase') {
      return service().request<GenerationJob[]>(table, {searchParams: {user_id: `eq.${userId}`, confirmed_at: 'is.null',
        status: 'neq.cancelled', order: 'created_at.desc', limit: 100}})
    }
    return (database().query(`SELECT * FROM resume_generation_jobs WHERE user_id = ? AND confirmed_at IS NULL
      AND status != 'cancelled' ORDER BY created_at DESC LIMIT 100`).all(userId) as GenerationJob[]).map(row => decode(row)!)
  }

  async patch(userId: string, id: string, changes: Partial<GenerationJob>, guard: {lease?: string; status?: string; version?: number} = {}): Promise<GenerationJob | null> {
    if (userId.startsWith('guest:')) return guestGenerationRepository.patch(userId,id,changes,guard)
    const allowed = new Set(['status','stage','substage','background','read_at','confirmed_at','history_id','error','lease_token','lease_expires_at','quota_charged','payload'])
    const fields = Object.fromEntries(Object.entries(changes).filter(([key,value])=>allowed.has(key)&&value!==undefined))
    for (let attempt=0;attempt<4;attempt++) {
      const current=await this.get(userId,id)
      if(!current || (guard.lease!==undefined&&current.lease_token!==guard.lease) || (guard.status!==undefined&&current.status!==guard.status)
        || (guard.version!==undefined&&(current.version??1)!==guard.version)) return null
      const version=current.version??1
      const update={...fields,version:version+1,result_revision:Math.max(current.result_revision??0,changes.result_revision??0),updated_at:new Date().toISOString()}
      if(env.DATABASE_PROVIDER==='supabase') {
        const rows=await service().request<GenerationJob[]>(table,{method:'PATCH',prefer:'return=representation',searchParams:{id:'eq.'+id,user_id:'eq.'+userId,
          version:'eq.'+version,...(guard.lease?{lease_token:'eq.'+guard.lease}:{}),...(guard.status?{status:'eq.'+guard.status}:{})},body:update})
        if(rows[0])return decode(rows[0])
      } else {
        const entries=Object.entries(update)
        const values=entries.map(([key,value])=>key==='payload'?JSON.stringify(value):typeof value==='boolean'?Number(value):value) as Array<string|number|null>
        const row=database().query('UPDATE resume_generation_jobs SET '+entries.map(([key])=>key+' = ?').join(',')+' WHERE id=? AND user_id=? AND version=? RETURNING *')
          .get(...values,id,userId,version) as GenerationJob|null
        if(row)return decode(row)
      }
    }
    return null
  }

  async claimUser(): Promise<GenerationJob | null> {
    const now = new Date().toISOString()
    const expires = new Date(Date.now() + leaseDuration).toISOString()
    if (env.DATABASE_PROVIDER === 'supabase') {
      const candidates = await service().request<GenerationJob[]>(table, {searchParams: {
        or: '(principal_kind.eq.user,principal_kind.is.null)', status: 'in.(queued,running)', lease_expires_at: `lt.${now}`, order: 'created_at.asc', limit: 1}})
      const candidate = candidates[0]
      if (!candidate) return null
      const rowToken=randomUUID()
      const rows = await service().request<GenerationJob[]>(table, {method: 'PATCH', prefer: 'return=representation',
        searchParams: {id: `eq.${candidate.id}`, user_id: `eq.${candidate.user_id}`, or:'(principal_kind.eq.user,principal_kind.is.null)',
          version:`eq.${candidate.version??1}`, status: 'in.(queued,running)', lease_expires_at: `lt.${now}`},
        body: {status: 'running', lease_token: rowToken, lease_expires_at: expires, updated_at: now, version: (candidate.version ?? 0) + 1}})
      return rows[0] ? {...rows[0],lease_token:rowToken} : null
    }
    const token=randomUUID()
    const claimed=decode(database().query(`UPDATE resume_generation_jobs SET status = 'running', lease_token = ?, lease_expires_at = ?, updated_at = ?, version=coalesce(version,1)+1
      WHERE id = (SELECT id FROM resume_generation_jobs WHERE (principal_kind = 'user' OR principal_kind IS NULL) AND status IN ('queued','running') AND lease_expires_at < ?
      ORDER BY created_at LIMIT 1) RETURNING *`).get(token, expires, now, now) as GenerationJob | null)
    if(claimed)return claimed
    return null
  }

  async renew(job: GenerationJob) {
    return job.principal_kind==='guest'?guestGenerationRepository.renew(job):this.patch(job.user_id, job.id, {lease_expires_at: new Date(Date.now() + leaseDuration).toISOString(), version: (job.version ?? 0) + 1},
      {lease: job.lease_token!, status: 'running'})
  }

  async claim():Promise<GenerationJob|null>{return this.claimUser()}

  async saveClaimedSnapshot(job:GenerationJob,userId:string,historyId:string):Promise<GenerationJob>{
    if(job.principal_kind!=='guest'||!job.user_id.startsWith('guest:')||job.claimed_by!==userId||!['completed','failed'].includes(job.status)||!job.payload.optimized||!historyId){
      throw new Error('只能认领已经归属当前用户的完整访客结果')
    }
    const current=await this.get(userId,job.id)
    const matchesClaim=(row:GenerationJob)=>row.claimed_by===userId&&row.history_id===historyId
      &&createCanonicalDigest(row.payload.input)===createCanonicalDigest(job.payload.input)
    if(current){if(!matchesClaim(current))throw new Error('任务编号已绑定其他结果');return current}
    const saved:GenerationJob={...job,user_id:userId,principal_kind:'user',history_id:historyId,claimed_by:userId,lease_token:null,updated_at:new Date().toISOString()}
    if(env.DATABASE_PROVIDER==='supabase'){
      await service().request(table,{method:'POST',searchParams:{on_conflict:'id'},prefer:'resolution=ignore-duplicates',body:saved})
    } else {
      database().query('INSERT OR IGNORE INTO resume_generation_jobs(id,user_id,status,stage,background,read_at,confirmed_at,history_id,error,created_at,updated_at,lease_token,lease_expires_at,quota_charged,principal_kind,version,substage,result_revision,claimed_by,payload) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(saved.id,userId,saved.status,saved.stage,saved.background?1:0,saved.read_at,saved.confirmed_at,historyId,saved.error,saved.created_at,saved.updated_at,null,saved.lease_expires_at,saved.quota_charged?1:0,'user',saved.version??1,saved.substage??null,saved.result_revision??0,userId,JSON.stringify(saved.payload))
    }
    const result=await this.get(userId,job.id)
    if(!result||!matchesClaim(result))throw new Error('登录任务认领保存失败')
    return result
  }

  async quota(job: GenerationJob, consume: boolean) {
    if (job.principal_kind==='guest') return
    if (env.APP_ENV === 'local' || env.RESUME_QUOTA_UNLIMITED_USER_IDS.includes(job.user_id)) return
    if (env.DATABASE_PROVIDER === 'supabase') {
      // 邀请奖励额度优先：消费时先扣奖励余额，检查时余额大于零直接放行。
      if (consume) {
        if (await referralRewardRepository.consumeBonus(job.user_id)) return
      } else if (await referralRewardRepository.getBonus(job.user_id) > 0) {
        return
      }
    }
    const date = new Intl.DateTimeFormat('en-CA', {timeZone: env.RESUME_QUOTA_TIME_ZONE,
      year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date())
    const rows = await service().request<Array<{allowed: boolean; daily_limit: number; used_count: number}>>(
      '/rest/v1/rpc/consume_generation_job_quota', {method: 'POST', body: {p_job_id: job.id, p_lease_token: job.lease_token,
        p_quota_date: date, p_daily_limit: env.RESUME_DAILY_LIMIT, p_consume: consume}})
    if (!rows[0]?.allowed) throw new ResumeQuotaError(rows[0]?.daily_limit || env.RESUME_DAILY_LIMIT, rows[0]?.used_count || 0)
  }
}

export const generationJobRepository = new GenerationJobRepository()