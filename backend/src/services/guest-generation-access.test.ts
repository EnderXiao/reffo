import {afterEach,beforeEach,describe,expect,test} from 'bun:test'
import {Database} from 'bun:sqlite'
import {createHmac,createHash,randomUUID} from 'node:crypto'
import {env} from '@/config/env'
import {GuestGenerationRepository} from '@/repositories/guest-generation-repository'
import {GUEST_ACCESS_HEADER,GUEST_SESSION_TTL_MS,MAX_GUEST_RESUME_CHARS,createGuestJob,createGuestBindingDigest,issueSession,readGuestAccess,GuestAccessError} from './guest-generation-access'

const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
const sessionLimits={globalHourlyCap:100,globalDailyCap:100,riskHourlyCap:100,riskDailyCap:100}
let database:Database
let repository:GuestGenerationRepository
let restoreEnv:()=>void
beforeEach(()=>{
  database=new Database(':memory:');database.exec('PRAGMA foreign_keys=ON');repository=new GuestGenerationRepository(database)
  const previous={enabled:env.GUEST_GENERATION_ENABLED,issuePolicy:env.GUEST_GENERATION_ISSUE_POLICY,secret:env.GUEST_GENERATION_TOKEN_SECRET,ttl:env.GUEST_GENERATION_SESSION_TTL_MS,max:env.GUEST_GENERATION_MAX_RESUME_CHARS,retention:env.GUEST_GENERATION_JOB_RETENTION_MS}
  env.GUEST_GENERATION_ENABLED=true;env.GUEST_GENERATION_ISSUE_POLICY=true;env.GUEST_GENERATION_TOKEN_SECRET='test-stable-guest-token-secret-32-characters-min';env.GUEST_GENERATION_SESSION_TTL_MS=3600000;env.GUEST_GENERATION_MAX_RESUME_CHARS=30000;env.GUEST_GENERATION_JOB_RETENTION_MS=3600000
  restoreEnv=()=>{env.GUEST_GENERATION_ENABLED=previous.enabled;env.GUEST_GENERATION_ISSUE_POLICY=previous.issuePolicy;env.GUEST_GENERATION_TOKEN_SECRET=previous.secret;env.GUEST_GENERATION_SESSION_TTL_MS=previous.ttl;env.GUEST_GENERATION_MAX_RESUME_CHARS=previous.max;env.GUEST_GENERATION_JOB_RETENTION_MS=previous.retention}
})
afterEach(()=>{restoreEnv();database.close()})
const resumeText='姓名：小明\n经历：负责 React 项目、接口开发与自动化测试。'
const input=(extra:Record<string,unknown>={})=>({request_id:randomUUID(),resume_markdown:resumeText,preset_jd_id:'software',...extra})

describe('guest generation access',()=>{
  test('issues one-hour opaque tokens and stores only keyed hashes',async()=>{
    const issued=await issueSession(undefined,{enabled:true,riskKey:'trusted-ip-hash'},repository)
    expect(issued.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(Date.parse(issued.expires_at)-Date.now()).toBeGreaterThan(3599000)
    expect(Date.parse(issued.expires_at)-Date.now()).toBeLessThanOrEqual(GUEST_SESSION_TTL_MS)
    const stored=database.query('SELECT token_hash,risk_key_hash FROM guest_generation_sessions').get() as {token_hash:string;risk_key_hash:string}
    expect(stored.token_hash).toBe(createHmac('sha256',env.GUEST_GENERATION_TOKEN_SECRET).update(issued.token).digest('hex'))
    expect(stored.token_hash).not.toBe(issued.token)
    expect(stored.risk_key_hash).toBe(createHmac('sha256',env.GUEST_GENERATION_TOKEN_SECRET).update('risk:trusted-ip-hash').digest('hex'))
  })
  test('reads case-insensitive header names and rejects malformed base64url tokens',async()=>{
    const issued=await issueSession(undefined,{enabled:true},repository)
    const access=await readGuestAccess({'X-REFFO-GUEST-TOKEN':issued.token},repository)
    expect(access.userId).toBe('guest:'+access.sessionId)
    for(const token of [issued.token+'=',issued.token+'!',issued.token.slice(0,-1),'+'+issued.token.slice(1)]){
      await expect(readGuestAccess({[GUEST_ACCESS_HEADER]:token},repository)).rejects.toBeInstanceOf(GuestAccessError)
    }
    await expect(readGuestAccess({[GUEST_ACCESS_HEADER]:issued.token,'X-REFFO-GUEST-TOKEN':issued.token},repository)).rejects.toMatchObject({code:'GUEST_CAPABILITY_REQUIRED'})
  })
  test('allows issuance without captcha unless policy explicitly requires it',async()=>{
    const issued=await issueSession(undefined,{enabled:true},repository)
    expect(issued.token).toBeTruthy()
    await expect(issueSession(undefined,{enabled:true,requireCaptcha:true},repository)).rejects.toMatchObject({code:'GUEST_CHALLENGE_REQUIRED'})
  })
  test('rejects caller-supplied JD, model, prompt, and unknown input fields before persistence',async()=>{
    const issued=await issueSession(undefined,{enabled:true},repository),access=await readGuestAccess({[GUEST_ACCESS_HEADER]:issued.token},repository)
    for(const extra of [{jd_text:'custom JD'}, {model:'custom'}, {prompt:'custom prompt'}, {releaseFingerprint:'attacker'}, {unknown:'no'}]){
      await expect(createGuestJob(access,input(extra) as never,undefined,repository)).rejects.toMatchObject({code:'INVALID_GUEST_INPUT'})
    }
    expect(database.query('SELECT count(*) as count FROM guest_generation_jobs').get()).toEqual({count:0})
  })
  test('enforces hard 20k resume maximum and binds canonical resume plus preset digest',async()=>{
    const issued=await issueSession(undefined,{enabled:true},repository),access=await readGuestAccess({[GUEST_ACCESS_HEADER]:issued.token},repository)
    expect(MAX_GUEST_RESUME_CHARS).toBe(20_000)
    await expect(createGuestJob(access,input({resume_markdown:'a'.repeat(20_001)}) as never,undefined,repository)).rejects.toMatchObject({code:'INVALID_GUEST_RESUME'})
    const digest=createGuestBindingDigest(' '+resumeText.replace('\n','\r\n')+' ','software')
    const job=await createGuestJob(access,input(),undefined,repository)
    expect((await repository.getSessionByTokenHash(access.tokenHash))?.binding_digest).toBe(digest)
    expect(job.payload.input.jd_text).toContain('初级前端工程师')
    expect(job.payload.input.jd_text).not.toContain('custom')
    await expect(createGuestJob({...access,bindingDigest:hash('different')},input(),undefined,repository)).rejects.toMatchObject({code:'GUEST_INPUT_BINDING_MISMATCH'})
  })
  test('read refuses expired capability even when bearer is well formed',async()=>{
    const issued=await issueSession(undefined,{enabled:true},repository)
    database.query('UPDATE guest_generation_sessions SET expires_at=?').run(new Date(Date.now()-1000).toISOString())
    await expect(readGuestAccess({[GUEST_ACCESS_HEADER]:issued.token},repository)).rejects.toMatchObject({code:'GUEST_CAPABILITY_UNAVAILABLE'})
  })
  test('issuance kill switches reject before creating a capability',async()=>{
    env.GUEST_GENERATION_ENABLED=false
    await expect(issueSession(undefined,{enabled:true},repository)).rejects.toMatchObject({code:'GUEST_GENERATION_DISABLED'})
    env.GUEST_GENERATION_ENABLED=true;env.GUEST_GENERATION_ISSUE_POLICY=false
    await expect(issueSession(undefined,{enabled:true},repository)).rejects.toMatchObject({code:'GUEST_ISSUE_POLICY_REQUIRED'})
    expect(database.query("SELECT name FROM sqlite_master WHERE type='table' AND name='guest_generation_sessions'").get()).toBeNull()
  })
})
