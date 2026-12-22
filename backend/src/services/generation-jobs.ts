import {loadCompletionBaselineBundle} from './resume-completion-baseline'
import {persistGenerationInputTrace} from './generation-input-trace'
import {generationJobRepository, type GenerationJobRepository} from '@/repositories/generation-job-repository'
import {resumeHistoryRepository} from '@/repositories/resume-history-repository'
import {guestGenerationRepository} from '@/repositories/guest-generation-repository'
import {singleStepFingerprint, v5SingleStepAdapter} from '@/v5/single-step-adapter'
import {summarizeGenerationJob, type GenerationJob} from '@/types/generation-job'
import type {ResultSessionProgressRecord, SaveResumeHistoryInput} from '@/types'
import type {ResumeHistoryRepositoryContract} from '@/repositories/interfaces'
import {publishGenerationJobUpdate} from '@/services/generation-job-events'
import {assertGenerationJobVersion, completedStageFingerprints, currentGenerationStageFingerprints, hasGenerationStages, withoutGenerationFailure} from './generation-job-version'
import {generationJobFailure} from './generation-job-failure'
import {isHistoryFullyDelivered} from './generation-job-delivery'
import {hasLinkedCompletion, serializeDraft, validateCompletionDocument} from '@/shared/resume-completion'
import {resumeInterviewVersion} from './resume-interview-tasks'
import {recordGenerationLifecycle} from './generation-lifecycle'
import {historyCommitDigest} from './resume-history-commit'
import {createCanonicalDigest} from '@/harness/run-context'
import {savedInterviewGenerationBasis} from '@/v5/current-interview-snapshot'
import type {ResumeHistoryRecord} from '@/types'

function recoverInitialInterview(history: ResumeHistoryRecord, job: GenerationJob) {
  const result = history.process_result as {interview?: unknown; server_interview_task?: string; optimized?: {completion_document?: unknown}} | undefined
  const optimized = job.payload.optimized
  if (result?.interview || result?.server_interview_task || !optimized?.completion_document) return
  const document = validateCompletionDocument(result?.optimized?.completion_document, history.optimized_content)
  const basis = savedInterviewGenerationBasis(history)
  if (!document.ok || !basis?.completionDocument || !hasLinkedCompletion(document.document) ||
    document.document.documentId !== basis.completionDocument.documentId ||
    document.document.documentId !== optimized.completion_document.documentId) return
  const version = resumeInterviewVersion(optimized.completion_document, optimized.optimized_resume)
  if (version !== resumeInterviewVersion(basis.completionDocument, serializeDraft(basis.completionDocument))) return
  return {version, expectedUpdatedAt: history.updated_at}
}

export function generationJobProgress(job: GenerationJob, failed = false): ResultSessionProgressRecord {
  const stages = ['analysis', 'matching', 'optimized', 'interview'] as const
  const currentIndex = stages.indexOf(job.stage as typeof stages[number])
  const payload = {
    analysis: job.payload.analysis,
    matching: job.payload.matching,
    optimized: job.payload.optimized,
    interview: job.payload.interview,
  }

  return stages.reduce<Record<typeof stages[number], ResultSessionProgressRecord['analysis']>>((progress, stage, index) => {
    progress[stage] = payload[stage]
      ? 'done'
      : failed && index === currentIndex
        ? 'failed'
        : index <= currentIndex
          ? 'generating'
          : 'pending'
    return progress
  }, {
    analysis: 'pending',
    matching: 'pending',
    optimized: 'pending',
    interview: 'pending',
  }) as ResultSessionProgressRecord
}

export function generationJobInputDigest(job: GenerationJob) {
  return createCanonicalDigest(job.payload.input)
}

export function jobHistory(
  job: GenerationJob,
  progress: ResultSessionProgressRecord = generationJobProgress(job),
): SaveResumeHistoryInput {
  const {input, analysis, matching, optimized, interview} = job.payload
  if (!analysis) throw new Error('简历分析结果不存在')
  const summary = summarizeGenerationJob(job)
  const context = {company: summary.company, position: summary.position, location: summary.location,
    resumeContent: input.resume_markdown, jdContent: input.jd_text, ...(input.jd_parse_id ? {jdParseId: input.jd_parse_id} : {}),
    ...(input.resume_parse_id ? {resumeParseId: input.resume_parse_id} : {})}
  const normalizedMatching = matching ? {...matching,
    hard_requirements_match: Object.entries(matching.hard_requirements_match ?? {}).map(([requirement, matched]) => ({requirement, matched})),
    skill_match: {...matching.skill_match, matched_skills: matching.skill_match.matched ?? [],
      missing_skills: matching.skill_match.missing ?? [], match_percentage: matching.match_score},
    experience_match: {years_required: 0, years_actual: 0, match_percentage: 0,
      relevant_experience: matching.experience_match ? [matching.experience_match] : []},
  } : undefined
  const history: SaveResumeHistoryInput = {
    server_generated: true,
    generation_origin: {jobId: job.id, inputDigest: generationJobInputDigest(job)},
    id: `JD-${job.id}`, company: summary.company, position: summary.position,
    name: analysis.structured_resume.personal_info.name || '候选人', created_at: job.created_at,
    quality_score: analysis.quality_score, match_score: matching?.match_score ?? null,
    tags: (matching?.skill_match.matched ?? []).slice(0, 3), resume_content: input.resume_markdown,
    jd_content: input.jd_text, optimized_content: optimized?.optimized_resume ?? '',
    optimization_suggestions: matching?.optimization_suggestions ?? [], changes_summary: optimized?.changes_summary ?? [],
    process_result: {
      analysis,
      ...(normalizedMatching ? {matching: normalizedMatching} : {}),
      ...(optimized ? {optimized} : {}),
      ...(interview ? {interview} : {}),
    },
    result_context: context,
    progress,
    ...(optimized?.completion_document ? {completion_baseline: optimized.completion_document} : {}),
    ...(optimized?.action_plan && optimized?.resolved_action_plan ? {action_baseline: {actionPlan: optimized.action_plan, resolvedPlan: optimized.resolved_action_plan, review: optimized.action_review, changeManifest: optimized.change_manifest, identityState: optimized.identity_state, deliveryState: optimized.delivery_state, matching}} : {}),
  }
  // 每个阶段的内容都不同，提交编号必须按内容寻址：固定用任务编号会让第二次提交撞上
  // resume_history_commits 的幂等校验（RESUME_COMMIT_CONFLICT），并且重试也无法自愈。
  return {...history, commit_id: `generation-${job.id}-${historyCommitDigest(history).slice(0, 16)}`}
}

export class GenerationJobWorker {
  private ticking = false
  private active = 0
  private timer?: ReturnType<typeof setInterval>

  constructor(
    private readonly repository: Pick<GenerationJobRepository, 'renew' | 'patch' | 'quota' | 'claim' | 'commit' | 'stop'> = generationJobRepository,
    private readonly adapter: Pick<typeof v5SingleStepAdapter, 'analyze' | 'match' | 'generate'> = v5SingleStepAdapter,
    private readonly histories: Pick<ResumeHistoryRepositoryContract, 'findById'> = resumeHistoryRepository,
    private readonly releaseFingerprint = singleStepFingerprint,
  ) {}

  async execute(initial: GenerationJob) {
    let job = initial
    let lostLease = false
    const heartbeat = setInterval(() => {
      void this.repository.renew(job).then(value => {if (!value) lostLease = true}).catch(() => {lostLease = true})
    }, 20000)
    heartbeat.unref?.()
    const save = async (changes: Partial<GenerationJob>) => {
      if (lostLease) throw new Error('JOB_LEASE_LOST')
      const updated = await this.repository.patch(job.user_id, job.id, changes, {lease: job.lease_token!, status: 'running'})
      if (!updated) {lostLease = true; throw new Error('JOB_LEASE_LOST')}
      job = updated
      publishGenerationJobUpdate(updated)
    }
    const commit = async (stage: GenerationJob['stage'], payload: GenerationJob['payload'],
      status: 'running' | 'completed', history?: SaveResumeHistoryInput, interviewRecovery?: ReturnType<typeof recoverInitialInterview>) => {
      if (lostLease) throw new Error('JOB_LEASE_LOST')
      const history_id = job.history_id ?? `JD-${job.id}`
      if (history) {
        history.id = history_id
        if (status === 'completed') {
          const digest = createCanonicalDigest({history: historyCommitDigest(history), interview: history.interview_task_version ?? null})
          history.commit_id = `generation-${job.id}-delivery-${digest.slice(0, 16)}`
        } else {
          const digest = createCanonicalDigest({lease: job.lease_token, history: historyCommitDigest(history)})
          history.commit_id = `generation-${job.id}-${digest.slice(0, 16)}`
        }
      }
      let updated: GenerationJob | null
      try {
        updated = await this.repository.commit(job, {stage, payload, status, history_id,
          ...(interviewRecovery ? {interviewRecovery} : {})}, history)
      } catch (error) {
        if (error instanceof Error && error.message === 'JOB_LEASE_LOST') lostLease = true
        throw error
      }
      if (!updated) {
        if (status === 'completed') {
          const stopped = await this.repository.stop(job.user_id, job.id)
          if (stopped) publishGenerationJobUpdate(stopped)
          return
        }
        lostLease = true
        throw new Error('JOB_LEASE_LOST')
      }
      job = updated
      publishGenerationJobUpdate(updated)
    }

    try {
      // A previous attempt may have saved history before losing its final lease.
      // Reuse that record so retry never overwrites subsequent user edits.
      const savedHistory = await this.histories.findById(
        {userId: job.user_id, useServiceRole: true}, job.history_id || `JD-${job.id}`,
      )
      if (savedHistory && isHistoryFullyDelivered(savedHistory)) {
        await commit('saving', withoutGenerationFailure(job.payload), 'completed', undefined, recoverInitialInterview(savedHistory, job))
        return
      }
      // 历史存在但未跑完（分析阶段就已落库）：把 job 关联回这条记录，继续执行剩余阶段。
      if (savedHistory && !job.history_id) {
        await save({history_id: savedHistory.id})
      }
      const fingerprint = this.releaseFingerprint()
      assertGenerationJobVersion(job.payload, fingerprint)
      if (!hasGenerationStages(job.payload) && (!job.payload.stageFingerprints || job.payload.releaseFingerprint !== fingerprint)) {
        await save({payload: {...job.payload, releaseFingerprint: fingerprint, stageFingerprints: currentGenerationStageFingerprints()}})
      }
      if (!job.payload.analysis) {
        if (job.stage !== 'analysis') await save({stage: 'analysis'})
        const result = await this.adapter.analyze(job.payload.input.resume_markdown, job.user_id,
          {scorePolicy: job.payload.scorePolicy ?? 'v3', onCacheMiss: async () => {if (!job.quota_charged) await this.repository.quota(job, false)}})
        const chargeQuota = !job.quota_charged && (result.cache.status === 'miss' || result.cache.status === 'disabled')
        if (chargeQuota) {
          await this.repository.quota(job, true)
          await save({quota_charged: true})
        }
        await persistGenerationInputTrace(job, 'analysis', result.runId)
        const payload = {...job.payload, analysis: result.data, stageFingerprints: completedStageFingerprints(job.payload, 'extraction'),
          traceRunIds: {...job.payload.traceRunIds, ...(result.runId ? {analysis: result.runId} : {})}}
        const history = jobHistory({...job, payload}, {
          analysis: 'done',
          matching: 'generating',
          optimized: 'pending',
          interview: 'pending',
        })
        await commit('matching', payload, 'running', history)
      }
      if (!job.payload.matching) {
        if (job.stage !== 'matching') await save({stage: 'matching'})
        const result = await this.adapter.match(job.payload.analysis!.structured_resume, job.payload.input.jd_text, job.user_id, {
          onPhase: async phase => { await save({substage: phase}) },
        })
        await persistGenerationInputTrace(job, 'matching', result.runId)
        const payload = {...job.payload, matching: result.data, stageFingerprints: completedStageFingerprints(job.payload, 'matching'),
          traceRunIds: {...job.payload.traceRunIds, ...(result.runId ? {matching: result.runId} : {})}}
        const history = jobHistory({...job, payload}, {
          analysis: 'done',
          matching: 'done',
          optimized: 'generating',
          interview: 'pending',
        })
        await commit('optimized', payload, 'running', history)
      }
      if (!job.payload.optimized) {
        if (job.stage !== 'optimized') await save({stage: 'optimized'})
        const result = await this.adapter.generate(job.payload.analysis!.structured_resume, job.payload.matching, job.user_id)
        await persistGenerationInputTrace(job, 'optimized', result.runId)
        await save({stage: 'saving', payload: {...job.payload, optimized: result.data, stageFingerprints: completedStageFingerprints(job.payload, 'generation'),
          traceRunIds: {...job.payload.traceRunIds, ...(result.runId ? {optimized: result.runId} : {})}}})
      }
      if (job.stage !== 'saving') await save({stage: 'saving'})
      const historyInput = jobHistory(job)
      if (job.payload.optimized?.completion_document && hasLinkedCompletion(job.payload.optimized.completion_document)) {
        const trusted = await loadCompletionBaselineBundle(job.user_id, historyInput.process_result)
        historyInput.action_baseline = trusted.actionBaseline
        if (!job.payload.interview) {
          if (!trusted.actionBaseline?.interviewBasis) throw new Error('GENERATION_INTERVIEW_BASIS_MISSING')
          historyInput.interview_task_version = resumeInterviewVersion(job.payload.optimized.completion_document, historyInput.optimized_content)
        }
      }
      await commit('saving', withoutGenerationFailure(job.payload), 'completed', historyInput)
      recordGenerationLifecycle('resume_saved', {jobId: job.id, historyId: job.history_id!, durationMs: Date.now() - Date.parse(job.created_at)})
    } catch (error) {
      if (!lostLease && job.lease_token) {
        const {message, failure} = generationJobFailure(error, job.stage, undefined, Boolean(job.payload.analysis && job.payload.matching))
        if (failure.runId) await persistGenerationInputTrace(job, job.stage, failure.runId)
        const failed = await this.repository.stop(job.user_id, job.id, {lease: job.lease_token,
          stage: job.stage, error: message, payload: {...job.payload, failure}})
        if (failed) {
          publishGenerationJobUpdate(failed)
          recordGenerationLifecycle('generation_failed', {jobId: job.id, code: failure.code, runId: failure.runId})
        }
      }
    } finally {
      clearInterval(heartbeat)
    }
  }

  async tick() {
    if (this.ticking || this.active >= 2) return
    this.ticking = true
    try {
      const job = await this.repository.claim()
      if (!job) return
      publishGenerationJobUpdate(job)
      recordGenerationLifecycle('claimed', {jobId: job.id, durationMs: Date.now() - Date.parse(job.created_at)})
      this.active += 1
      void this.execute(job).catch(() => console.error('生成任务状态保存失败'))
        .finally(() => {this.active -= 1; void this.tick()})
    } catch {
      console.error('生成任务队列不可用，请检查数据库迁移')
    } finally {
      this.ticking = false
    }
  }

  start() {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick(), 2000)
    this.timer.unref?.()
    void this.tick()
  }
}

export const generationJobWorker = new GenerationJobWorker()
const substageForStage = (stage: GenerationJob['stage']) => stage === 'analysis' ? 'resume_analysis' : stage === 'matching' ? 'matching' : stage === 'optimized' ? 'generation' : stage === 'interview' ? 'interview' : 'saving'

const guestGenerationRepositoryAdapter: Pick<GenerationJobRepository, 'claim' | 'renew' | 'patch' | 'commit' | 'stop' | 'quota'> = {
  claim: () => guestGenerationRepository.claim(),
  renew: job => guestGenerationRepository.renew(job),
  patch: async (owner, id, changes, guard) => {
    const current = await guestGenerationRepository.get(owner, id)
    if (!current) return null
    return guestGenerationRepository.patch(owner, id, {
      ...changes,
      result_revision: (current.result_revision ?? 0) + 1,
      ...(changes.stage ? {substage: changes.substage ?? substageForStage(changes.stage)} : {}),
    }, guard)
  },
  commit: async (job, next) => guestGenerationRepository.patch(job.user_id, job.id, {
    stage: next.stage, substage: substageForStage(next.stage), payload: next.payload, status: next.status, history_id: null,
    result_revision: (job.result_revision ?? 0) + 1,
  }),
  stop: async (userId, id, failure) => {
    const current = await guestGenerationRepository.get(userId, id)
    if (!current || current.status === 'completed') return null
    return guestGenerationRepository.patch(userId, id, {
      status: failure ? 'failed' : 'cancelled',
      substage: substageForStage(failure?.stage ?? current.stage),
      payload: failure?.payload ?? current.payload,
      error: failure?.error ?? null,
      result_revision: (current.result_revision ?? 0) + 1,
    })
  },
  quota: async () => {},
}

const guestGenerationHistories: Pick<ResumeHistoryRepositoryContract, 'findById'> = {
  findById: async () => null,
}

export const guestGenerationWorker = new GenerationJobWorker(
  guestGenerationRepositoryAdapter,
  v5SingleStepAdapter,
  guestGenerationHistories,
  singleStepFingerprint,
)
