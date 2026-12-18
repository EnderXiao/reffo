import type {v5SingleStepAdapter} from '@/v5/single-step-adapter'
import {sanitizeWritingRecoveryDiagnostics, type WritingRecoveryDiagnostics} from '@/v5/writing/recovery-diagnostics'

export type GenerationJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
export type GenerationJobStage = 'analysis' | 'matching' | 'optimized' | 'interview' | 'saving'
export type GenerationJobSubstage = 'resume_analysis' | 'job_analysis' | 'matching' | 'generation' | 'interview' | 'saving' | null
export type GenerationInterviewStatus = 'pending' | 'running' | 'done' | 'failed' | 'unavailable'
export interface GenerationJobFailure {
  code: string
  stage: GenerationJobStage
  runId?: string
  issueCodes: string[]
  blockingIssueCodes?: string[]
  warningIssueCodes?: string[]
  writingRecovery?: WritingRecoveryDiagnostics
  retryable: boolean
  action: string
  occurredAt: string
}
export interface GenerationJobInput {
  resume_markdown: string
  jd_text: string
  jd_parse_id?: string
  resume_parse_id?: string
  preset_jd_id?: string
  company: string
  position: string
  location: string
}
export interface GenerationJobPayload {
  scorePolicy?: import('@/config/env').MatchScorePolicy
  input: GenerationJobInput
  releaseFingerprint?: string
  stageFingerprints?: Partial<Record<'extraction'|'matching'|'generation'|'interview',string>>
  traceRunIds?: Partial<Record<'analysis'|'matching'|'optimized'|'interview', string>>
  failure?: GenerationJobFailure
  interviewFailure?: GenerationJobFailure
  analysis?: Awaited<ReturnType<typeof v5SingleStepAdapter.analyze>>['data']
  matching?: Awaited<ReturnType<typeof v5SingleStepAdapter.match>>['data']
  optimized?: Awaited<ReturnType<typeof v5SingleStepAdapter.generate>>['data']
  interview?: Awaited<ReturnType<typeof v5SingleStepAdapter.interview>>['data']
}
export interface GenerationJob {
  id: string
  principal_kind?: 'user' | 'guest'
  user_id: string
  status: GenerationJobStatus
  stage: GenerationJobStage
  background: boolean
  read_at: string | null
  confirmed_at: string | null
  history_id: string | null
  error: string | null
  created_at: string
  updated_at: string
  lease_token: string | null
  lease_expires_at: string
  quota_charged: boolean
  version?: number
  substage?: GenerationJobSubstage
  result_revision?: number
  claimed_by?: string | null
  payload: GenerationJobPayload
  interview_status?: GenerationInterviewStatus | null
  interview_available_at?: string | null
  interview_lease_token?: string | null
}
export type GenerationStepStatus = 'pending' | 'generating' | 'done' | 'failed'
export interface GenerationJobProgress {
  analysis: GenerationStepStatus
  job_analysis: GenerationStepStatus
  matching: GenerationStepStatus
  optimized: GenerationStepStatus
  interview: GenerationStepStatus
}
export type GenerationJobSummary = Omit<GenerationJob, 'user_id' | 'principal_kind' | 'payload' | 'lease_token' | 'lease_expires_at' | 'quota_charged' | 'claimed_by' | 'version' | 'substage' | 'result_revision' | 'interview_available_at' | 'interview_lease_token'> & {
  company: string
  position: string
  location: string
  score: number | null
  version: number
  substage: GenerationJobSubstage
  result_revision: number
  failure?: GenerationJobFailure
  interview_failure?: GenerationJobFailure
  resume_ready: boolean
  progress: GenerationJobProgress
}
function currentSubstage(job: GenerationJob): GenerationJobSubstage {
  if (job.status === 'completed' || job.status === 'cancelled') return null
  if (job.substage !== undefined && job.substage !== null) return job.substage
  if (job.status !== 'running') return null
  if (job.stage === 'analysis') return 'resume_analysis'
  if (job.stage === 'matching') return 'matching'
  if (job.stage === 'optimized') return 'generation'
  if (job.stage === 'interview') return 'interview'
  return job.stage === 'saving' ? 'saving' : null
}

function publicGenerationFailure(failure: GenerationJobFailure): GenerationJobFailure {
  const {code, stage, runId, issueCodes, blockingIssueCodes, warningIssueCodes, retryable, action, occurredAt} = failure
  const recovery = sanitizeWritingRecoveryDiagnostics(failure.writingRecovery)
  return {code, stage, ...(runId ? {runId} : {}), issueCodes, retryable, action, occurredAt,
    ...(blockingIssueCodes ? {blockingIssueCodes} : {}), ...(warningIssueCodes ? {warningIssueCodes} : {}),
    ...(recovery ? {writingRecovery: {
      initialIssueCodes: recovery.initialIssueCodes, finalIssueCodes: recovery.finalIssueCodes,
      recoveredEntryIds: recovery.recoveredEntryIds,
      decisions: recovery.decisions.map(({attempt, entryId, disposition, issueCodes: codes, issueSubcodes, paragraphIndices, candidateDigest, outcome}) => ({
        attempt, entryId, disposition, issueCodes: codes,
        ...(issueSubcodes && !codes.includes('WRITER_EDITORIAL_LEAK') ? {issueSubcodes} : {}),
        ...(paragraphIndices ? {paragraphIndices} : {}), ...(candidateDigest ? {candidateDigest} : {}), ...(outcome ? {outcome} : {}),
      })),
    }} : {}),
  }
}

export function summarizeGenerationJob(job: GenerationJob): GenerationJobSummary {
  const {user_id, payload, lease_token, lease_expires_at, quota_charged, interview_available_at, interview_lease_token, ...summary} = job
  const basic = payload.matching?.jd_structure?.basic_info
  const failedStage = payload.failure?.stage
  const substage = currentSubstage(job)
  const jobAnalysis: GenerationStepStatus = payload.matching ? 'done'
    : failedStage === 'matching' && substage === 'job_analysis' ? 'failed'
      : substage === 'job_analysis' ? 'generating' : ['matching','generation','interview','saving'].includes(substage??'') ? 'done' : 'pending'
  return {
    id:job.id,status:job.status,stage:job.stage,background:job.background,
    ...(job.interview_status ? {interview_status: job.interview_status} : {}),
    read_at:job.read_at,confirmed_at:job.confirmed_at,history_id:job.history_id,error:job.error,
    created_at:job.created_at,updated_at:job.updated_at,
    version: job.version ?? 0,
    result_revision: job.result_revision ?? 0,
    substage,
    resume_ready: Boolean(payload.optimized?.optimized_resume.trim()),
    progress: {
      analysis: payload.analysis ? 'done' : failedStage === 'analysis' ? 'failed' : substage === 'resume_analysis' ? 'generating' : 'pending',
      job_analysis: jobAnalysis,
      matching: payload.matching ? 'done' : failedStage === 'matching' && substage === 'matching' ? 'failed' : substage === 'matching' ? 'generating' : 'pending',
      optimized: payload.optimized ? 'done' : failedStage === 'optimized' ? 'failed' : substage === 'generation' ? 'generating' : 'pending',
      interview: payload.interview ? 'done' : payload.interviewFailure || failedStage === 'interview' ? 'failed' : job.interview_status === 'done' ? 'done' : job.interview_status === 'running' ? 'generating' : substage === 'interview' ? 'generating' : 'pending',
    },
    company: payload.input.company || basic?.company || '目标公司',
    position: payload.input.position || basic?.title || '目标岗位',
    location: payload.input.location || basic?.location || '',
    score: payload.matching?.match_score ?? null,
    ...(payload.failure ? {failure: publicGenerationFailure(payload.failure)} : {}),
    ...(payload.interviewFailure ? {interview_failure: publicGenerationFailure(payload.interviewFailure)} : {}),
  }
}
