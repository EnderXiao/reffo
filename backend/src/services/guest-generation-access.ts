import {createHmac,randomBytes,randomUUID} from 'node:crypto'
import {env} from '@/config/env'
import {isLandingPresetJobId,resolveLandingPresetJob} from '@/config/landing-presets'
import {normalizeMarkdownText} from '@/services/text-normalizer'
import {createCanonicalDigest} from '@/harness/run-context'
import {guestGenerationRepository,GuestGenerationRepositoryError,type GuestGenerationLimits,type GuestGenerationRepository} from '@/repositories/guest-generation-repository'
import type {GenerationJob,GenerationJobInput} from '@/types/generation-job'

export const GUEST_ACCESS_HEADER='x-reffo-guest-token'
export const GUEST_OWNER_PREFIX='guest:'
export const MAX_GUEST_RESUME_CHARS=20_000
export const GUEST_SESSION_TTL_MS=env.GUEST_GENERATION_SESSION_TTL_MS
export type GuestHeaders=Record<string,string|undefined>
export interface GuestIssuePolicy {
  enabled:boolean
  riskKey?:string|null
  validateCaptcha?:(token:string)=>Promise<boolean>
  captchaToken?:string
  requireCaptcha?:boolean
}
export interface GuestAccess {kind:'guest';sessionId:string;userId:string;tokenHash:string;expiresAt:string;jobId:string|null;bindingDigest:string|null;retryCount:number}
export interface GuestCreateInput {request_id:string;resume_markdown:string;preset_jd_id:string;resume_parse_id?:string}
export class GuestAccessError extends Error {
  constructor(readonly code:string,message:string,readonly status:number){super(message);this.name='GuestAccessError'}
}
const SECRET=()=>env.GUEST_GENERATION_TOKEN_SECRET
function enabled(){if(!env.GUEST_GENERATION_ENABLED)throw new GuestAccessError('GUEST_GENERATION_DISABLED','访客体验暂不可用',503);if(SECRET().length<32)throw new GuestAccessError('GUEST_GENERATION_MISCONFIGURED','访客体验暂不可用',503)}
function keyedHash(value:string){return createHmac('sha256',SECRET()).update(value).digest('hex')}
function canonicalResume(value:string){return normalizeMarkdownText(value).trim()}
function maxResumeChars(){return Math.min(MAX_GUEST_RESUME_CHARS,env.GUEST_GENERATION_MAX_RESUME_CHARS)}
function limits():GuestGenerationLimits{return {globalHourlyCap:env.GUEST_GENERATION_GLOBAL_HOURLY_CAP,globalDailyCap:env.GUEST_GENERATION_GLOBAL_DAILY_CAP,riskHourlyCap:env.GUEST_GENERATION_RISK_HOURLY_CAP,riskDailyCap:env.GUEST_GENERATION_RISK_DAILY_CAP}}
function tokenFromHeaders(headers:GuestHeaders) {
  if(!headers||typeof headers!=='object')return null
  const matches=Object.entries(headers).filter(([key])=>key.toLowerCase()===GUEST_ACCESS_HEADER)
  if(matches.length!==1)return null
  const token=matches[0]?.[1]
  if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))return null
  try {if(Buffer.from(token,'base64url').toString('base64url')!==token||Buffer.from(token,'base64url').byteLength!==32)return null} catch {return null}
  return token
}
function assertCreateInput(input:GuestCreateInput) {
  if(!input||typeof input!=='object'||Array.isArray(input))throw new GuestAccessError('INVALID_GUEST_INPUT','访客任务参数无效',400)
  const keys=Object.keys(input as unknown as Record<string,unknown>),allowed=new Set(['request_id','resume_markdown','preset_jd_id','resume_parse_id'])
  if(keys.some(key=>!allowed.has(key)))throw new GuestAccessError('INVALID_GUEST_INPUT','访客体验不支持自定义岗位、模型或提示词',400)
  if(typeof input.request_id!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.request_id))throw new GuestAccessError('INVALID_REQUEST_ID','任务编号无效',400)
  if(typeof input.resume_markdown!=='string')throw new GuestAccessError('INVALID_GUEST_RESUME','简历内容无效',400)
  if(input.resume_parse_id!==undefined&&(typeof input.resume_parse_id!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.resume_parse_id)))throw new GuestAccessError('INVALID_GUEST_PARSE_ID','简历解析编号无效',400)
}
export function getGuestGenerationPublicConfig(){return {enabled:env.GUEST_GENERATION_ENABLED && env.GUEST_GENERATION_ISSUE_POLICY && SECRET().length>=32,sessionTtlMs:GUEST_SESSION_TTL_MS,maxResumeChars:maxResumeChars()}}
export async function issueSession(input:{captcha_token?:string}|undefined,policy:GuestIssuePolicy,repository:GuestGenerationRepository=guestGenerationRepository){
  enabled()
  if(!policy||policy.enabled!==true||!env.GUEST_GENERATION_ISSUE_POLICY)throw new GuestAccessError('GUEST_ISSUE_POLICY_REQUIRED','访客体验签发策略未启用',503)
  if(policy.requireCaptcha){if(!input?.captcha_token||!policy.validateCaptcha)throw new GuestAccessError('GUEST_CHALLENGE_REQUIRED','请完成人机验证后重试',403);let valid=false;try{valid=await policy.validateCaptcha(input.captcha_token)}catch{}if(!valid)throw new GuestAccessError('GUEST_CHALLENGE_INVALID','人机验证未通过',403)}
  if(policy.riskKey!=null&&(typeof policy.riskKey!=='string'||policy.riskKey.length>200))throw new GuestAccessError('GUEST_RISK_KEY_INVALID','访客风险标识无效',400)
  const token=randomBytes(32).toString('base64url'),sessionId=randomUUID(),expiresAt=new Date(Date.now()+GUEST_SESSION_TTL_MS).toISOString()
  const created=await repository.createSession({id:sessionId,token_hash:keyedHash(token),expires_at:expiresAt,risk_key_hash:policy.riskKey?keyedHash('risk:'+policy.riskKey):null},limits())
  if(!created)throw new GuestAccessError('GUEST_RATE_LIMITED','访客体验请求过于频繁，请稍后重试',429)
  return {token,expires_at:expiresAt}
}
export async function readGuestAccess(headers:GuestHeaders,repository:GuestGenerationRepository=guestGenerationRepository):Promise<GuestAccess>{
  enabled();const token=tokenFromHeaders(headers)
  if(!token)throw new GuestAccessError('GUEST_CAPABILITY_REQUIRED','访客访问凭据无效或已过期',401)
  const session=await repository.getSessionByTokenHash(keyedHash(token))
  if(!session)throw new GuestAccessError('GUEST_CAPABILITY_UNAVAILABLE','访客访问凭据无效或已过期',401)
  return {kind:'guest',sessionId:session.id,userId:GUEST_OWNER_PREFIX+session.id,tokenHash:session.token_hash,expiresAt:session.expires_at,jobId:session.job_id,bindingDigest:session.binding_digest,retryCount:session.retry_count}
}
export async function createGuestJob(access:GuestAccess,input:GuestCreateInput,releaseFingerprint?:string,repository:GuestGenerationRepository=guestGenerationRepository):Promise<GenerationJob>{
  enabled()
  if(!access||access.kind!=='guest'||access.expiresAt<=new Date().toISOString())throw new GuestAccessError('GUEST_CAPABILITY_UNAVAILABLE','访客访问凭据无效或已过期',401)
  assertCreateInput(input)
  if(!isLandingPresetJobId(input.preset_jd_id))throw new GuestAccessError('INVALID_GUEST_PRESET','访客体验仅支持指定岗位',400)
  const resume=canonicalResume(input.resume_markdown)
  if(resume.length<10||resume.length>maxResumeChars())throw new GuestAccessError('INVALID_GUEST_RESUME','简历内容长度无效',400)
  const jd=resolveLandingPresetJob(input.preset_jd_id)
  if(!jd)throw new GuestAccessError('INVALID_GUEST_PRESET','访客体验仅支持指定岗位',400)
  const binding=createCanonicalDigest({resume,presetId:input.preset_jd_id,presetDigest:createCanonicalDigest(jd),protocol:'guest-generation-v1'})
  if(access.bindingDigest&&access.bindingDigest!==binding)throw new GuestAccessError('GUEST_INPUT_BINDING_MISMATCH','访客凭据已绑定其他输入',409)
  const fields=jd.split(String.fromCharCode(10)),title=fields.find(line=>line.startsWith('岗位名称：'))?.slice(6)??'',company=fields.find(line=>line.startsWith('公司：'))?.slice(3)??'',location=fields.find(line=>line.startsWith('地点：'))?.slice(3)??''
  const now=new Date().toISOString(),inputJob:GenerationJobInput={resume_markdown:resume,jd_text:jd,preset_jd_id:input.preset_jd_id,company,position:title,location,...(input.resume_parse_id?{resume_parse_id:input.resume_parse_id}:{})}
  const job:GenerationJob={principal_kind:'guest',id:input.request_id,user_id:access.userId,status:'queued',stage:'analysis',substage:'resume_analysis',version:1,result_revision:0,claimed_by:null,background:false,read_at:null,confirmed_at:null,history_id:null,error:null,created_at:now,updated_at:now,lease_token:null,lease_expires_at:now,quota_charged:true,payload:{input:inputJob,...(releaseFingerprint?{releaseFingerprint}:{})}}
  try{return await repository.createJob(access.sessionId,access.tokenHash,job,binding,new Date(Math.min(Date.now()+env.GUEST_GENERATION_JOB_RETENTION_MS,Date.parse(access.expiresAt))).toISOString())}
  catch(error){if(error instanceof GuestGenerationRepositoryError)throw new GuestAccessError(error.code,error.message,error.status);throw error}
}
export const createGuestBindingDigest=(resume:string,presetId:string)=>{
  if(!isLandingPresetJobId(presetId))throw new GuestAccessError('INVALID_GUEST_PRESET','访客体验仅支持指定岗位',400)
  if(typeof resume!=='string')throw new GuestAccessError('INVALID_GUEST_RESUME','简历内容无效',400)
  const normalized=canonicalResume(resume);if(normalized.length<10||normalized.length>maxResumeChars())throw new GuestAccessError('INVALID_GUEST_RESUME','简历内容长度无效',400)
  const preset=resolveLandingPresetJob(presetId)
  if(!preset)throw new GuestAccessError('INVALID_GUEST_PRESET','访客体验仅支持指定岗位',400)
  return createCanonicalDigest({resume:normalized,presetId,presetDigest:createCanonicalDigest(preset),protocol:'guest-generation-v1'})
}
