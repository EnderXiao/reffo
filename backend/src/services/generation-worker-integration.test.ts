import {describe,expect,test} from 'bun:test'
import {GenerationJobWorker} from './generation-jobs'
import {summarizeGenerationJob,type GenerationJob,type GenerationJobPayload} from '@/types/generation-job'
import type {ResumeHistoryRecord} from '@/types'

const analysis={quality_score:80,structured_resume:{personal_info:{name:'测试候选人'},education:[],experience:[],projects:[],skills:{hard_skills:[],soft_skills:[]}},strengths:[],weaknesses:[],suggestions:[],capability_summary:''} as unknown as NonNullable<GenerationJobPayload['analysis']>
const matching={match_score:75,hard_requirements_match:{},skill_match:{matched:[],missing:[]},experience_match:'匹配经验',optimization_suggestions:[]} as unknown as NonNullable<GenerationJobPayload['matching']>
const optimized={optimized_resume:'# 可信简历',changes_summary:[],improvement_score:1} as unknown as NonNullable<GenerationJobPayload['optimized']>
const interview={questions:['介绍真实项目'],story_recommendations:[],follow_up_questions:[]} as unknown as NonNullable<GenerationJobPayload['interview']>
function initial(guest=false):GenerationJob {
  const now=new Date().toISOString()
  return {id:'12345678-1234-4234-8234-123456789abc',user_id:guest?'guest:12345678-1234-4234-8234-123456789def':'owner-worker',principal_kind:guest?'guest':'user',status:'running',stage:'analysis',substage:'resume_analysis',version:1,result_revision:0,background:false,read_at:null,confirmed_at:null,history_id:null,error:null,created_at:now,updated_at:now,lease_token:'worker-lease',lease_expires_at:now,quota_charged:guest,payload:{input:{resume_markdown:'# 源简历，仅含真实经历',jd_text:'岗位描述及职责要求',company:'公司',position:'岗位',location:''}}}
}
function harness(guest=false) {
  let job=initial(guest),history:ResumeHistoryRecord|null=null
  const snapshots:GenerationJob[]=[],calls={analyze:0,match:0,generate:0,interview:0,historyRead:0,historySave:0,historyUpdate:0,quota:0}
  const options={interviewError:false,blockHistoryUpdate:false,failFirstHistorySave:false,loseLeaseAtGeneration:false}
  const owners:string[]=[]
  const repository:ConstructorParameters<typeof GenerationJobWorker>[0]={
    claim:async()=>null,renew:async()=>job,quota:async()=>{calls.quota++},
    patch:async(owner,id,changes,guard)=>{
      if(owner!==job.user_id||id!==job.id||guard?.lease&&guard.lease!==job.lease_token||guard?.status&&guard.status!==job.status)return null
      job={...job,...changes};snapshots.push(structuredClone(job));return job
    },
  }
  const result=<T>(data:T)=>({data,runId:'worker-test-run',parentRunId:'worker-test-parent',steps:[],remainingBudgetMs:480000,cache:{status:'hit' as const}})
  const adapter:ConstructorParameters<typeof GenerationJobWorker>[1]={
    analyze:async(_source,owner)=>{calls.analyze++;owners.push(owner);return result(analysis)},
    match:async(_resume,_jd,owner,request)=>{calls.match++;owners.push(owner);await request?.onPhase?.('job_analysis');await request?.onPhase?.('matching');return result(matching)},
    generate:async(_resume,_matching,owner)=>{
      calls.generate++;owners.push(owner)
      const visible=summarizeGenerationJob(job)
      expect(visible.progress.matching).toBe('done');expect(visible.result_revision).toBe(2)
      expect(job.payload.optimized).toBeUndefined()
      if(options.loseLeaseAtGeneration)job={...job,status:'cancelled',lease_token:null}
      return result(optimized)
    },
    interview:async(_analysis,_matching,_resume,owner)=>{
      calls.interview++;owners.push(owner)
      expect(job.payload.optimized).toEqual(optimized)
      if(!guest)expect(history?.optimized_content).toBe(optimized.optimized_resume)
      if(options.interviewError)throw Object.assign(new Error('temporary provider failure'),{code:'V5_PROVIDER_TEMPORARY_FAILURE'})
      return result(interview)
    },
  }
  const histories:ConstructorParameters<typeof GenerationJobWorker>[2]={
    findById:async()=>{calls.historyRead++;return history},
    findGenerated:async()=>{calls.historyRead++;return history},
    saveGenerated:async(_owner,_jobId,_inputDigest,input)=>{
      calls.historySave++
      if(options.failFirstHistorySave&&calls.historySave===1)throw new Error('history unavailable')
      history={...input,id:input.id!,updated_at:new Date().toISOString()} as ResumeHistoryRecord;return history
    },
    updateGenerationMetadata:async(_owner,previous,metadata,progress)=>{
      calls.historyUpdate++
      if(options.blockHistoryUpdate)return null
      const old=previous.process_result as Record<string,unknown>
      history={...previous,process_result:{...(metadata as Record<string,unknown>),...old},progress,updated_at:new Date().toISOString()};return history
    },
  }
  const worker=new GenerationJobWorker(repository,adapter,histories,()=> 'worker-fixture')
  return {worker,calls,options,owners,snapshots,get:()=>job,getHistory:()=>history,
    resume:()=>{job={...job,status:'running',lease_token:'worker-lease'};return job},
    editHistory:()=>{if(!history)throw new Error('history missing');history={...history,optimized_content:'用户已经编辑的正文',process_result:{...(history.process_result as object),optimized:{optimized_resume:'用户已经编辑的正文',revision:7}}}}}
}

describe('统一 worker 的分阶段持久化',()=>{
  test.each([false,true])('相同模型顺序，匹配立即可读，面试自动继续；guest=%s',async guest=>{
    const h=harness(guest);await h.worker.execute(h.get())
    expect(h.get().status).toBe('completed');expect(h.get().result_revision).toBe(4)
    expect(h.calls).toMatchObject({analyze:1,match:1,generate:1,interview:1})
    expect(new Set(h.owners)).toEqual(new Set([h.get().user_id]))
    expect(h.snapshots.some(s=>s.payload.matching&&!s.payload.optimized)).toBe(true)
    if(guest)expect(h.calls).toMatchObject({historyRead:0,historySave:0,historyUpdate:0,quota:0})
    else expect(h.calls.historySave).toBe(1)
  })
  test('面试失败不撤销可用简历，仍完成同一任务',async()=>{
    const h=harness();h.options.interviewError=true;await h.worker.execute(h.get())
    expect(h.get().status).toBe('completed');expect(h.get().payload.optimized).toEqual(optimized)
    expect(h.get().payload.interviewFailure?.stage).toBe('interview');expect(h.get().payload.failure).toBeUndefined()
    expect(summarizeGenerationJob(h.get())).toMatchObject({resume_ready:true,progress:{optimized:'done',interview:'failed'}})
  })
  test('面试已产出但保存CAS冲突：归因saving，重试不再调用模型',async()=>{
    const h=harness();h.options.blockHistoryUpdate=true;await h.worker.execute(h.get())
    expect(h.get().status).toBe('failed');expect(h.get().payload.failure?.stage).toBe('saving')
    expect(h.get().payload.interview).toEqual(interview);expect(h.get().payload.interviewFailure).toBeUndefined()
    h.options.blockHistoryUpdate=false;await h.worker.execute(h.resume())
    expect(h.get().status).toBe('completed');expect(h.calls).toMatchObject({analyze:1,match:1,generate:1,interview:1})
    expect((h.getHistory()?.process_result as {interview:unknown}).interview).toEqual(interview)
  })
  test('正文保存失败后保留产物，重试仅补保存并继续一次面试',async()=>{
    const h=harness();h.options.failFirstHistorySave=true;await h.worker.execute(h.get())
    expect(h.get().status).toBe('failed');expect(h.get().payload.optimized).toEqual(optimized)
    await h.worker.execute(h.resume())
    expect(h.get().status).toBe('completed');expect(h.calls).toMatchObject({analyze:1,match:1,generate:1,interview:1})
  })
  test('执行中取消失去lease后不保存模型结果、不启动后续面试',async()=>{
    const h=harness();h.options.loseLeaseAtGeneration=true;await h.worker.execute(h.get())
    expect(h.get().status).toBe('cancelled');expect(h.get().payload.optimized).toBeUndefined();expect(h.calls.interview).toBe(0)
  })
})
