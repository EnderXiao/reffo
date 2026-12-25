import {recoveryAdviceForErrorCode} from '@/harness/recovery-advice'
import type {GenerationJobFailure, GenerationJobStage} from '@/types/generation-job'
import {V5WorkflowBlockedError} from '@/v5/errors'
import {GenerationJobVersionError} from './generation-job-version'
import {ResumeQuotaError} from './resume-quota'
import {ResumeHistoryCommitError} from './resume-history-commit'
import {sanitizeWritingRecoveryDiagnostics} from '@/v5/writing/recovery-diagnostics'

const stageNames: Record<GenerationJobStage, string> = {
  analysis: '源简历分析', matching: '岗位分析', optimized: '相契简历', interview: '面试建议', saving: '结果保存',
}
const diagnosticCode = /^[A-Z][A-Z0-9_]{0,99}$/
const runIdentifier = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/

/** Persist correlation and error categories only, never model text or source details. */
export function generationJobFailure(error: unknown, stage: GenerationJobStage, now = new Date().toISOString(), hasSourceAndMatching = false) {
  const workflowError = error instanceof V5WorkflowBlockedError ? error : undefined
  const knownError = workflowError ?? (error instanceof ResumeQuotaError || error instanceof GenerationJobVersionError || error instanceof ResumeHistoryCommitError ? error : undefined)
  const code = knownError && diagnosticCode.test(knownError.code) ? knownError.code : 'GENERATION_FAILED'
  const advice = recoveryAdviceForErrorCode(code)
  const runId = workflowError?.runId && runIdentifier.test(workflowError.runId) ? workflowError.runId : undefined
  const issues = workflowError?.issues.filter(issue => diagnosticCode.test(issue.code)) ?? []
  const issueCodes = [...new Set(issues.map(issue => issue.code))]
  const blockingIssueCodes = [...new Set(issues.filter(issue => issue.severity === 'error').map(issue => issue.code))]
  const warningIssueCodes = [...new Set(issues.filter(issue => issue.severity === 'warning').map(issue => issue.code))]
  const writingRecovery = sanitizeWritingRecoveryDiagnostics(workflowError?.writingRecovery)
  let retryable = advice.retryable
  let action = advice.action
  let message = `${stageNames[stage]}暂未完成，任务已停止。请保留当前材料，待服务修复后再生成。`

  if (error instanceof ResumeQuotaError) {
    message = error.message
    action = 'wait_for_quota_reset'
    retryable = false
  } else if (error instanceof GenerationJobVersionError) {
    message = error.message
    action = 'restart_with_current_release'
    retryable = true
  } else if (error instanceof ResumeHistoryCommitError) {
    message = error.code === 'RESUME_GENERATION_ORIGIN_CONFLICT'
      ? '历史编号已被其他记录占用，已保留当前生成结果。'
      : '简历保存版本发生冲突，当前正文已保留，请重试保存。'
    retryable = error.code !== 'RESUME_GENERATION_ORIGIN_CONFLICT'
    action = retryable ? 'retry_preserved_checkpoint' : 'inspect_history_origin'
  } else if (code === 'RESUME_STAGE_BUSY') {
    message = '相同内容正在处理中，已完成的步骤已保留，请稍后重试。'
    retryable = true
  } else if (code === 'V5_CONTEXT_BUDGET_EXCEEDED') {
    message = `${stageNames[stage]}处理超出本次服务容量，已停止生成。请保留原材料，待服务修复后再生成。`
  } else if (workflowError?.state === 'provider_failure') {
    retryable = workflowError.retryable
    action = retryable ? 'retry_preserved_checkpoint' : 'inspect_provider_configuration'
    message = retryable ? '模型服务暂时不可用，已完成的步骤已保留，请稍后重试。'
      : '模型服务请求未完成，已停止生成。需要检查服务配置后再生成。'
  } else if (code === 'V5_JOB_SOURCE_UNREADABLE') {
    message = '未读取到可用的岗位描述，请补充 JD 文本后再生成。'
    action = 'provide_job_description'
  } else if (stage === 'optimized' && code === 'V5_SUPPORTED_WRITING_BLOCKED' && blockingIssueCodes.includes('WRITER_EDITORIAL_LEAK')) {
    const attempted = writingRecovery?.decisions.some(decision => decision.attempt > 0
      || decision.disposition === 'local_recovery' && (decision.outcome === 'applied' || decision.outcome === 'validated'))
    message = attempted ? '已尝试调整正文，部分表述仍未通过检查。' : '正文中有表述需要检查，本次未生成可投递版本。'
    if (hasSourceAndMatching) message += '已保留源简历和岗位分析。'
    retryable = false
    action = 'inspect_stage_validation'
  } else if (workflowError?.state === 'blocked_fact_validation' || workflowError?.state === 'blocked_input_validation'
    || code === 'V5_SCHEMA_VALIDATION_FAILED') {
    message = `${stageNames[stage]}结果未通过完整性或准确性检查，已停止后续生成。请保留当前材料，待服务修复后再生成。`
    retryable = false
    action = 'inspect_stage_validation'
  } else if (workflowError?.state === 'blocked_quality_validation') {
    message = `${stageNames[stage]}结果未达到交付质量要求，已停止交付。请保留当前材料，待服务修复后再生成。`
    retryable = false
    action = 'inspect_delivery_quality'
  }

  const failure: GenerationJobFailure = {code, stage, ...(runId ? {runId} : {}), issueCodes, blockingIssueCodes, warningIssueCodes,
    ...(writingRecovery ? {writingRecovery} : {}), retryable, action, occurredAt: now}
  return {message, failure}
}
