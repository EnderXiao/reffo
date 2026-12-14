import {loadCompletionBaselineBundle} from './resume-completion-baseline'
import {persistGenerationInputTrace} from './generation-input-trace'
import {generationJobRepository, type GenerationJobRepository} from '@/repositories/generation-job-repository'
import {guestGenerationRepository} from '@/repositories/guest-generation-repository'
import {env} from '@/config/env'
import {resumeHistoryRepository} from '@/repositories/resume-history-repository'
import {singleStepFingerprint, v5SingleStepAdapter} from '@/v5/single-step-adapter'
import {summarizeGenerationJob, type GenerationJob, type GenerationJobPayload} from '@/types/generation-job'
import type {ResumeHistoryRecord, ResultSessionProgressRecord, SaveResumeHistoryInput} from '@/types'
import type {ResumeHistoryRepositoryContract} from '@/repositories/interfaces'
import {publishGenerationJobUpdate} from './generation-job-events'
import {assertGenerationJobVersion, currentGenerationStageFingerprints, hasGenerationStages, withoutGenerationFailure} from './generation-job-version'
import {generationJobFailure} from './generation-job-failure'
import {hasLinkedCompletion} from '@/shared/resume-completion'
import {historyCommitDigest} from './resume-history-commit'
import {createCanonicalDigest} from '@/harness/run-context'

export function generationJobProgress(job: GenerationJob, failed = false): ResultSessionProgressRecord {
  const summary = summarizeGenerationJob(job)
  const progress = {...summary.progress}
  if (failed && job.stage !== 'saving' && !job.payload[job.stage]) progress[job.stage] = 'failed'
  return {analysis:progress.analysis, matching:progress.matching, optimized:progress.optimized, interview:progress.interview}
}

export function generationJobInputDigest(job:GenerationJob){return createCanonicalDigest(job.payload.input)}

export function jobHistory(job: GenerationJob, progress: ResultSessionProgressRecord = generationJobProgress(job)): SaveResumeHistoryInput {
  const {input,analysis,matching,optimized,interview} = job.payload
  if (!analysis) throw new Error('简历分析结果不存在')
  const summary = summarizeGenerationJob(job)
  const context = {company:summary.company,position:summary.position,location:summary.location,
    resumeContent:input.resume_markdown,jdContent:input.jd_text,
    ...(input.jd_parse_id?{jdParseId:input.jd_parse_id}:{}),...(input.resume_parse_id?{resumeParseId:input.resume_parse_id}:{})}
  const normalizedMatching = matching ? {...matching,
    hard_requirements_match:Object.entries(matching.hard_requirements_match??{}).map(([requirement,matched])=>({requirement,matched})),
    skill_match:{...matching.skill_match,matched_skills:matching.skill_match.matched??[],missing_skills:matching.skill_match.missing??[],match_percentage:matching.match_score},
    experience_match:{years_required:0,years_actual:0,match_percentage:0,relevant_experience:matching.experience_match?[matching.experience_match]:[]},
  } : undefined
  const history:SaveResumeHistoryInput = {server_generated:true,generation_origin:{jobId:job.id,inputDigest:generationJobInputDigest(job)},id:'JD-'+job.id,company:summary.company,position:summary.position,
    name:analysis.structured_resume.personal_info.name||'候选人',created_at:job.created_at,quality_score:analysis.quality_score,
    match_score:matching?.match_score??null,tags:(matching?.skill_match.matched??[]).slice(0,3),resume_content:input.resume_markdown,
    jd_content:input.jd_text,optimized_content:optimized?.optimized_resume??'',optimization_suggestions:matching?.optimization_suggestions??[],
    changes_summary:optimized?.changes_summary??[],process_result:{analysis,...(normalizedMatching?{matching:normalizedMatching}:{}),
      ...(optimized?{optimized}:{}),...(interview?{interview}:{})},result_context:context,progress,
    ...(optimized?.completion_document?{completion_baseline:optimized.completion_document}:{}),
    ...(optimized?.action_plan&&optimized.resolved_action_plan?{action_baseline:{actionPlan:optimized.action_plan,resolvedPlan:optimized.resolved_action_plan,
      review:optimized.action_review,changeManifest:optimized.change_manifest,identityState:optimized.identity_state,deliveryState:optimized.delivery_state,matching}}:{})}
  return {...history,commit_id:'generation-'+job.id+'-'+historyCommitDigest(history).slice(0,16)}
}

// 匿名和登录任务只隔离存储与授权，模型执行始终使用同一 worker。
const workerStore:Pick<GenerationJobRepository,'renew'|'patch'|'quota'|'claim'> = {
  patch:(owner,id,changes,guard)=>generationJobRepository.patch(owner,id,changes,guard),
  renew:job=>job.user_id.startsWith('guest:')?guestGenerationRepository.renew(job):generationJobRepository.renew(job),
  quota:async(job,consume)=>{if(!job.user_id.startsWith('guest:'))await generationJobRepository.quota(job,consume)},
  claim:()=>generationJobRepository.claim(),
}

function artifactChanged(before:GenerationJobPayload,after:GenerationJobPayload) {
  return before.analysis!==after.analysis||before.matching!==after.matching||before.optimized!==after.optimized
    ||before.interview!==after.interview||before.interviewFailure!==after.interviewFailure
}

export class GenerationJobWorker {
  private ticking=false
  private active=0
  private preferGuest=false
  private timer?:ReturnType<typeof setInterval>
  constructor(
    private readonly repository:Pick<GenerationJobRepository,'renew'|'patch'|'quota'|'claim'>=workerStore,
    private readonly adapter:Pick<typeof v5SingleStepAdapter,'analyze'|'match'|'generate'|'interview'>=v5SingleStepAdapter,
    private readonly histories:Pick<ResumeHistoryRepositoryContract,'findById'|'findGenerated'|'saveGenerated'|'updateGenerationMetadata'>=resumeHistoryRepository,
    private readonly releaseFingerprint=singleStepFingerprint,
  ) {}

  private async claimNextJob():Promise<GenerationJob|null>{
    if(!env.GUEST_GENERATION_ENABLED)return this.repository.claim()
    this.preferGuest=!this.preferGuest
    if(this.preferGuest){
      try{const guest=await guestGenerationRepository.claim();if(guest)return guest}catch{console.error('[GuestGeneration] 匿名队列暂不可用')}
      return this.repository.claim()
    }
    const user=await this.repository.claim()
    if(user)return user
    try{return await guestGenerationRepository.claim()}catch{console.error('[GuestGeneration] 匿名队列暂不可用');return null}
  }

  async execute(initial:GenerationJob) {
    let job:GenerationJob={...initial,principal_kind:initial.principal_kind??(initial.user_id.startsWith('guest:')?'guest':'user'),version:initial.version??1,result_revision:initial.result_revision??0}
    const guest=job.principal_kind==='guest'
    const owner=job.user_id
    let lostLease=false
    const heartbeat=setInterval(()=>{void this.repository.renew(job).then(row=>{if(!row)lostLease=true}).catch(()=>{lostLease=true})},20000)
    heartbeat.unref?.()
    const save=async(changes:Partial<GenerationJob>)=>{
      if(lostLease)throw new Error('JOB_LEASE_LOST')
      const payloadChanged=changes.payload&&artifactChanged(job.payload,changes.payload)
      const updated=await this.repository.patch(owner,job.id,{...changes,version:(job.version??0)+1,
        result_revision:(job.result_revision??0)+(payloadChanged?1:0)},{lease:job.lease_token??undefined,status:'running'})
      if(!updated){lostLease=true;throw new Error('JOB_LEASE_LOST')}
      job=updated
      publishGenerationJobUpdate(job)
    }
    const trace=async(stage:GenerationJob['stage'],runId?:string)=>{
      await persistGenerationInputTrace(job,stage,runId).catch(()=>console.error('[GenerationTrace] 关联记录暂未写入'))
    }
    const projectHistory=async()=>{
      if(guest||!job.payload.optimized)return
      const input=jobHistory(job)
      // 已落库正文可能包含用户编辑。后续面试只更新 sidecar，绝不能重写正文/文档版本。
      const current=await this.histories.findGenerated({userId:owner,useServiceRole:true},job.id,generationJobInputDigest(job))
      if(current) {
        const updated=await this.histories.updateGenerationMetadata({userId:owner,useServiceRole:true},current,input.process_result,generationJobProgress(job))
        if(!updated)throw Object.assign(new Error('简历正在被其他操作更新，面试结果未覆盖现有修改'),{code:'RESUME_VERSION_CONFLICT'})
        if(!job.history_id)await save({history_id:current.id})
        return
      }
      if(job.payload.optimized.completion_document&&hasLinkedCompletion(job.payload.optimized.completion_document)) {
        const trusted=await loadCompletionBaselineBundle(owner,input.process_result)
        input.action_baseline=trusted.actionBaseline
      }
      const history=await this.histories.saveGenerated({userId:owner,useServiceRole:true},job.id,generationJobInputDigest(job),input)
      if(!history)throw new Error('生成结果历史保存失败')
      await save({history_id:history.id})
    }
    try {
      const saved=guest?null:await this.histories.findGenerated({userId:owner,useServiceRole:true},job.id,generationJobInputDigest(job))
      const savedOptimizedContent=saved?.optimized_content??(saved as (ResumeHistoryRecord & {optimizedContent?:string})|null)?.optimizedContent
      if(saved&&savedOptimizedContent?.trim()&&!job.payload.optimized) {
        // 旧任务只剩历史时保留人工稿，不从陈旧 checkpoint 重跑 Writer。
        await save({history_id:saved.id,status:'completed',substage:null,error:null,lease_token:null,payload:withoutGenerationFailure(job.payload)})
        return
      }
      if(saved&&!job.history_id)await save({history_id:saved.id})
      const fingerprint=this.releaseFingerprint()
      assertGenerationJobVersion(job.payload,fingerprint)
      if(!hasGenerationStages(job.payload))await save({payload:{...job.payload,releaseFingerprint:fingerprint,stageFingerprints:currentGenerationStageFingerprints()}})
      if(!job.payload.analysis) {
        await save({stage:'analysis',substage:'resume_analysis'})
        const result=await this.adapter.analyze(job.payload.input.resume_markdown,owner,{onCacheMiss:async()=>{if(!job.quota_charged)await this.repository.quota(job,false)}})
        if(!job.quota_charged&&(result.cache.status==='miss'||result.cache.status==='disabled')){
          await this.repository.quota(job,true)
          await save({quota_charged:true})
        }
        await trace('analysis',result.runId)
        await save({payload:{...job.payload,analysis:result.data,traceRunIds:{...job.payload.traceRunIds,analysis:result.runId}},stage:'matching',substage:'job_analysis'})
      }
      if(!job.payload.matching) {
        await save({stage:'matching',substage:'job_analysis'})
        const result=await this.adapter.match(job.payload.analysis!.structured_resume,job.payload.input.jd_text,owner,
          {onPhase:async substage=>{await save({stage:'matching',substage})}})
        await trace('matching',result.runId)
        // 匹配结果先持久发布，客户端即可进入结果第一栏，Writer 还未执行。
        await save({payload:{...job.payload,matching:result.data,traceRunIds:{...job.payload.traceRunIds,matching:result.runId}},stage:'optimized',substage:'generation'})
      }
      if(!job.payload.optimized) {
        await save({stage:'optimized',substage:'generation'})
        const result=await this.adapter.generate(job.payload.analysis!.structured_resume,job.payload.matching,owner)
        await trace('optimized',result.runId)
        // 先保存可信阶段产物。历史投影写入失败的重试不再重复模型调用。
        await save({payload:{...job.payload,optimized:result.data,traceRunIds:{...job.payload.traceRunIds,optimized:result.runId}},stage:'saving',substage:'saving'})
      }
      await save({stage:'saving',substage:'saving'})
      await projectHistory()
      if(!job.payload.interview&&!job.payload.interviewFailure) {
        await save({stage:'interview',substage:'interview'})
        try {
          const history=job.history_id?await this.histories.findById({userId:owner,useServiceRole:true},job.history_id):undefined
          const result=await this.adapter.interview(job.payload.analysis,job.payload.matching,history?.optimized_content||job.payload.optimized!.optimized_resume,job.user_id,
            history?{history}:undefined)
          await trace('interview',result.runId)
          await save({payload:{...job.payload,interview:result.data,traceRunIds:{...job.payload.traceRunIds,interview:result.runId}}})
        } catch(error) {
          if(lostLease)throw error
          const {failure}=generationJobFailure(error,'interview')
          await trace('interview',failure.runId)
          await save({payload:{...job.payload,interviewFailure:failure}})
        }
      }
      await save({stage:'saving',substage:'saving'})
      await projectHistory()
      await save({status:'completed',substage:null,error:null,lease_token:null,payload:withoutGenerationFailure(job.payload)})
    } catch(error) {
      console.error('[GenerationJobWorker] execute failed',{jobId:job.id,stage:job.stage,
        errorCode:error&&typeof error==='object'&&'code'in error?String(error.code):'GENERATION_FAILED'})
      if(!lostLease) {
        const {message,failure}=generationJobFailure(error,job.stage)
        await trace(job.stage,failure.runId)
        await save({status:'failed',error:message,lease_token:null,payload:{...job.payload,failure}})
      }
    } finally {clearInterval(heartbeat)}
  }
  async tick(){
    if(this.ticking||this.active>=2)return
    this.ticking=true
    try {
      const job=await this.claimNextJob();if(!job)return
      this.active+=1
      publishGenerationJobUpdate(job)
      void this.execute(job).catch(()=>console.error('[GenerationJobWorker] 任务状态保存失败')).finally(()=>{this.active-=1;void this.tick()})
    } catch {console.error('[GenerationJobWorker] 生成队列不可用，请检查迁移')}
    finally {this.ticking=false}
  }
  start(){if(this.timer)return;this.timer=setInterval(()=>void this.tick(),2000);this.timer.unref?.();void this.tick()}
}
export const generationJobWorker=new GenerationJobWorker()
