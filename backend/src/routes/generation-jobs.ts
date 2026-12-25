import {Elysia,t} from 'elysia'
import {resolveRequestUser,RequestAuthError,type RequestUserContext} from '@/auth/request-context'
import {generationJobRepository} from '@/repositories/generation-job-repository'
import {guestGenerationRepository,GuestGenerationRepositoryError} from '@/repositories/guest-generation-repository'
import {v5CheckpointStorage} from '@/repositories/v5-checkpoint-repository'
import {resumeHistoryRepository} from '@/repositories/resume-history-repository'
import {createCanonicalDigest,createDigest} from '@/harness/run-context'
import {requireLinkedResumeCapability} from '@/services/completion-capabilities'
import {ensureResumeQuotaAvailable,ResumeQuotaError} from '@/services/resume-quota'
import {normalizeMarkdownText} from '@/services/text-normalizer'
import {readGuestAccess,issueSession,createGuestJob,GuestAccessError,GUEST_ACCESS_HEADER,type GuestAccess,type GuestIssuePolicy} from '@/services/guest-generation-access'
import {projectManagedInterview} from '@/services/resume-interview-tasks'
import {loadCompletionBaselineBundle,saveCompletionBaseline} from '@/services/resume-completion-baseline'
import {generationJobWorker,generationJobProgress,jobHistory,generationJobInputDigest} from '@/services/generation-jobs'
import {generationJobRetryChanges} from '@/services/generation-job-version'
import {publishGenerationJobUpdate,subscribeGenerationJobUpdates} from '@/services/generation-job-events'
import {singleStepFingerprint} from '@/v5/single-step-adapter'
import {resolveLandingPresetJob} from '@/config/landing-presets'
import {env} from '@/config/env'
import {getTrustedRemoteAddress} from '@/shared/request-context'
import {summarizeGenerationJob,type GenerationJob} from '@/types/generation-job'
import type {ResumeHistoryRecord} from '@/types'
import {publicResumeHistory} from './resume-history'
import {ResumeHistoryCommitError} from '@/services/resume-history-commit'

const jobParams=t.Object({id:t.String({format:'uuid'})})
const guestIssuePolicy=():GuestIssuePolicy=>({enabled:env.GUEST_GENERATION_ENABLED&&env.GUEST_GENERATION_ISSUE_POLICY})
const hasGuest=(headers:Record<string,string|undefined>)=>Object.keys(headers).some(key=>key.toLowerCase()===GUEST_ACCESS_HEADER)
async function principal(headers:Record<string,string|undefined>):Promise<GuestAccess|({kind:'user'}&RequestUserContext)>{
  if(hasGuest(headers))return readGuestAccess(headers)
  return {kind:'user',...await resolveRequestUser(headers)}
}
function missing():never {throw new GuestAccessError('JOB_NOT_FOUND','未找到生成任务',404)}
async function ownedJob(headers:Record<string,string|undefined>,id:string){
  const owner=await principal(headers)
  if(owner.kind==='guest'&&owner.jobId!==id)return missing()
  const job=owner.kind==='guest'
    ? await guestGenerationRepository.get(owner.userId,id)
    : await generationJobRepository.get(owner.userId,id)
  if(!job)return missing()
  return {owner,job}
}
function object(value:unknown):Record<string,unknown>{return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{}}
async function resultSnapshot(job:GenerationJob):Promise<ResumeHistoryRecord|null>{
  if(!job.payload.analysis)return null
  if(!job.user_id.startsWith('guest:')&&job.history_id){
    const stored=await resumeHistoryRepository.findById({userId:job.user_id,useServiceRole:true},job.history_id)
    if(stored){
      const process={...object(jobHistory(job).process_result),...object(stored.process_result)}
      return publicResumeHistory(projectManagedInterview({...stored,process_result:process,progress:generationJobProgress(job)}))
    }
    throw new GuestAccessError('RESUME_HISTORY_NOT_FOUND','生成记录已删除，请返回首页',404)
  }
  const input=jobHistory(job)
  const current = !job.user_id.startsWith('guest:') ? await resumeHistoryRepository.findGenerated({userId:job.user_id,useServiceRole:true},job.id,generationJobInputDigest(job)) : null
  const process={...object(input.process_result),...object(current?.process_result)}
  const optimized=object(process.optimized)
  const result={...process,optimized:{optimized_resume:'',changes_summary:[],improvement_score:null,...optimized},
    interview:process.interview??{questions:[],story_recommendations:[],follow_up_questions:[]}}
  return publicResumeHistory({id:job.user_id.startsWith('guest:')?'GUEST-'+job.id:'JOB-'+job.id,
    company:input.company,position:input.position,name:input.name,created_at:job.created_at,updated_at:job.updated_at,
    quality_score:input.quality_score,match_score:input.match_score,tags:input.tags,resume_content:input.resume_content,
    jd_content:input.jd_content,optimized_content:input.optimized_content,changes_summary:input.changes_summary,
    optimization_suggestions:input.optimization_suggestions,result_context:input.result_context,progress:input.progress,process_result:result})
}
async function renewBudget(job:GenerationJob){
  const context=job.payload.matching?.jd_structure?._v5_context??job.payload.analysis?.structured_resume?._v5_context
  if(typeof context!=='string')return !job.payload.analysis
  const row=await v5CheckpointStorage.read(createDigest(context),job.user_id)
  if(!row)return false
  const payload=object(row.payload)
  if(payload.budget){payload.budget={deadlineMs:Date.now()+env.V5_SESSION_BUDGET_MS,totalMs:env.V5_SESSION_BUDGET_MS};await v5CheckpointStorage.write({...row,payload})}
  return true
}

export const generationJobRoutes=new Elysia({prefix:'/api/v1/generation-jobs'})
  .onError(({error,set})=>{
    if(error instanceof RequestAuthError||error instanceof ResumeQuotaError||error instanceof GuestAccessError||error instanceof GuestGenerationRepositoryError||error instanceof ResumeHistoryCommitError){
      set.status=error.status;return {success:false,error:{code:error.code,message:error.message}}
    }
    if(error instanceof Error&&'code'in error&&['RESUME_CLIENT_UPGRADE_REQUIRED','JOB_INPUT_CONFLICT'].includes(String(error.code))){set.status=409;return{success:false,error:{code:String(error.code),message:error.message}}}
  })
  .post('/guest-session',async({body,set})=>{
    const remote=getTrustedRemoteAddress()
    if(!remote&&env.APP_ENV!=='local')throw new GuestAccessError('GUEST_RISK_CONTEXT_UNAVAILABLE','访客体验暂不可用',503)
    set.headers['Cache-Control']='no-store'
    return{success:true,data:await issueSession(body,{...guestIssuePolicy(),riskKey:remote??'local-test'})}
  },{body:t.Object({captcha_token:t.Optional(t.String({maxLength:4096}))},{additionalProperties:false}),detail:{summary:'签发受限游客体验凭证',tags:['MVP']}})
  .post('/',async({body,headers,set})=>{
    let job:GenerationJob
    if(hasGuest(headers)){
      const access=await readGuestAccess(headers)
      if(body.preset_jd_id===undefined||body.jd_text!==undefined||body.jd_parse_id!==undefined)throw new GuestAccessError('INVALID_GUEST_INPUT','访客体验仅支持指定岗位',400)
      job=await createGuestJob(access,{request_id:body.request_id,resume_markdown:body.resume_markdown,preset_jd_id:body.preset_jd_id,
        ...(body.resume_parse_id?{resume_parse_id:body.resume_parse_id}:{})},singleStepFingerprint())
    }else{
      requireLinkedResumeCapability(headers)
      const user=await resolveRequestUser(headers)
      const jd=body.preset_jd_id?resolveLandingPresetJob(body.preset_jd_id):body.jd_text
      if(!jd||jd.trim().length<10)throw new GuestAccessError('INVALID_JD','请提供有效岗位描述',400)
      const input={resume_markdown:normalizeMarkdownText(body.resume_markdown).trim(),jd_text:normalizeMarkdownText(jd).trim(),
        company:body.company?.trim()??'',position:body.position?.trim()??'',location:body.location?.trim()??'',
        ...(body.jd_parse_id?{jd_parse_id:body.jd_parse_id}:{}),...(body.resume_parse_id?{resume_parse_id:body.resume_parse_id}:{}),
        ...(body.preset_jd_id?{preset_jd_id:body.preset_jd_id}:{})}
      const existing=await generationJobRepository.get(user.userId,body.request_id)
      if(existing){
        if(createCanonicalDigest(existing.payload.input)!==createCanonicalDigest(input))throw new GuestAccessError('JOB_INPUT_CONFLICT','任务编号已绑定其他输入',409)
        return{success:true,data:summarizeGenerationJob(existing)}
      }
      await ensureResumeQuotaAvailable(user)
      job=await generationJobRepository.create(user.userId,body.request_id,input,singleStepFingerprint())
    }
    set.status=202
    publishGenerationJobUpdate(job)
    void generationJobWorker.tick()
    return{success:true,data:summarizeGenerationJob(job)}
  },{body:t.Object({request_id:t.String({format:'uuid'}),resume_markdown:t.String({minLength:10,maxLength:200000}),
    jd_text:t.Optional(t.String({minLength:10,maxLength:100000})),landing:t.Optional(t.Boolean()),preset_jd_id:t.Optional(t.String({maxLength:50})),
    resume_parse_id:t.Optional(t.String({format:'uuid'})),jd_parse_id:t.Optional(t.String({format:'uuid'})),company:t.Optional(t.String({maxLength:200})),
    position:t.Optional(t.String({maxLength:200})),location:t.Optional(t.String({maxLength:200}))},{additionalProperties:false}),
    detail:{summary:'创建统一分阶段生成任务',tags:['MVP']}})
  .get('/',async({headers,set})=>{const owner=await principal(headers);set.headers['Cache-Control']='no-store';return{success:true,data:(await generationJobRepository.list(owner.userId)).map(summarizeGenerationJob)}},
    {detail:{summary:'读取当前主体任务列表',tags:['MVP']}})
  .get('/events',async({headers,request,set})=>{
    const owner=await principal(headers)
    set.headers['content-type']='text/event-stream; charset=utf-8';set.headers['cache-control']='no-cache, no-transform';set.headers['x-accel-buffering']='no'
    let cleanup:(()=>void)|undefined,heartbeat:ReturnType<typeof setInterval>|undefined,expiry:ReturnType<typeof setTimeout>|undefined
    const encoder=new TextEncoder()
    const stream=new ReadableStream<Uint8Array>({start(controller){
      const close=()=>{cleanup?.();clearInterval(heartbeat);clearTimeout(expiry);try{controller.close()}catch{}}
      const send=(text:string)=>{try{controller.enqueue(encoder.encode(text))}catch{close()}}
      send(': connected\n\n')
      const unsubscribe=subscribeGenerationJobUpdates(event=>{
        if(event.userId!==owner.userId)return
        if(owner.kind==='guest'&&event.job.id!==owner.jobId)return
        send('id: '+event.job.id+':'+event.job.version+'\nevent: job.updated\ndata: '+JSON.stringify(event.job)+'\n\n')
      })
      cleanup=()=>{unsubscribe();cleanup=undefined}
      heartbeat=setInterval(()=>send(': ping\n\n'),10000)
      if(owner.kind==='guest')expiry=setTimeout(close,Math.max(0,Date.parse(owner.expiresAt)-Date.now()))
      request.signal.addEventListener('abort',close,{once:true})
      if(request.signal.aborted)close()
    },cancel(){cleanup?.();clearInterval(heartbeat);clearTimeout(expiry)}})
    return new Response(stream,{headers:new Headers(Object.entries(set.headers).map(([key,value])=>[key,String(value)]))})
  },{detail:{summary:'共享主体任务进度事件',tags:['MVP']}})
  .get('/:id/result',async({params,headers,set})=>{const {job}=await ownedJob(headers,params.id);set.headers['Cache-Control']='no-store';return{success:true,data:{task:summarizeGenerationJob(job),history:await resultSnapshot(job)}}},
    {params:jobParams,detail:{summary:'读取已完成阶段产物，不触发模型',tags:['MVP']}})
  .get('/:id',async({params,headers,set})=>{const {job}=await ownedJob(headers,params.id);set.headers['Cache-Control']='no-store';return{success:true,data:summarizeGenerationJob(job)}},{params:jobParams,detail:{summary:'读取权威任务快照',tags:['MVP']}})
  .post('/:id/claim',async({params,headers})=>{
    requireLinkedResumeCapability(headers)
    const user=await resolveRequestUser(headers)
    const access=await readGuestAccess(headers)
    if(access.jobId!==params.id||!access.bindingDigest)return missing()
    const job=await guestGenerationRepository.get(access.userId,params.id)
    if(!job)return missing()
    if(!['completed','failed'].includes(job.status)||!job.payload.optimized)throw new GuestAccessError('JOB_NOT_READY','请等待当前体验任务完成后保存',409)
    const claimContext=await guestGenerationRepository.acquireClaimContext(access.sessionId,access.tokenHash,job.id,user.userId,access.bindingDigest)
    if(!claimContext)throw new GuestAccessError('GUEST_CLAIM_CONFLICT','该体验正在保存到其他账号或已过期',409)
    try {
    if(!await guestGenerationRepository.claimJob(access.sessionId,access.tokenHash,job.id,user.userId,access.bindingDigest))throw new GuestAccessError('GUEST_CLAIM_CONFLICT','该体验已保存到其他账号或已过期',409)
    const existing=await generationJobRepository.get(user.userId,job.id)
    if(existing && (existing.claimed_by!==user.userId || generationJobInputDigest(existing)!==generationJobInputDigest(job))) {
      throw new GuestAccessError('GUEST_CLAIM_CONFLICT','任务编号已绑定其他结果',409)
    }
    if(existing?.history_id){
      const history=await resumeHistoryRepository.findGenerated({...user,useServiceRole:true},job.id,generationJobInputDigest(job))
      if(history&&history.id===existing.history_id)return{success:true,data:{task:summarizeGenerationJob(existing),history:publicResumeHistory(history)}}
    }
    let history=await resumeHistoryRepository.findGenerated({...user,useServiceRole:true},job.id,generationJobInputDigest(job))
    let payload={...job.payload}
    if(!history){
      const trusted=job.payload.optimized.completion_document?await loadCompletionBaselineBundle(job.user_id,jobHistory(job).process_result):undefined
      if(trusted){const token=await saveCompletionBaseline(user.userId,trusted.document,trusted.actionBaseline);payload={...payload,optimized:{...payload.optimized!,completion_context:token}}}
      const input=jobHistory({...job,user_id:user.userId,payload})
      if(trusted){input.completion_baseline=trusted.document;input.action_baseline=trusted.actionBaseline}
      history=await resumeHistoryRepository.saveGenerated({...user,useServiceRole:true},job.id,generationJobInputDigest(job),input)
    }
    if(!history)throw new GuestAccessError('GUEST_CLAIM_SAVE_FAILED','保存暂未完成，请重试',503)
    const claimed=await generationJobRepository.saveClaimedSnapshot({...job,claimed_by:user.userId,payload},user.userId,history.id)
    await guestGenerationRepository.patch(job.user_id,job.id,{history_id:history.id})
    return{success:true,data:{task:summarizeGenerationJob(claimed),history:publicResumeHistory(history)}}
    } finally { await guestGenerationRepository.releaseClaimContext(access.sessionId,claimContext.context) }
  },{params:jobParams,body:t.Object({},{additionalProperties:false}),detail:{summary:'将本人游客产物保存到登录账号',tags:['MVP']}})
  .post('/:id/:action',async({params,headers})=>{
    const {owner,job}=await ownedJob(headers,params.id)
    const action=params.action,ready=Boolean(job.payload.optimized)
    if(action==='retry')requireLinkedResumeCapability(headers)
    if((action==='background'&&!['queued','running'].includes(job.status))||((action==='read'||action==='confirm')&&!ready)
      ||(action==='retry'&&job.status!=='failed'&&!job.payload.interviewFailure)
      ||(action==='cancel'&&!['queued','running','failed','cancelled'].includes(job.status)))throw new GuestAccessError('JOB_STATE_CHANGED','任务状态已更新，请刷新后重试',409)
    const now=new Date().toISOString()
    if(action==='cancel'&&owner.kind==='user'){
      const stopped=await generationJobRepository.stop(job.user_id,job.id)
      if(!stopped)throw new GuestAccessError('JOB_STATE_CHANGED','任务状态已更新，请刷新后重试',409)
      publishGenerationJobUpdate(stopped)
      return{success:true,data:summarizeGenerationJob(stopped)}
    }
    let changes:Partial<GenerationJob>=action==='background'?{background:true}:action==='read'?{read_at:job.read_at||now}
      :action==='confirm'?{confirmed_at:job.confirmed_at||now,read_at:job.read_at||now}:action==='cancel'?{status:'cancelled',lease_token:null,substage:null}
        :generationJobRetryChanges(job,singleStepFingerprint(),now)
    if(action==='retry'){
      if(!await renewBudget(job)&&job.payload.analysis&&!job.payload.optimized)throw new GuestAccessError('V5_CHECKPOINT_UNAVAILABLE','生成上下文已过期，请重新创建任务',409)
      if(job.payload.interviewFailure){const {interviewFailure:_removed,...payload}=job.payload;changes={...changes,status:'queued',stage:'interview',substage:'interview',payload,lease_token:null,lease_expires_at:now,error:null}}
    }
    if(owner.kind==='guest'&&action!=='retry'){
      const updated=await guestGenerationRepository.patch(job.user_id,job.id,{...changes},{status:job.status})
      if(!updated)throw new GuestAccessError('JOB_STATE_CHANGED','任务状态已更新，请刷新后重试',409)
      publishGenerationJobUpdate(updated)
      return{success:true,data:summarizeGenerationJob(updated)}
    }
    const updated=owner.kind==='guest'&&action==='retry'?await guestGenerationRepository.retry(owner.sessionId,owner.tokenHash,job.id,changes)
      :await generationJobRepository.patch(job.user_id,job.id,{...changes,version:(job.version??0)+1},{status:job.status})
    if(!updated)throw new GuestAccessError('JOB_STATE_CHANGED','任务状态已更新或重试次数已用完',409)
    publishGenerationJobUpdate(updated)
    if(action==='retry')void generationJobWorker.tick()
    return{success:true,data:summarizeGenerationJob(updated)}
  },{params:t.Object({id:t.String({format:'uuid'}),action:t.Union([t.Literal('background'),t.Literal('read'),t.Literal('confirm'),t.Literal('retry'),t.Literal('cancel')])}),
    body:t.Optional(t.Object({},{additionalProperties:false})),detail:{summary:'更新同一任务的展示或恢复状态',tags:['MVP']}})
