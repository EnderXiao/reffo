import {bindPreparationTopicsToCases} from '@/v5/preparation-topics'
import {routeSourceInformation} from '@/v5/writing/information-routing'
import {buildEditorialActionLedger, actionEvidenceScores, actionWritingFocus, bindEditorialActionsToEntries, resolveGeneratedDetailActions, buildCompiledActionReview} from '@/v5/writing/action-ledger'
import {buildResumeStructureBasis} from '@/v5/writing/structure-manifest'
import {buildChangeManifest} from '@/shared/resume-actions'
import {buildDetailSeeds, safeRecoveredEntry} from '@/v5/writing/detail-ledger'
import {assessResumeDelivery} from '@/services/resume-delivery-assessment'
import {attachIdentityCompletion, serializeDraft, hasLinkedCompletion} from '@/shared/resume-completion'
import { createHarnessEventBus, type HarnessEventBus } from '@/harness/event-bus'
import { createHarnessEvent } from '@/harness/events'
import { createDigest, type RunContext, type StepExecutionContext } from '@/harness/run-context'
import { runHarnessedRequest, type HarnessedRequestContext } from '@/harness/harnessed-request'
import { runStep, StepRunError, StepTimeoutError, type StepRunSnapshot } from '@/harness/run-step'
import { logHarnessEvent } from '@/harness/subscribers/log-subscriber'
import { PersistenceSubscriber } from '@/harness/subscribers/persistence-subscriber'
import { TraceSubscriber } from '@/harness/subscribers/trace-subscriber'
import type { LlmProvider } from '@/providers/llm-provider'
import {fallbackLlmProvider} from '@/providers/fallback-provider'
import { env } from '@/config/env'
import { assertV5ProductionWorkflow } from '@/config/v5-release'
import { buildRequirementAnalysis } from '@/v5/targeting/presentation'
import { canonicalizeSourceDocument } from '@/v5/canonical-source'
import { buildCompositionBlueprint } from '@/v5/composition/blueprint'
import { buildWritingPlan, writingPayload } from '@/v5/writing/plan'
import { compileWritingArtifact, SupportedWritingError, WRITING_COMPILER_VERSION, WRITING_QUALITY_CODES } from '@/v5/writing/compiler'
import { SUPPORTED_WRITING_POLICY } from '@/v5/writing/facts'
import { compileCompositionArtifact, CompositionCompileError } from '@/v5/composition/compiler'
import {
  materializeDslComposition,
  P06_DSL_CONTRACT_VERSION,
  P06DslValidationError,
  type P06DslOutput,
} from '@/v5/composition/dsl'
import { CompositionBlueprintFeasibilityError } from '@/v5/composition/validator'
import type {
  CompositionCompileDiagnostics,
  P06CompositionOutput,
} from '@/v5/composition/contract'
import {
  DEFAULT_RESUME_EXTRACTION_CONCURRENCY,
  consolidateResumeExtractionScopes,
  mergeResumeExtractionCandidates,
  normalizeResumeExtractionChunkCandidate,
  orderResumeExtractionCandidates,
  resumeExtractionInitialRepairBudget,
  resumeExtractionMaxRepairBudget,
  ResumeExtractionChunkCapacityError,
  ResumeExtractionChunkPlanError,
  splitResumeDocument,
  validateResumeExtractionChunkPlan,
} from '@/v5/chunked-resume-extraction'
import { buildAdaptiveStrategy } from '@/v5/adaptive-policy'
import { boundedMap } from '@/v5/bounded-map'
import { writeValidatedEntries } from '@/v5/writing/entry-correction'
import { assertEntryDeliveryProjection, buildEntryWritingPlan, compileEntryWriting, ENTRY_WRITING_POLICY } from '@/v5/writing/entries'
import { assignEntryStrategyActions, buildStrategyActionPlan, buildStrategyReview, completeEntryStrategyEvidence,
  type StrategyActionPlan, type EntryParagraphReference } from '@/v5/writing/strategy-outcomes'
import { EntrySetValidationError } from '@/v5/writing/entry-set'
import { EntryJsonStream, EntryPreviewJournal, type EntryStreamEvent } from '@/v5/writing/entry-stream'
import {
  buildJobRequirementBundle,
  buildResumeEvidenceBundle,
  V5EvidenceValidationError,
  validateJobExtractionCandidate,
  validateResumeExtractionCandidate,
} from '@/v5/evidence'
import { calculateV5MatchScore } from '@/v5/match-score'
import {
  assessV5DeliveryGate,
  buildV5DeliveryDiagnostics,
  buildV5FailureDiagnostics,
} from '@/v5/delivery-gate'
import { V5WorkflowBlockedError } from '@/v5/errors'
import { renderSourcePreservingArtifact } from '@/v5/safe-renderer'
import { V5PromptBudgetError } from '@/v5/prompt-compiler'
import {
  P01_VALIDATION_OBSERVATION_VERSION,
  bucketP01ValidationIssues,
  measureP01Retention,
  type P01RetentionCounts,
  type P01ValidationLayer,
  type P01ValidationObservationV1,
  type P01ValidationOutcome,
} from '@/v5/p01-validation-diagnostics'
import type {
  V5WorkflowPlugin,
} from '@/v5/plugins/contract'
import {
  V5PluginExecutionError,
} from '@/v5/plugins/registry'
import {
  V5ResumeExtractionCacheError,
  type ResumeExtractionComputeContext,
  type TrustedResumeExtractionCache,
} from '@/v5/resume-extraction-cache'
import {
  runV5StructuredStage,
  V5ProviderCallError,
  V5StructuredOutputError,
} from '@/v5/stage-runner'
import { V5StageRuntime } from '@/v5/stage-runtime'
import { buildInterviewContext } from '@/v5/interview-context'
import type { V5PromptComponent } from '@/v5/prompts'
import { JOB_TARGETING_POLICY, type JobFitMap, type TargetedJobExtraction } from '@/v5/targeting/contracts'
import { buildJobTargets, validateTargetedJobExtraction } from '@/v5/targeting/profile'
import {hasReadableJobSource, recoverJobExtractionFromSource} from '@/v5/targeting/job-source-recovery'
import { compactTargetingResume, coreTaskEvidence, projectLegacyMatch, targetingEvidenceScores, validateJobFitMap } from '@/v5/targeting/fit'
import { repairJobFitMap } from '@/v5/targeting/fit-repair'
import {MatchingResourceBudget, MATCHING_STEP_TIMEOUT_MS} from '@/v5/targeting/matching-budget'
import { buildWritingFocus } from '@/v5/planning/writing-focus'
import type {
  GeneratedResumeArtifact,
  JobExtractionCandidate,
  ResumeAgentState,
  ResumeExtractionCandidate,
  StrategyResolution,
  ValidationIssue,
  ValidationResult,
  V5ResumeExtractionResult,
  InterviewPreparation,
  V5MatchAnalysis,
  V5ResumePlan,
  V5StageEnvelope,
  V5WorkflowResult,
} from '@/v5/types'
import { V5_SCHEMA_VERSION, V5_WORKFLOW_VERSION } from '@/v5/types'
import {
  buildDeterministicV5ResumePlan,
  plannedContentEvidenceIds,
  RELAXED_PLAN_ADVISORY_CODES,
  RELAXED_RELEASE_ADVISORY_CODES,
  validateGeneratedResumeArtifact,
  validateV5MatchAnalysis,
  validateInterviewPreparation,
  validateV5ResumePlan,
} from '@/v5/validators'

export interface V5WorkflowInput {
  scorePolicy?: import('@/config/env').MatchScorePolicy
  resumeMarkdown: string
  jobDescription: string
  outputLanguage?: string
  /** @deprecated Release gating is deterministic; this flag is ignored. */
  enableQualityJudge?: boolean
  workflowTimeoutMs?: number
  signal?: AbortSignal
  onAnalysisSucceeded?: () => void | Promise<void>
  onMatchingPhase?: (phase: 'job_analysis' | 'matching') => void | Promise<void>
}

/** 仅供服务端适配器保存/恢复，HTTP 请求不能提供这些可信证据。 */
export interface V5MatchingCheckpoint {
  decisionDiagnostics?: V5WorkflowResult['decisionDiagnostics']
  stepStatuses: StepRunSnapshot[]
  state: 'matched'
  runId: string
  input: Pick<V5WorkflowInput, 'resumeMarkdown' | 'jobDescription'>
  extraction: V5ResumeExtractionResult
  canonicalJobDocument: V5ResumeExtractionResult['canonicalSourceDocument']
  jobCandidate: JobExtractionCandidate | TargetedJobExtraction
  jobExtractionMode?: 'source_recovery'
  jobRequirementBundle: V5WorkflowResult['jobRequirementBundle']
  matchAnalysis: V5MatchAnalysis
  matchScore: V5WorkflowResult['matchScore']
  jobFitMap?: JobFitMap
  requirementAnalysis?: V5WorkflowResult['requirementAnalysis']
}

interface RepairableStageResolution {
  origin: 'primary' | 'repair' | 'deterministic_primary' | 'deterministic_fallback'
  repairCount: number
  triggerIssueCodes: string[]
}

export interface V5ResumeExtractionInput {
  resumeMarkdown: string
  workflowTimeoutMs?: number
  signal?: AbortSignal
}

export type V5ArtifactGenerationMode = 'writer_v1' | 'dsl_v1' | 'composition_v1' | 'legacy'

export interface V5WorkflowOptions {
  provider?: LlmProvider
  judgeProvider?: LlmProvider
  resumeExtractionCache?: TrustedResumeExtractionCache
  eventBus?: HarnessEventBus
  enableDefaultSubscribers?: boolean
  pluginOverrides?: Partial<Record<V5BuiltinPluginId, V5WorkflowPlugin<unknown, unknown>>>
  /** Writer is opt-in until real-data/human acceptance; never selected from raw HTTP input. */
  artifactGenerationMode?: V5ArtifactGenerationMode
  /** Non-default bounded editorial experiment; no route or production toggle. */
  writingEditorialPolicy?: 'document-editorial-v1'
  entryWritingPolicy?: typeof ENTRY_WRITING_POLICY
  onEntryStreamEvent?: (event: EntryStreamEvent) => void
  jobTargetingPolicy?: typeof JOB_TARGETING_POLICY | 'job-targeted-v1'
  onTargetingAnalysis?: (analysis: { profile: TargetedJobExtraction['jobSuccessProfile']; targets: ReturnType<typeof buildJobTargets>; fit: JobFitMap }) => Promise<void>
}

export function calculateResumeExtractionTimeoutMs(remainingMs: number) {
  const safeRemainingMs = Math.max(1, Math.floor(remainingMs))
  return Math.min(
    safeRemainingMs,
    600000,
    Math.max(300000, Math.floor(safeRemainingMs * 0.7))
  )
}

const P08_STRUCTURAL_REPAIR_CODES = new Set([
  'BUDGET_EXCEEDED',
  'CLAIM_TEXT_AMBIGUOUS',
  'CLAIM_TEXT_NOT_FOUND',
  'DUPLICATE_CLAIM_ID',
  'EMPTY_SCOPE',
  'HEADING_POLICY_VIOLATION',
  'SECTION_ORDER_MISMATCH',
  'TRANSFORMATION_CONTRACT_MISMATCH',
])

export function shouldAttemptV5ArtifactRepair(issues: ValidationIssue[]) {
  const errors = issues.filter(item => item.severity === 'error')
  return errors.length > 0 && errors.every(item => P08_STRUCTURAL_REPAIR_CODES.has(item.code))
}

export function hasV5BlockingStructureIssue(issues: ValidationIssue[]) {
  return issues.some(item => (
    item.severity === 'error'
    && /SCOPE|HEADING|BUDGET|SECTION|TIMELINE/.test(item.code)
  ))
}

export type V5BuiltinPluginId =
  | 'canonical-source'
  | 'resume-extraction'
  | 'job-extraction'
  | 'matching'
  | 'adaptive-policy'
  | 'resume-planning'
  | 'artifact-generation'
  | 'fact-judge'
  | 'quality-judge'
  | 'response-compatibility'

function createDefaultEventBus() {
  const eventBus = createHarnessEventBus()
  const traceSubscriber = new TraceSubscriber()
  const persistenceSubscriber = new PersistenceSubscriber()
  eventBus.subscribe('*', traceSubscriber.handle)
  eventBus.subscribe('*', persistenceSubscriber.handle)
  eventBus.subscribe('*', logHarnessEvent)
  return eventBus
}

export function buildModelSafeResumeEvidenceBundle(bundle: V5WorkflowResult['resumeEvidenceBundle']) {
  const evidenceAtoms = bundle.evidenceAtoms.filter(atom => (
    atom.status !== 'excluded' && !atom.riskFlags.includes('sensitive_pii')
  ))
  const allowedEvidenceIds = new Set(evidenceAtoms.map(atom => atom.evidenceId))
  const filterEvidenceIds = (ids: string[]) => ids.filter(id => allowedEvidenceIds.has(id))
  const timeline = bundle.timeline
    .map(item => ({ ...item, evidenceIds: filterEvidenceIds(item.evidenceIds) }))
    .filter(item => item.evidenceIds.length > 0)
  const allowedScopeIds = new Set(timeline.map(item => item.scopeId))
  return {
    ...bundle,
    identity: {
      name: {
        value: bundle.identity.name.value,
        evidenceIds: filterEvidenceIds(bundle.identity.name.evidenceIds),
      },
      email: { value: null, evidenceIds: [] },
      phone: { value: null, evidenceIds: [] },
      cityLevelLocation: {
        value: bundle.identity.cityLevelLocation.value,
        evidenceIds: filterEvidenceIds(bundle.identity.cityLevelLocation.evidenceIds),
      },
      links: [],
    },
    timeline,
    sections: bundle.sections
      .map(item => ({
        ...item,
        scopeIds: item.scopeIds.filter(id => allowedScopeIds.has(id)),
        evidenceIds: filterEvidenceIds(item.evidenceIds),
      }))
      .filter(item => item.scopeIds.length > 0 || item.evidenceIds.length > 0),
    evidenceAtoms,
    unmappedFragments: [],
    conflicts: bundle.conflicts
      .map(item => ({ ...item, evidenceIds: filterEvidenceIds(item.evidenceIds) }))
      .filter(item => item.evidenceIds.length > 0),
  }
}

export function buildCompactMatchingResumeContext(bundle: V5WorkflowResult['resumeEvidenceBundle']) {
  const safe = buildModelSafeResumeEvidenceBundle(bundle)
  return {
    sourceDocument: { primaryLanguage: safe.sourceDocument.primaryLanguage },
    timeline: safe.timeline.map(item => ({
      scopeId: item.scopeId,
      kind: item.kind,
      organization: item.organization,
      title: item.title,
    })),
    evidenceAtoms: safe.evidenceAtoms.map(atom => ({
      evidenceId: atom.evidenceId,
      sourceScopeId: atom.sourceScopeId,
      verbatimText: atom.verbatimText,
      normalizedClaim: atom.normalizedClaim,
      claimType: atom.claimType,
      status: atom.status,
      attributionLevel: atom.attributionLevel,
      sourceActionVerb: atom.sourceActionVerb,
      qualifiers: atom.qualifiers,
      numericAtoms: atom.numericAtoms,
      riskFlags: atom.riskFlags,
    })),
    conflicts: safe.conflicts,
    extractionCoverage: {
      coverageRatio: safe.extractionCoverage.coverageRatio,
      highImportanceUnmappedCount: safe.extractionCoverage.highImportanceUnmappedCount,
    },
  }
}

export function buildCompactMatchingJobContext(bundle: V5WorkflowResult['jobRequirementBundle']) {
  return {
    basicInfo: bundle.basicInfo,
    requirementAtoms: bundle.requirementAtoms.map(atom => ({
      requirementId: atom.requirementId,
      verbatimText: atom.verbatimText,
      normalizedRequirement: atom.normalizedRequirement,
      category: atom.category,
      importance: atom.importance,
      logicGroupId: atom.logicGroupId,
      logicOperator: atom.logicOperator,
      explicitness: atom.explicitness,
    })),
    explicitCompanySignals: bundle.explicitCompanySignals,
    explicitLocationSignals: bundle.explicitLocationSignals,
    uncertainties: bundle.uncertainties,
    sourcedContext: bundle.sourcedContext,
  }
}

function structuredIssues(error: V5StructuredOutputError): ValidationIssue[] {
  if (error.validationIssues.length === 0) {
    return [{
      issueId: `issue_${createDigest([error.component, error.code]).slice(0, 16)}`,
      severity: 'error',
      code: error.code,
      outputPath: null,
      claimId: null,
      evidenceIds: [],
      requirementIds: [],
      message: error.message,
      expectedConstraint: '输出必须通过当前阶段严格 JSON Schema',
      replacementText: null,
    }]
  }
  return error.validationIssues.map((item, index) => ({
    issueId: `issue_${createDigest([error.component, item.path, item.code, index]).slice(0, 16)}`,
    severity: 'error',
    code: error.code,
    outputPath: item.path || null,
    claimId: null,
    evidenceIds: [],
    requirementIds: [],
    message: item.message,
    expectedConstraint: '输出必须通过当前阶段严格 JSON Schema',
    replacementText: null,
  }))
}

function unwrapStepRunError(error: unknown) {
  let cause = error
  while (cause instanceof StepRunError) cause = cause.cause
  return cause
}

function normalizeBlockedError(error: unknown): V5WorkflowBlockedError {
  const cause = unwrapStepRunError(error)
  if (cause instanceof StepTimeoutError) {
    return new V5WorkflowBlockedError({code: 'V5_WORKFLOW_TIMEOUT', state: 'provider_failure',
      message: cause.message, retryable: true, httpStatus: 503})
  }
  if (cause instanceof V5PluginExecutionError) {
    if (cause.code === 'PLUGIN_TIMEOUT' || cause.code === 'PLUGIN_CANCELLED') {
      return new V5WorkflowBlockedError({
        code: cause.code === 'PLUGIN_TIMEOUT' ? 'V5_WORKFLOW_TIMEOUT' : 'V5_WORKFLOW_CANCELLED',
        state: 'provider_failure',
        message: cause.message,
        retryable: true,
        httpStatus: 503,
      })
    }
    const nested = normalizeBlockedError(cause.cause)
    return nested
  }
  if (cause instanceof V5WorkflowBlockedError) return cause
  if (cause instanceof V5ProviderCallError) {
    if (cause.cause instanceof V5WorkflowBlockedError) return cause.cause
    return new V5WorkflowBlockedError({
      code: cause.retryable ? 'V5_PROVIDER_TEMPORARY_FAILURE' : 'V5_PROVIDER_REQUEST_FAILED',
      state: 'provider_failure',
      message: cause.retryable ? '模型服务暂时不可用。' : '模型请求未被接受或未完成。',
      retryable: cause.retryable,
      httpStatus: cause.retryable ? 503 : 502,
      providerStatus: cause.status,
    })
  }
  if (cause instanceof V5PromptBudgetError) {
    return new V5WorkflowBlockedError({
      code: cause.code,
      state: 'blocked_input_validation',
      message: cause.message,
    })
  }
  if (cause instanceof ResumeExtractionChunkCapacityError) {
    return new V5WorkflowBlockedError({
      code: cause.code,
      state: 'blocked_input_validation',
      message: cause.message,
    })
  }
  if (cause instanceof ResumeExtractionChunkPlanError) {
    return new V5WorkflowBlockedError({
      code: cause.code,
      state: 'blocked_input_validation',
      message: cause.message,
    })
  }
  if (cause instanceof V5EvidenceValidationError) {
    return new V5WorkflowBlockedError({
      code: cause.code,
      state: 'blocked_input_validation',
      message: cause.message,
      issues: cause.issues,
    })
  }
  if (cause instanceof V5ResumeExtractionCacheError) {
    return new V5WorkflowBlockedError({
      code: cause.code,
      state: 'blocked_input_validation',
      message: cause.message,
    })
  }
  if (cause instanceof V5StructuredOutputError) {
    return new V5WorkflowBlockedError({
      code: cause.code,
      state: cause.code === 'V5_OUTPUT_TRUNCATED'
        ? 'provider_failure'
        : ['P01', 'P01R', 'P02', 'P02R'].includes(cause.component)
          ? 'blocked_input_validation'
          : 'blocked_fact_validation',
      message: cause.message,
      issues: structuredIssues(cause),
      retryable: false,
      httpStatus: cause.code === 'V5_OUTPUT_TRUNCATED' ? 502 : undefined,
    })
  }
  return new V5WorkflowBlockedError({
    code: typeof cause === 'object' && cause !== null && 'code' in cause
      ? String(cause.code)
      : 'V5_INTERNAL_WORKFLOW_FAILURE',
    state: 'workflow_failure',
    message: 'v5 工作流内部失败。',
    retryable: false,
    httpStatus: 500,
  })
}

function rejectedArtifactWarnings(error: unknown, phase: string): ValidationIssue[] {
  const blocked = normalizeBlockedError(error)
  const issues = blocked.issues.length > 0 ? blocked.issues : [{
    issueId: `issue_${createDigest([phase, blocked.code, blocked.message]).slice(0, 16)}`,
    severity: 'error' as const,
    code: blocked.code,
    outputPath: null,
    claimId: null,
    evidenceIds: [],
    requirementIds: [],
    message: blocked.message,
    expectedConstraint: '模型稿不可用时改用本地确定性安全渲染',
    replacementText: null,
  }]
  return issues.map(item => ({
    ...item,
    severity: 'warning' as const,
    message: `已丢弃模型稿（${phase}）：${item.message}`,
  }))
}

export { V5WorkflowBlockedError } from '@/v5/errors'

export class V5ResumeOptimizationWorkflow {
  private readonly provider?: LlmProvider
  private readonly judgeProvider?: LlmProvider
  private readonly resumeExtractionCache?: TrustedResumeExtractionCache
  private readonly eventBus: HarnessEventBus
  private readonly pluginOverrides: V5WorkflowOptions['pluginOverrides']
  private readonly artifactGenerationMode: V5ArtifactGenerationMode
  private readonly writingEditorialPolicy?: 'document-editorial-v1'
  private readonly entryWritingPolicy?: typeof ENTRY_WRITING_POLICY
  private readonly onEntryStreamEvent?: V5WorkflowOptions['onEntryStreamEvent']
  private readonly jobTargetingPolicy?: typeof JOB_TARGETING_POLICY | 'job-targeted-v1' | 'job-targeted-v1'
  private readonly onTargetingAnalysis?: V5WorkflowOptions['onTargetingAnalysis']

  constructor(options: V5WorkflowOptions = {}) {
    this.provider = options.provider
    this.judgeProvider = options.judgeProvider ?? options.provider
    this.resumeExtractionCache = options.resumeExtractionCache
    this.eventBus = options.eventBus ?? (options.enableDefaultSubscribers === false ? createHarnessEventBus() : createDefaultEventBus())
    this.pluginOverrides = options.pluginOverrides
    this.artifactGenerationMode = options.artifactGenerationMode ?? 'dsl_v1'
    this.writingEditorialPolicy = options.writingEditorialPolicy
    this.entryWritingPolicy = options.entryWritingPolicy
    this.onEntryStreamEvent = options.onEntryStreamEvent
    this.jobTargetingPolicy = options.jobTargetingPolicy
    this.onTargetingAnalysis = options.onTargetingAnalysis
    if (this.jobTargetingPolicy && this.artifactGenerationMode !== 'writer_v1') throw new Error('JOB_TARGETING_REQUIRES_WRITER')
    if (this.writingEditorialPolicy && (!this.jobTargetingPolicy || this.artifactGenerationMode !== 'writer_v1')) throw new Error('DOCUMENT_EDITORIAL_REQUIRES_TARGETED_WRITER')
    if (this.entryWritingPolicy && (!this.jobTargetingPolicy || this.artifactGenerationMode !== 'writer_v1')) throw new Error('ENTRY_WRITER_REQUIRES_TARGETED_WRITER')
    assertV5ProductionWorkflow(env, { artifactGenerationMode: this.artifactGenerationMode,
      jobTargetingPolicy: this.jobTargetingPolicy, entryWritingPolicy: this.entryWritingPolicy })
  }

  async extractResume(input: V5ResumeExtractionInput): Promise<V5ResumeExtractionResult> {
    const {result} = await runHarnessedRequest({
      workflowVersion: V5_WORKFLOW_VERSION,
      inputDigestSource: {resume: input.resumeMarkdown},
      workflowTimeoutMs: input.workflowTimeoutMs ?? 300000,
      eventBus: this.eventBus,
      publishWorkflowEvents: false,
      execute: harness => this.extractResumeInternal(input, harness),
    })
    return result
  }

  private async extractResumeInternal(
    input: V5ResumeExtractionInput,
    harness: HarnessedRequestContext
  ): Promise<V5ResumeExtractionResult> {
    const runtime = this.createRuntime(input.workflowTimeoutMs ?? 300000, harness, input.signal)
    const { runContext } = runtime
    const remaining = runtime.context.remainingMs
    const setState = (next: ResumeAgentState) => runtime.setState(next)

    await this.eventBus.publish(createHarnessEvent({
      type: 'workflow.started',
      runId: runContext.runId,
      requestId: runContext.requestId,
      payload: {
        workflowName: runContext.workflowName,
        workflowVersion: runContext.workflowVersion,
        inputDigest: createDigest({ resume: input.resumeMarkdown }),
        startedAt: runContext.startedAt,
        releaseStatus: 'preproduction_candidate',
        executionMode: 'extract_only',
      },
    }))

    try {
      const sourceDocument = canonicalizeSourceDocument(input.resumeMarkdown)
      if (sourceDocument.canonicalDocument.blocks.length === 0) {
        throw new V5WorkflowBlockedError({
          code: 'CANONICAL_INPUT_EMPTY',
          state: 'blocked_input_validation',
          message: '源简历规范化后没有可处理内容。',
        })
      }
      await setState('normalized')
      await setState('resume_extracting')

      const resumeStep = await this.runResumeExtractionStep({
        document: sourceDocument.canonicalDocument,
        runContext,
        timeoutMs: remaining(),
      })
      harness.steps.push(resumeStep.step)
      await setState('resume_extracted')

      await this.eventBus.publish(createHarnessEvent({
        type: 'workflow.succeeded',
        runId: runContext.runId,
        requestId: runContext.requestId,
        payload: {
          workflowName: runContext.workflowName,
          workflowVersion: runContext.workflowVersion,
          finishedAt: new Date().toISOString(),
          agentState: runtime.state,
          usedSafeFallback: false,
          stepCount: 1,
          executionMode: 'extract_only',
        },
      }))

      return {
        state: 'resume_extracted',
        stepStatuses: harness.steps,
        releaseStatus: 'preproduction_candidate',
        runId: runContext.runId,
        canonicalSourceDocument: sourceDocument.canonicalDocument,
        resumeExtractionCandidate: resumeStep.result.resumeExtractionCandidate,
        resumeEvidenceBundle: resumeStep.result.resumeEvidenceBundle,
      }
    } catch (error) {
      const blocked = normalizeBlockedError(error)
      blocked.runId ??= runContext.runId
      await setState(blocked.state)
      const deliveryDiagnostics = buildV5FailureDiagnostics({
        state: blocked.state,
        code: blocked.code,
        retryable: blocked.retryable,
        issues: blocked.issues,
      })
      blocked.deliveryDiagnostics = deliveryDiagnostics
      await this.eventBus.publish(createHarnessEvent({
        type: 'workflow.failed',
        runId: runContext.runId,
        requestId: runContext.requestId,
        payload: {
          workflowName: runContext.workflowName,
          workflowVersion: runContext.workflowVersion,
          finishedAt: new Date().toISOString(),
          errorCode: blocked.code,
          errorMessage: 'v5 简历提取未完成。',
          agentState: blocked.state,
          issueCodes: deliveryDiagnostics.outcome.decisionReasonCodes,
          deliveryDiagnostics,
          executionMode: 'extract_only',
        },
      }))
      throw blocked
    }
  }

  async run(input: V5WorkflowInput): Promise<V5WorkflowResult> {
    const result = await this.runStages(input)
    if (!('artifact' in result)) throw new Error('V5_GENERATION_RESULT_MISSING')
    return result
  }

  async matchResume(input: V5WorkflowInput, extraction: V5ResumeExtractionResult): Promise<V5MatchingCheckpoint> {
    const result = await this.runStages(input, { stopAfterMatching: true, extraction, onMatchingPhase: input.onMatchingPhase })
    if ('artifact' in result) throw new Error('V5_MATCH_STAGE_OVERRUN')
    return result
  }

  async generateResume(checkpoint: V5MatchingCheckpoint, options: Pick<V5WorkflowInput, 'outputLanguage' | 'workflowTimeoutMs' | 'signal'> = {}): Promise<V5WorkflowResult> {
    const result = await this.runStages({ ...checkpoint.input, ...options }, {
      extraction: checkpoint.extraction,
      matching: checkpoint,
    })
    if (!('artifact' in result)) throw new Error('V5_GENERATION_RESULT_MISSING')
    return result
  }

  /** 独立按需 P10；完整流程仍在交付后停止，不增加面试调用。 */
  async prepareInterview(result: import('@/v5/types').InterviewGenerationBasis, timeoutMs = 60000,signal?:AbortSignal): Promise<{runId: string; preparation: InterviewPreparation; stepStatuses: StepRunSnapshot[]}> {
    if (result.deliveryDecision !== 'deliver' || result.usedSafeFallback) throw new V5WorkflowBlockedError({
      code: 'V5_INTERVIEW_REQUIRES_DELIVERABLE', state: 'blocked_quality_validation', message: '请先完成可交付简历生成。',
    })
    const {result: interviewResult} = await runHarnessedRequest({
      workflowVersion: V5_WORKFLOW_VERSION,
      inputDigestSource: {artifact: result.artifact, job: result.jobRequirementBundle},
      workflowTimeoutMs: timeoutMs,
      eventBus: this.eventBus,
      publishWorkflowEvents: false,
      execute: harness => this.prepareInterviewInternal(result, timeoutMs, harness, signal),
    })
    return interviewResult
  }

  private async prepareInterviewInternal(
    generated: import('@/v5/types').InterviewGenerationBasis,
    timeoutMs: number,
    harness: HarnessedRequestContext,
    signal?: AbortSignal,
  ): Promise<{runId: string; preparation: InterviewPreparation; stepStatuses: StepRunSnapshot[]}> {
    const runtime = this.createRuntime(timeoutMs, harness, signal)
    const {runContext} = runtime
    const stepStatuses = harness.steps
    await this.eventBus.publish(createHarnessEvent({
      type: 'workflow.started', runId: runContext.runId, requestId: runContext.requestId,
      payload: {workflowName: runContext.workflowName, workflowVersion: runContext.workflowVersion,
        executionMode: 'interview_only', parentRunId: generated.runId, startedAt: runContext.startedAt,
        inputDigest: createDigest({artifact: generated.artifact, job: generated.jobRequirementBundle, preparationTopics: generated.preparationTopics})},
    }))
    try {
      const preparation = await runtime.execute({
        plugin: {id: 'interview-preparation', version: V5_WORKFLOW_VERSION, stage: 'interview',
          failureMapping: {apiCode: 'V5_INTERVIEW_FAILED', agentState: 'blocked_fact_validation'},
          run: async () => {
            const step = await runStep({runContext, eventBus: this.eventBus, stepName: 'v5_p10_interview',
              timeoutMs: runtime.context.remainingMs(), execute: stepContext => this.runRepairableStage<InterviewPreparation>({
                component: 'P10', repairComponent: 'P10R', stepContext,
                documentIds: [generated.resumeEvidenceBundle.sourceDocument.documentId],
                envelope: this.envelope(runContext.runId, buildInterviewContext(generated)),
                validate: preparation => validateInterviewPreparation({preparation, artifact: generated.artifact,
                  resume: generated.resumeEvidenceBundle, job: generated.jobRequirementBundle, match: generated.matchAnalysis}),
              })})
            stepStatuses.push(step.step)
            return step.result
          }}, input: {},
      })
      await this.eventBus.publish(createHarnessEvent({
        type: 'workflow.succeeded', runId: runContext.runId, requestId: runContext.requestId,
        payload: {finishedAt: new Date().toISOString(), executionMode: 'interview_only', pluginManifest: runtime.manifest.plugins},
      }))
      return {runId: runContext.runId, preparation, stepStatuses}
    } catch (error) {
      const blocked = normalizeBlockedError(error)
      blocked.runId ??= runContext.runId
      await this.eventBus.publish(createHarnessEvent({
        type: 'workflow.failed', runId: runContext.runId, requestId: runContext.requestId,
        payload: {finishedAt: new Date().toISOString(), errorCode: blocked.code, agentState: blocked.state,
          executionMode: 'interview_only', errorMessage: 'V5 面试建议未完成。'},
      }))
      throw blocked
    }
  }

  private async runStages(input: V5WorkflowInput, resume: {
    stopAfterMatching?: boolean
    extraction?: V5ResumeExtractionResult
    matching?: V5MatchingCheckpoint
    onMatchingPhase?: V5WorkflowInput['onMatchingPhase']
  } = {}): Promise<V5WorkflowResult | V5MatchingCheckpoint> {
    const {result} = await runHarnessedRequest({
      workflowVersion: V5_WORKFLOW_VERSION,
      inputDigestSource: {resume: input.resumeMarkdown, jd: input.jobDescription},
      workflowTimeoutMs: input.workflowTimeoutMs,
      eventBus: this.eventBus,
      publishWorkflowEvents: false,
      execute: harness => this.runStagesInternal(input, resume, harness),
    })
    return result
  }

  private async runStagesInternal(input: V5WorkflowInput, resume: {
    stopAfterMatching?: boolean
    extraction?: V5ResumeExtractionResult
    matching?: V5MatchingCheckpoint
    onMatchingPhase?: V5WorkflowInput['onMatchingPhase']
  }, harness: HarnessedRequestContext): Promise<V5WorkflowResult | V5MatchingCheckpoint> {

    const runtime = this.createRuntime(input.workflowTimeoutMs ?? 600000, harness, input.signal)
    const { runContext, manifest: pluginManifest } = runtime
    const remaining = runtime.context.remainingMs
    const steps = harness.steps
    let entryWritingRecord: V5WorkflowResult['entryWriting']
    let deliveryMarkdown: string | undefined
    let completionDocument: V5WorkflowResult['completionDocument']
    let resolvedActionPlan: V5WorkflowResult['resolvedActionPlan']
    let actionReview: V5WorkflowResult['actionReview']
    let changeManifest: V5WorkflowResult['changeManifest']
    let recoveredEntryIds: string[] = []
    const stageResolutions = [...(resume.matching?.decisionDiagnostics?.stageResolutions ?? [])]
    const entryCorrections: NonNullable<V5WorkflowResult['decisionDiagnostics']>['entryCorrections'] = []
    let sourceSelection: NonNullable<V5WorkflowResult['decisionDiagnostics']>['sourceSelection'] = []
    let gapOutputPaths: Set<string> | undefined
    let strategyActionPlan: StrategyActionPlan | undefined
    let strategyParagraphs: EntryParagraphReference[] = []
    const setState = (next: ResumeAgentState) => runtime.setState(next)

    await this.eventBus.publish(createHarnessEvent({
      type: 'workflow.started',
      runId: runContext.runId,
      requestId: runContext.requestId,
      payload: {
        workflowName: runContext.workflowName,
        workflowVersion: runContext.workflowVersion,
        inputDigest: createDigest({ resume: input.resumeMarkdown, jd: input.jobDescription }),
        startedAt: runContext.startedAt,
        releaseStatus: 'preproduction_candidate',
        artifactGenerationMode: this.artifactGenerationMode,
        executionMode: resume.stopAfterMatching ? 'match_only' : resume.matching ? 'generate_only' : 'complete',
        ...(resume.matching || resume.extraction ? { parentRunId: (resume.matching ?? resume.extraction)!.runId } : {}),
      },
    }))

    try {
      const { sourceDocument, jobDocument } = await runtime.execute({
        plugin: {
          id: 'canonical-source',
          version: '5.0.0',
          stage: 'normalize',
          failureMapping: { apiCode: 'CANONICAL_INPUT_INVALID', agentState: 'blocked_input_validation' },
          run: async (_context, workflowInput: V5WorkflowInput) => {
            const normalizedResume = canonicalizeSourceDocument(workflowInput.resumeMarkdown, resume.extraction?.canonicalSourceDocument.documentId)
            const normalizedJob = canonicalizeSourceDocument(workflowInput.jobDescription, resume.matching?.canonicalJobDocument.documentId)
            if (this.jobTargetingPolicy && !hasReadableJobSource(normalizedJob.canonicalDocument)) {
              throw new V5WorkflowBlockedError({code: 'V5_JOB_SOURCE_UNREADABLE', state: 'blocked_input_validation',
                message: '未读取到可用的岗位描述，请补充 JD 文本。'})
            }
            if (normalizedResume.canonicalDocument.blocks.length === 0 || normalizedJob.canonicalDocument.blocks.length === 0) {
              throw new V5WorkflowBlockedError({
                code: 'CANONICAL_INPUT_EMPTY',
                state: 'blocked_input_validation',
                message: '源简历或 JD 规范化后没有可处理内容。',
              })
            }
            await setState('normalized')
            return { sourceDocument: normalizedResume, jobDocument: normalizedJob }
          },
        },
        input,
      })

      await setState('resume_extracting')
      // Resume scope planning and extraction are the highest-risk, highest-cost
      // input gate. Do not start an unrelated JD call until P01 has completed:
      // a deterministic scope-plan failure must cost zero provider calls beyond
      // the work that could actually validate the resume.
      const resumeResult = await runtime.execute({
        plugin: {
          id: 'resume-extraction',
          version: '5.0.0-p01',
          stage: 'extract',
          dependencies: ['canonical-source'],
          failureMapping: { apiCode: 'V5_RESUME_EXTRACTION_FAILED', agentState: 'blocked_input_validation' },
          run: async () => {
            if (resume.extraction) {
              // Supabase JSONB 不保证对象字段顺序；比较规范化文档内容摘要，避免
              // 仅因持久化后字段重排而误判检查点来源不一致。
              if (resume.extraction.canonicalSourceDocument.sha256 !== sourceDocument.canonicalDocument.sha256) {
                throw new Error('V5_RESUME_CHECKPOINT_SOURCE_MISMATCH')
              }
              return resume.extraction
            }
            const resumeStep = await this.runResumeExtractionStep({
              document: sourceDocument.canonicalDocument,
              runContext,
              timeoutMs: calculateResumeExtractionTimeoutMs(remaining()),
            })
            steps.push(resumeStep.step)
            return resumeStep.result
          },
        },
        input,
      })
      await setState('resume_extracted')
      if (!resume.extraction) await input.onAnalysisSucceeded?.()

      if (resume.stopAfterMatching) await resume.onMatchingPhase?.('job_analysis')
      await setState('job_extracting')
      let jobExtractionMode = resume.matching?.jobExtractionMode
      const jobCandidate = await runtime.execute({
        plugin: {
          id: 'job-extraction',
          version: this.jobTargetingPolicy ? '5.1.0-p02-job-success-profile-v1' : '5.0.0-p02',
          stage: 'extract',
          dependencies: ['canonical-source'],
          failureMapping: { apiCode: 'V5_JOB_EXTRACTION_FAILED', agentState: 'blocked_input_validation' },
          run: async () => {
            if (resume.matching) return resume.matching.jobCandidate
            const jobStep = await runStep({
              runContext,
              eventBus: this.eventBus,
              stepName: 'v5_p02_job_extract',
              timeoutMs: Math.min(180000, remaining()),
              execute: async stepContext => {
                const envelope = this.envelope(runContext.runId, {
                  canonicalJobDocument: jobDocument.canonicalDocument,
                  sourcedContext: [],
                  ...(this.jobTargetingPolicy ? { jobTargetingPolicy: this.jobTargetingPolicy } : {}),
                })
                if (this.jobTargetingPolicy) {
                  const document = jobDocument.canonicalDocument
                  let draft: unknown
                  let triggerIssueCodes: string[]
                  try {
                    const result = await runV5StructuredStage<TargetedJobExtraction>({component: 'P02', envelope,
                      options: {provider: this.provider, eventBus: this.eventBus, stepContext,
                        inputDocumentIds: [document.documentId], recoverMalformedOutput: false}})
                    const checked = validateTargetedJobExtraction(document, result.value)
                    if (checked.passed) {
                      stageResolutions.push({component: 'P02', origin: 'primary', repairCount: 0, triggerIssueCodes: []})
                      return checked.value ?? result.value
                    }
                    draft = checked.value ?? result.value
                    triggerIssueCodes = checked.issues.filter(issue => issue.severity === 'error').map(issue => issue.code)
                  } catch (error) {
                    stepContext.signal?.throwIfAborted()
                    if (!(error instanceof V5StructuredOutputError) && !(error instanceof V5PromptBudgetError)) throw error
                    if (error instanceof V5StructuredOutputError && error.code === 'V5_SCHEMA_VALIDATION_FAILED') draft = error.unsafeOutput
                    triggerIssueCodes = [error.code]
                  }
                  const recovered = recoverJobExtractionFromSource(document, draft)
                  jobExtractionMode = 'source_recovery'
                  const issueCodes = [...new Set(triggerIssueCodes)]
                  stageResolutions.push({component: 'P02', origin: 'deterministic_fallback', repairCount: 0, triggerIssueCodes: issueCodes})
                  await this.eventBus.publish(createHarnessEvent({type: 'evaluation.completed', runId: stepContext.runId,
                    requestId: stepContext.requestId, stepRunId: stepContext.stepRunId, attemptId: stepContext.attemptId,
                    payload: {evaluatorName: 'job_source_recovery', component: 'P02', passed: true, issueCodes,
                      requirementCount: recovered.requirementCandidates.length}}))
                  return recovered
                }
                return this.runRepairableStage<JobExtractionCandidate>({
                  component: 'P02',
                  repairComponent: 'P02R',
                  envelope,
                  stepContext,
                  documentIds: [jobDocument.canonicalDocument.documentId],
                  validate: value => validateJobExtractionCandidate(jobDocument.canonicalDocument, value),
                  onResolution: resolution => stageResolutions.push({component: 'P02', ...resolution}),
                })
              },
            })
            steps.push(jobStep.step)
            return jobStep.result
          },
        },
        input,
      })
      const resumeEvidenceBundle = resumeResult.resumeEvidenceBundle
      const jobRequirementBundle = buildJobRequirementBundle(jobDocument.canonicalDocument, jobCandidate,
        {sourceRecovery: jobExtractionMode === 'source_recovery'})
      const targetedCandidate = this.jobTargetingPolicy && 'jobSuccessProfile' in jobCandidate ? jobCandidate as TargetedJobExtraction : undefined
      if (this.jobTargetingPolicy && !targetedCandidate) throw new Error('JOB_TARGETING_PROFILE_MISSING')
      const jobTargets = targetedCandidate ? buildJobTargets(targetedCandidate, jobRequirementBundle) : []
      let jobFitMap: JobFitMap | undefined = resume.matching?.jobFitMap
      await setState('job_extracted')

      if (resume.stopAfterMatching) await resume.onMatchingPhase?.('matching')
      await setState('matching')
      const matchAnalysis = await runtime.execute({
        plugin: {
          id: 'matching',
          version: this.jobTargetingPolicy ? '5.1.0-p03-job-fit-map-v1' : '5.0.0-p03',
          stage: 'match',
          dependencies: ['resume-extraction', 'job-extraction'],
          failureMapping: { apiCode: 'V5_MATCHING_FAILED', agentState: 'blocked_fact_validation' },
          run: async () => {
            if (resume.matching) return resume.matching.matchAnalysis
            const matchingTimeoutMs = Math.min(MATCHING_STEP_TIMEOUT_MS, remaining())
            const matchStep = await runStep({
              runContext,
              eventBus: this.eventBus,
              stepName: 'v5_p03_match',
              timeoutMs: matchingTimeoutMs,
              execute: async stepContext => {
                if (targetedCandidate) {
                  const resourceBudget = new MatchingResourceBudget({timeoutMs: matchingTimeoutMs, signal: stepContext.signal})
                  const matchingProvider = resourceBudget.bind(this.provider ?? fallbackLlmProvider)
                  const { candidatePortrait: _presentationOnly, ...matchingProfile } = targetedCandidate.jobSuccessProfile
                  const matchingPayload = {jobTargetingPolicy: JOB_TARGETING_POLICY, jobSuccessProfile: matchingProfile,
                    targets: jobTargets, resumeContext: compactTargetingResume(buildModelSafeResumeEvidenceBundle(resumeEvidenceBundle)),
                    ...(jobExtractionMode ? {jobExtractionMode, canonicalJobDocument: {blocks: jobDocument.canonicalDocument.blocks
                      .filter(block => !block.inputRiskFlags.length)
                      .map(({sourceBlockId, text}) => ({sourceBlockId, text}))}} : {})}
                  jobFitMap = await this.runRepairableStage<JobFitMap>({
                    component: 'P03', repairComponent: 'P03R', stepContext, provider: matchingProvider,
                    documentIds: [sourceDocument.canonicalDocument.documentId, jobDocument.canonicalDocument.documentId],
                    envelope: this.envelope(runContext.runId, matchingPayload),
                    repair: (current, issues, schemaValidated) => repairJobFitMap({current, issues, schemaValidated,
                      payload: matchingPayload, resume: resumeEvidenceBundle, signal: stepContext.signal, resourceBudget,
                      envelope: payload => this.envelope(runContext.runId, payload),
                      observe: async diagnostic => {await this.eventBus.publish(createHarnessEvent({
                        type: 'evaluation.completed', runId: stepContext.runId, requestId: stepContext.requestId,
                        stepRunId: stepContext.stepRunId, attemptId: stepContext.attemptId,
                        payload: {evaluatorName: 'targeted_fit_repair_scope', passed: true, ...diagnostic},
                      }))},
                      execute: async (envelope, {signal}) => (await runV5StructuredStage<JobFitMap>({component: 'P03R', envelope,
                        options: {provider: matchingProvider, eventBus: this.eventBus, stepContext: {...stepContext, signal},
                          maxProviderAttempts: 1, maxProviderModels: 1,
                          inputDocumentIds: [sourceDocument.canonicalDocument.documentId, jobDocument.canonicalDocument.documentId], repairAttempt: 1},
                      })).value,
                    }),
                    validate: value => validateJobFitMap(value, jobTargets, resumeEvidenceBundle),
                    onResolution: resolution => stageResolutions.push({component: 'P03', ...resolution}),
                  })
                  return projectLegacyMatch(jobFitMap, jobTargets, resumeEvidenceBundle, jobRequirementBundle)
                }
                return this.runRepairableStage<V5MatchAnalysis>({
                component: 'P03',
                repairComponent: 'P03R',
                envelope: this.envelope(runContext.runId, {
                  resumeEvidenceBundle: buildCompactMatchingResumeContext(resumeEvidenceBundle),
                  jobRequirementBundle: buildCompactMatchingJobContext(jobRequirementBundle),
                }),
                stepContext,
                documentIds: [sourceDocument.canonicalDocument.documentId, jobDocument.canonicalDocument.documentId],
                validate: value => validateV5MatchAnalysis({ resume: resumeEvidenceBundle, job: jobRequirementBundle, match: value, gateMode: 'relaxed_release' }),
                onResolution: resolution => stageResolutions.push({component: 'P03', ...resolution}),
                })
              },
            })
            steps.push(matchStep.step)
            return matchStep.result
          },
        },
        input,
      })
      matchAnalysis.actionPlan ??= buildEditorialActionLedger({resume: resumeEvidenceBundle, match: matchAnalysis})
      const actionPlan = matchAnalysis.actionPlan
      const matchScore = resume.matching?.matchScore ?? calculateV5MatchScore(
        {resume: resumeEvidenceBundle, job: jobRequirementBundle, match: matchAnalysis}, jobDocument.canonicalDocument, input.scorePolicy)
      if (targetedCandidate && !jobFitMap) throw new Error('JOB_TARGETING_FIT_MAP_MISSING')
      const targeting = targetedCandidate && jobFitMap ? { profile: targetedCandidate.jobSuccessProfile, targets: jobTargets, fit: jobFitMap } : undefined
      if (targeting) await this.onTargetingAnalysis?.(targeting)
      await setState('matched')

      if (resume.stopAfterMatching) {
        if (!resume.extraction) throw new Error('V5_MATCH_EXTRACTION_REQUIRED')
        await this.eventBus.publish(createHarnessEvent({
          type: 'workflow.succeeded', runId: runContext.runId, requestId: runContext.requestId,
          payload: {
            workflowName: runContext.workflowName, workflowVersion: runContext.workflowVersion,
            agentState: runtime.state, finishedAt: new Date().toISOString(), executionMode: 'match_only',
            stepCount: steps.length, pluginManifest: pluginManifest.plugins,
          },
        }))
        return {
          state: 'matched', runId: runContext.runId, stepStatuses: steps,
          input: { resumeMarkdown: input.resumeMarkdown, jobDescription: input.jobDescription },
          extraction: resume.extraction, canonicalJobDocument: jobDocument.canonicalDocument, jobCandidate, jobRequirementBundle, matchAnalysis, matchScore, jobFitMap,
          ...(jobExtractionMode ? {jobExtractionMode} : {}),
          decisionDiagnostics: {version: 'workflow-decisions-v1', stageResolutions, sourceSelection: [], entryCorrections: [], recoveredEntryIds: [], fullRewriteApplied: false},
          ...(targetedCandidate ? { requirementAnalysis: buildRequirementAnalysis(targetedCandidate, jobDocument.canonicalDocument) } : {}),
        }
      }

      const targetingScores = actionEvidenceScores(targeting ? targetingEvidenceScores(targeting.fit, targeting.targets, resumeEvidenceBundle) : undefined, actionPlan)
      const writingFocus = actionWritingFocus(targeting ? buildWritingFocus({resume: resumeEvidenceBundle, targets: targeting.targets, fit: targeting.fit}) : undefined, actionPlan, resumeEvidenceBundle)
      const { strategyProfile, generationPolicy } = await runtime.execute({
        plugin: {
          id: 'adaptive-policy',
          version: '5.0.0-p04',
          stage: 'strategy',
          dependencies: ['matching'],
          failureMapping: { apiCode: 'V5_ADAPTIVE_POLICY_FAILED', agentState: 'blocked_fact_validation' },
          run: async () => {
            let { profile: strategyProfile, policy: generationPolicy, requiresResolution } = buildAdaptiveStrategy({
              resume: resumeEvidenceBundle,
              job: jobRequirementBundle,
              match: matchAnalysis,
              requestedOutputLanguage: input.outputLanguage,
              writingFocus,
              ...(this.entryWritingPolicy ? {projectSelectionPolicy: 'source_facets_v1' as const} : {}),
            })
            if (requiresResolution) {
        const conservativeProfile = {
          ...strategyProfile,
          evidenceRichness: 'sparse' as const,
          confidence: 'low' as const,
          reasons: [
            ...strategyProfile.reasons,
            { signal: 'low_confidence_conservative_candidate', evidenceIds: [], requirementIds: [] },
          ],
        }
        const sourcePreservingPolicy = {
          ...generationPolicy,
          mode: 'preserve_sparse' as const,
          summaryPolicy: 'omit_if_unsupported' as const,
          targetBusinessBulletMin: Math.min(2, generationPolicy.targetBusinessBulletMin),
          targetBusinessBulletTarget: Math.max(
            Math.min(2, generationPolicy.targetBusinessBulletMin),
            Math.min(4, generationPolicy.targetBusinessBulletTarget)
          ),
          targetBusinessBulletMax: Math.max(
            Math.min(2, generationPolicy.targetBusinessBulletMin),
            Math.min(4, generationPolicy.targetBusinessBulletMax)
          ),
          hardTotalListItemMax: Math.max(
            Math.min(8, generationPolicy.hardTotalListItemMax),
            Math.min(generationPolicy.hardTotalListItemMax, generationPolicy.hardProjectMax
              + Math.max(0, generationPolicy.targetBusinessBulletMin - generationPolicy.hardProjectMax))
          ),
          // Conservative mode may reduce total bullets, while retaining a
          // unique core-focus project slot already calculated by the backend.
          hardProjectMax: generationPolicy.hardProjectMax,
          ...(generationPolicy.projectSelectionPolicy ? {projectSelectionTarget: generationPolicy.hardProjectMax} : {}),
          fallbackPolicy: 'source_preserving' as const,
        }
        if (this.entryWritingPolicy === ENTRY_WRITING_POLICY) {
          // The public entry-writing path has one conservative, server-owned answer;
          // do not spend a separate model call choosing between that and the adaptive candidate.
          strategyProfile = conservativeProfile
          generationPolicy = sourcePreservingPolicy
        } else {
          const profileCandidates = new Map([
            ['adaptive_primary', strategyProfile],
            ['conservative', conservativeProfile],
          ])
          const policyCandidates = new Map([
            ['adaptive_primary', generationPolicy],
            ['conservative', sourcePreservingPolicy],
          ])
          const resolutionStep = await runStep({
            runContext,
            eventBus: this.eventBus,
            stepName: 'v5_p04_strategy_resolution',
            timeoutMs: Math.min(60000, remaining()),
            execute: stepContext => runV5StructuredStage<StrategyResolution>({
              component: 'P04',
              envelope: this.envelope(runContext.runId, {
                candidateProfiles: [...profileCandidates].map(([id, value]) => ({ id, value })),
                candidatePolicies: [...policyCandidates].map(([id, value]) => ({ id, value })),
                ambiguityReasons: strategyProfile.reasons,
                relevantEvidenceAtoms: buildCompactMatchingResumeContext(resumeEvidenceBundle).evidenceAtoms,
                requirementMatches: matchAnalysis.requirementMatches,
              }),
              options: {
                provider: this.provider,
                eventBus: this.eventBus,
                stepContext,
                repairAttempt: 0,
                inputDocumentIds: [sourceDocument.canonicalDocument.documentId, jobDocument.canonicalDocument.documentId],
              },
            }).then(result => result.value),
          })
          steps.push(resolutionStep.step)
          const selectedPairIsValid = resolutionStep.result.selectedProfileId === resolutionStep.result.selectedPolicyId
          strategyProfile = selectedPairIsValid
            ? profileCandidates.get(resolutionStep.result.selectedProfileId) ?? conservativeProfile
            : conservativeProfile
          generationPolicy = selectedPairIsValid
            ? policyCandidates.get(resolutionStep.result.selectedPolicyId) ?? sourcePreservingPolicy
            : sourcePreservingPolicy
        }
            }
            await setState('policy_ready')
            return { strategyProfile, generationPolicy }
          },
        },
        input,
      })

      await setState('planning')
      let planValidationIssues: ValidationIssue[] = []
      let planResolution: RepairableStageResolution = {
        origin: 'deterministic_primary',
        repairCount: 0,
        triggerIssueCodes: [],
      }
      const resumePlan = await runtime.execute({
        plugin: {
          id: 'resume-planning',
          version: '5.0.0-p05',
          stage: 'plan',
          dependencies: ['adaptive-policy'],
          failureMapping: { apiCode: 'V5_RESUME_PLANNING_FAILED', agentState: 'blocked_fact_validation' },
          run: async () => {
            const planStep = await runStep({
              runContext,
              eventBus: this.eventBus,
              stepName: 'v5_code_resume_plan',
              timeoutMs: Math.min(30000, remaining()),
              execute: async () => {
                const deterministicPlan = buildDeterministicV5ResumePlan({
                  resume: resumeEvidenceBundle,
                  job: jobRequirementBundle,
                  match: matchAnalysis,
                  policy: generationPolicy,
                  profile: strategyProfile,
                  targetingScores,
                  writingFocus,
                  targetingTaskEvidence: targeting ? coreTaskEvidence(targeting.fit, targeting.targets, resumeEvidenceBundle) : undefined,
                  preserveWorkCoverage: Boolean(this.entryWritingPolicy),
                })
                const validation = validateV5ResumePlan({
                  resume: resumeEvidenceBundle,
                  job: jobRequirementBundle,
                  match: matchAnalysis,
                  plan: deterministicPlan,
                  policy: generationPolicy,
                  profile: strategyProfile,
                  gateMode: 'relaxed_release',
                })
                if (!validation.passed) {
                  throw new V5WorkflowBlockedError({
                    code: 'P05_DETERMINISTIC_PLAN_VALIDATION_FAILED',
                    state: 'blocked_fact_validation',
                    message: '本地确定性简历计划未通过代码硬门禁。',
                    issues: validation.issues,
                  })
                }
                planValidationIssues = validation.issues
                planResolution = {
                  origin: 'deterministic_primary',
                  repairCount: 0,
                  triggerIssueCodes: validation.issues.map(item => item.code),
                }
                return validation.value ?? deterministicPlan
              },
            })
            steps.push(planStep.step)
            return planStep.result
          },
        },
        input,
      })
      sourceSelection = resumePlan.scopeSelectionDecisions ?? []
      await setState('planned')

      const {
        artifact,
        repairAttempts,
        validation,
        usedSafeFallback,
        fallbackIssues,
        artifactGenerationDiagnostics,
      } = await runtime.execute({
        plugin: {
          id: 'artifact-generation',
          version: '5.3.0-writer-v1-dsl-v1-composition-v1-legacy',
          stage: 'generate',
          dependencies: ['resume-planning'],
          failureMapping: { apiCode: 'V5_ARTIFACT_GENERATION_FAILED', agentState: 'blocked_fact_validation' },
          run: async () => {
            if (this.artifactGenerationMode === 'writer_v1') {
              const writingPlan = buildWritingPlan({
                resume: resumeEvidenceBundle, job: jobRequirementBundle, match: matchAnalysis,
                plan: resumePlan, policy: generationPolicy,
                targeting,
                editorialPolicy: this.entryWritingPolicy ? 'document-editorial-v1' : this.writingEditorialPolicy,
              })
              let entryPlan = this.entryWritingPolicy ? buildEntryWritingPlan({
                base: writingPlan, resume: resumeEvidenceBundle, plan: resumePlan, policy: generationPolicy,
              }) : undefined
              if (entryPlan) {
                entryPlan = completeEntryStrategyEvidence({ match: matchAnalysis, resume: resumeEvidenceBundle, entryPlan })
                strategyActionPlan = buildStrategyActionPlan({ match: matchAnalysis, resume: resumeEvidenceBundle, entryPlan })
                entryPlan = assignEntryStrategyActions(entryPlan, strategyActionPlan)
                resolvedActionPlan = bindEditorialActionsToEntries(actionPlan, entryPlan)
                for (const entry of entryPlan.entries) {
                  entry.detailSeeds = buildDetailSeeds(entry, resumeEvidenceBundle.evidenceAtoms)
                  entry.editorialActions = resolvedActionPlan.actions.filter(item => resolvedActionPlan!.bindings.some(binding => binding.actionId === item.actionId && binding.destination?.entryId === entry.entryId))
                }
              }
              const journal = entryPlan ? new EntryPreviewJournal(runContext.runId, this.onEntryStreamEvent) : undefined
              const stream = entryPlan && journal ? new EntryJsonStream(entry => {
                const brief = entryPlan.entries.find(item => item.entryId === entry.entryId)
                if (!brief) return
                // 填写结构与关联结果须通过完整文档检查后才进入可见预览。
                if (entry.paragraphs.some(paragraph => paragraph.segments?.some(segment => segment.kind !== 'fact'))) return
                try {
                  const preview = compileEntryWriting({ output: { contractVersion: ENTRY_WRITING_POLICY, entries: [entry] }, entryPlan,
                    resume: resumeEvidenceBundle, policy: generationPolicy, previewEntryId: entry.entryId })
                  journal.preview(entry.entryId, brief.order, preview.deliveryParagraphs.get(entry.entryId) ?? [])
                } catch { /* Invalid previews stay private; final compilation diagnoses them. */ }
              }, undefined, new Set(entryPlan.entries.filter(entry => entry.slot.kind !== 'business_bullet').map(entry => entry.entryId))) : undefined
              await setState('drafting')
              const writerStep = await runStep({
                runContext, eventBus: this.eventBus, stepName: 'v5_p06c_supported_writer',
                timeoutMs: Math.min(180000, remaining()),
                execute: async stepContext => {
                  try {
                    const write = async (payload: unknown, attempt: number) => {
                      const output = await runV5StructuredStage<unknown>({
                        component: 'P06C', envelope: this.envelope(runContext.runId, payload),
                        options: {
                          provider: this.provider, eventBus: this.eventBus, stepContext, repairAttempt: attempt,
                          inputDocumentIds: [sourceDocument.canonicalDocument.documentId, jobDocument.canonicalDocument.documentId],
                          ...(stream ? { ...(attempt === 0 ? { onContentDelta: (text: string) => stream.push(text) } : {}),
                            maxProviderAttempts: 1, maxProviderModels: 1 } : {}),
                        },
                      })
                      return output.value
                    }
                    if (entryPlan) {
                      const corrected = await writeValidatedEntries({ plan: entryPlan, write, recoverEntry: safeRecoveredEntry,
                        canCorrect: () => remaining() > 0
                          && performance.now() < (stepContext.deadlineMonotonicMs ?? Infinity),
                        onDecision: decision => entryCorrections.push(decision),
                        validate: output => {
                          const compiled = compileEntryWriting({ output, entryPlan, resume: resumeEvidenceBundle, policy: generationPolicy, documentId: `completion:${runContext.runId}` })
                          const validation = validateGeneratedResumeArtifact({ artifact: compiled.artifact, resume: resumeEvidenceBundle,
                            plan: compiled.renderingPlan, policy: generationPolicy, gateMode: 'relaxed_release',
                            textPolicy: 'supported_writing_v1', skillPolicy: writingPlan.skillPolicy,
                            entryParagraphPaths: compiled.entryParagraphPaths })
                          if (!validation.passed) throw new SupportedWritingError(
                            compiled.locateFinalWritingIssues(validation.issues))
                          assertEntryDeliveryProjection(compiled.artifact, validation.value)
                          return { ...compiled, validation }
                        },
                      })
                      for (const recovery of corrected.result.fixedEditorialRecoveries) {
                        entryCorrections.push({attempt: 0, entryId: null, locationKind: 'fixed',
                          reason: 'fixed_block_cleanup', detectedAt: 'compiler', disposition: 'local_recovery',
                          outcome: 'validated', issueCodes: ['WRITER_EDITORIAL_LEAK'], issueSubcodes: recovery.ruleIds})
                      }
                      const editorialDecisions = entryCorrections.filter(decision => decision.issueCodes.includes('WRITER_EDITORIAL_LEAK'))
                      if (editorialDecisions.length) await this.eventBus.publish(createHarnessEvent({
                        type: 'writing.validation.observed', runId: runContext.runId, requestId: runContext.requestId,
                        stepRunId: stepContext.stepRunId, attemptId: stepContext.attemptId,
                        payload: {version: 'writing-recovery-v1', code: 'WRITER_EDITORIAL_LEAK', passed: true,
                          decisions: editorialDecisions},
                      }))
                      recoveredEntryIds = corrected.recoveredEntryIds ?? []
                      return { ...corrected.result, repairAttempts: corrected.repairAttempts }
                    }
                    return { ...compileWritingArtifact({
                      composition: await write(writingPayload(writingPlan), 0), writingPlan, resume: resumeEvidenceBundle,
                      plan: resumePlan, policy: generationPolicy,
                    }), renderingPlan: resumePlan, entryParagraphPaths: undefined, entryParagraphReferences: [], repairAttempts: 0, validation: undefined }
                  } catch (error) {
                    journal?.finish(false)
                    if (error instanceof EntrySetValidationError) {
                      await this.eventBus.publish(createHarnessEvent({
                        type: 'writing.validation.observed', runId: runContext.runId, requestId: runContext.requestId,
                        stepRunId: stepContext.stepRunId, attemptId: stepContext.attemptId,
                        payload: {version: 'entry-set-v1', ...error.diagnostics, passed: false, code: error.issues[0].code},
                      }))
                    }
                    if (!(error instanceof SupportedWritingError)) throw error
                    throw new V5WorkflowBlockedError({
                      code: 'V5_SUPPORTED_WRITING_BLOCKED', state: error.issues.filter(issue => issue.severity === 'error')
                        .every(issue => WRITING_QUALITY_CODES.has(issue.code)) ? 'blocked_quality_validation' : 'blocked_fact_validation',
                      message: '正文在限定纠正次数内仍未通过本地写作校验。', issues: error.issues,
                      writingRecovery: error.recoveryDiagnostics,
                    })
                  }
                },
              })
              steps.push(writerStep.step)
              await setState('drafted')
              await setState('validating')
              const artifact = writerStep.result.artifact
              const validation = writerStep.result.validation ?? validateGeneratedResumeArtifact({
                artifact, resume: resumeEvidenceBundle, plan: writerStep.result.renderingPlan, policy: generationPolicy,
                gateMode: 'relaxed_release', textPolicy: 'supported_writing_v1',
                skillPolicy: writingPlan.skillPolicy,
                entryParagraphPaths: writerStep.result.entryParagraphPaths,
              })
              validation.issues.push(...writerStep.result.writingIssues)
              if (!validation.passed) {
                journal?.finish(false)
                throw new V5WorkflowBlockedError({
                  code: 'V5_SUPPORTED_WRITING_BLOCKED', state: hasV5BlockingStructureIssue(validation.issues)
                    ? 'blocked_structure_validation' : 'blocked_fact_validation',
                  message: '写作成品未通过本地结构与事实边界检查。', issues: validation.issues,
                })
              }
              if (entryPlan && journal && 'deliveryParagraphs' in writerStep.result) {
                for (const entry of entryPlan.entries) {
                  const paragraphs = writerStep.result.deliveryParagraphs.get(entry.entryId)
                  if (paragraphs) journal.preview(entry.entryId, entry.order, paragraphs)
                }
              }
              journal?.finish(true)
              if ('deliveryMarkdown' in writerStep.result) {
                deliveryMarkdown = writerStep.result.deliveryMarkdown
                completionDocument = writerStep.result.completionDocument
                gapOutputPaths = writerStep.result.gapOutputPaths
              }
              if (entryPlan) entryWritingRecord = { version: ENTRY_WRITING_POLICY,
                renderingPlan: writerStep.result.renderingPlan, paragraphPaths: [...(writerStep.result.entryParagraphPaths ?? [])],
                ...('gapSelections' in writerStep.result ? {gapSelections: writerStep.result.gapSelections,
                  gapDecisions: writerStep.result.gapDecisionsByEntry,
                  entryAudits: writerStep.result.entryAudits} : {}) }
              strategyParagraphs = writerStep.result.entryParagraphReferences
              if (completionDocument && resolvedActionPlan && 'actionReceipts' in writerStep.result) {
                resolvedActionPlan = resolveGeneratedDetailActions({base: actionPlan, resolved: resolvedActionPlan, document: completionDocument,
                  entryAudits: writerStep.result.entryAudits, entryPlan: entryPlan!})
                if (hasLinkedCompletion(completionDocument) && !resumeEvidenceBundle.identity.name.value?.trim()) {
                  completionDocument = attachIdentityCompletion(completionDocument, {actionIds: actionPlan.actions.filter(item => item.operation === 'retain_identity').map(item => item.actionId)})
                  deliveryMarkdown = serializeDraft(completionDocument)
                }
                const reviewed = buildCompiledActionReview({base: actionPlan, resolved: resolvedActionPlan, document: completionDocument,
                  receipts: writerStep.result.actionReceipts, references: strategyParagraphs})
                actionReview = reviewed.actionReview
                changeManifest = buildChangeManifest(actionReview, resolvedActionPlan, {document: completionDocument,
                  structureBasis: buildResumeStructureBasis({source: sourceDocument.canonicalDocument, resume: resumeEvidenceBundle,
                    artifact: writerStep.result.artifact, document: completionDocument, entryPlan})})
              }
              const artifactGenerationDiagnostics = {
                mode: 'writer_v1' as const, contractVersion: SUPPORTED_WRITING_POLICY,
                compilerVersion: entryPlan ? ENTRY_WRITING_POLICY : WRITING_COMPILER_VERSION,
              }
              runtime.context.shared.artifactGeneration = artifactGenerationDiagnostics
              return {
                artifact: validation.value ?? artifact, repairAttempts: writerStep.result.repairAttempts, validation,
                usedSafeFallback: false, fallbackIssues: [] as ValidationIssue[], artifactGenerationDiagnostics,
              }
            }
            if (this.artifactGenerationMode === 'dsl_v1') {
              let blueprint: ReturnType<typeof buildCompositionBlueprint> | null = null
              let artifact: GeneratedResumeArtifact | null = null
              let compositionDiagnostics: CompositionCompileDiagnostics | null = null
              let usedSafeFallback = false
              let fallbackIssues: ValidationIssue[] = []

              try {
                blueprint = buildCompositionBlueprint({
                  resume: resumeEvidenceBundle,
                  job: jobRequirementBundle,
                  plan: resumePlan,
                  policy: generationPolicy,
                })
              } catch (error) {
                if (!(error instanceof CompositionBlueprintFeasibilityError)) throw error
                fallbackIssues = error.issues.map(item => ({
                  ...item,
                  severity: 'warning' as const,
                  message: `已丢弃模型链路（P06D Blueprint 预检失败）：${item.message}`,
                }))
                artifact = renderSourcePreservingArtifact({
                  resume: resumeEvidenceBundle,
                  plan: resumePlan,
                })
                usedSafeFallback = true
              }

              await setState('drafting')
              if (blueprint) {
                const blueprintEvidenceIds = new Set(
                  blueprint.slots.flatMap(slot => slot.allowedEvidenceIds)
                )
                const dslPayload = {
                  blueprint,
                  evidenceAtoms: resumeEvidenceBundle.evidenceAtoms
                    .filter(atom => (
                      blueprintEvidenceIds.has(atom.evidenceId)
                      && atom.status !== 'excluded'
                      && !atom.riskFlags.includes('sensitive_pii')
                    ))
                    .map(atom => ({
                      evidenceId: atom.evidenceId,
                      sourceDocumentHash: atom.sourceDocumentHash,
                      sourceBlockId: atom.sourceBlockId,
                      sourceScopeId: atom.sourceScopeId,
                      sourceSpan: atom.sourceSpan,
                      verbatimText: atom.verbatimText,
                      claimType: atom.claimType,
                      status: atom.status,
                      riskFlags: atom.riskFlags,
                    })),
                }

                try {
                  const dslStep = await runStep({
                    runContext,
                    eventBus: this.eventBus,
                    stepName: 'v5_p06d_controlled_dsl',
                    timeoutMs: Math.min(180000, remaining()),
                    execute: async stepContext => {
                      const dsl = await runV5StructuredStage<P06DslOutput>({
                        component: 'P06D',
                        envelope: this.envelope(runContext.runId, dslPayload),
                        options: {
                          provider: this.provider,
                          eventBus: this.eventBus,
                          stepContext,
                          inputDocumentIds: [
                            sourceDocument.canonicalDocument.documentId,
                            jobDocument.canonicalDocument.documentId,
                          ],
                        },
                      })
                      const composition = materializeDslComposition({
                        dsl: dsl.value,
                        blueprint,
                        resume: resumeEvidenceBundle,
                        plan: resumePlan,
                      })
                      if (!composition.passed || !composition.value) {
                        throw new P06DslValidationError(composition.issues)
                      }
                      return compileCompositionArtifact({
                        composition: composition.value,
                        blueprint,
                        resume: resumeEvidenceBundle,
                        plan: resumePlan,
                        policy: generationPolicy,
                      })
                    },
                  })
                  steps.push(dslStep.step)
                  artifact = dslStep.result.artifact
                  compositionDiagnostics = dslStep.result.diagnostics
                } catch (error) {
                  if (error instanceof StepRunError) steps.push(error.step)
                  const cause = unwrapStepRunError(error)
                  const isRejectedDsl = (
                    cause instanceof P06DslValidationError
                    || (
                      cause instanceof V5StructuredOutputError
                      && cause.code !== 'V5_OUTPUT_TRUNCATED'
                    )
                  )
                  if (!isRejectedDsl) throw error
                  fallbackIssues = cause instanceof P06DslValidationError
                    ? cause.issues.map(item => ({
                        ...item,
                        severity: 'warning' as const,
                        message: `已丢弃模型稿（P06D DSL 校验失败）：${item.message}`,
                      }))
                    : rejectedArtifactWarnings(error, 'P06D 结构化输出失败')
                  artifact = renderSourcePreservingArtifact({
                    resume: resumeEvidenceBundle,
                    plan: resumePlan,
                  })
                  usedSafeFallback = true
                }
              }
              await setState('drafted')

              if (!artifact) throw new Error('P06D 成品链路未产生 Artifact。')
              await setState('validating')
              const validation = validateGeneratedResumeArtifact({
                artifact,
                resume: resumeEvidenceBundle,
                plan: resumePlan,
                policy: generationPolicy,
                gateMode: 'relaxed_release',
              })
              if (!validation.passed && !usedSafeFallback) {
                throw new Error('P06D 确定性编译器输出未通过 Artifact 不变量校验。')
              }
              if (!validation.passed) {
                const blockedByStructure = hasV5BlockingStructureIssue(validation.issues)
                throw new V5WorkflowBlockedError({
                  code: blockedByStructure
                    ? 'V5_STRUCTURE_VALIDATION_BLOCKED'
                    : 'V5_FACT_VALIDATION_BLOCKED',
                  state: blockedByStructure
                    ? 'blocked_structure_validation'
                    : 'blocked_fact_validation',
                  message: 'P06D 的服务端安全回退未通过 v5 确定性门禁。',
                  issues: [...fallbackIssues, ...validation.issues],
                })
              }

              const artifactGenerationDiagnostics = {
                mode: 'dsl_v1' as const,
                contractVersion: P06_DSL_CONTRACT_VERSION,
                compilerVersion: compositionDiagnostics?.compilerVersion ?? null,
              }
              runtime.context.shared.artifactGeneration = artifactGenerationDiagnostics
              return {
                artifact: validation.value ?? artifact,
                repairAttempts: 0,
                validation,
                usedSafeFallback,
                fallbackIssues,
                artifactGenerationDiagnostics,
              }
            }

            if (this.artifactGenerationMode === 'composition_v1') {
              const blueprint = buildCompositionBlueprint({
                resume: resumeEvidenceBundle,
                job: jobRequirementBundle,
                plan: resumePlan,
                policy: generationPolicy,
              })
              const blueprintEvidenceIds = new Set(
                blueprint.slots.flatMap(slot => slot.allowedEvidenceIds)
              )
              const compositionPayload = {
                blueprint,
                evidenceAtoms: resumeEvidenceBundle.evidenceAtoms
                  .filter(atom => (
                    blueprintEvidenceIds.has(atom.evidenceId)
                    && atom.status !== 'excluded'
                    && !atom.riskFlags.includes('sensitive_pii')
                  ))
                  .map(atom => ({
                    evidenceId: atom.evidenceId,
                    sourceScopeId: atom.sourceScopeId,
                    verbatimText: atom.verbatimText,
                    claimType: atom.claimType,
                    status: atom.status,
                    riskFlags: atom.riskFlags,
                  })),
              }

              await setState('drafting')
              let artifact: GeneratedResumeArtifact
              let compositionDiagnostics: CompositionCompileDiagnostics | null = null
              let usedSafeFallback = false
              let fallbackIssues: ValidationIssue[] = []
              try {
                const compositionStep = await runStep({
                  runContext,
                  eventBus: this.eventBus,
                  stepName: 'v5_p06c_composition',
                  timeoutMs: Math.min(180000, remaining()),
                  execute: async stepContext => {
                    const composition = await runV5StructuredStage<P06CompositionOutput>({
                      component: 'P06C',
                      envelope: this.envelope(runContext.runId, compositionPayload),
                      options: {
                        provider: this.provider,
                        eventBus: this.eventBus,
                        stepContext,
                        inputDocumentIds: [
                          sourceDocument.canonicalDocument.documentId,
                          jobDocument.canonicalDocument.documentId,
                        ],
                      },
                    })
                    return compileCompositionArtifact({
                      composition: composition.value,
                      blueprint,
                      resume: resumeEvidenceBundle,
                      plan: resumePlan,
                      policy: generationPolicy,
                    })
                  },
                })
                steps.push(compositionStep.step)
                artifact = compositionStep.result.artifact
                compositionDiagnostics = compositionStep.result.diagnostics
              } catch (error) {
                if (error instanceof StepRunError) steps.push(error.step)
                const cause = unwrapStepRunError(error)
                const isRejectedComposition = (
                  cause instanceof CompositionCompileError
                  || (
                    cause instanceof V5StructuredOutputError
                    && cause.code !== 'V5_OUTPUT_TRUNCATED'
                  )
                )
                if (!isRejectedComposition) throw error
                fallbackIssues = cause instanceof CompositionCompileError
                  ? cause.issues.map(item => ({
                      ...item,
                      severity: 'warning' as const,
                      message: `已丢弃模型稿（P06C Composition 校验失败）：${item.message}`,
                    }))
                  : rejectedArtifactWarnings(error, 'P06C 结构化输出失败')
                artifact = renderSourcePreservingArtifact({
                  resume: resumeEvidenceBundle,
                  plan: resumePlan,
                })
                usedSafeFallback = true
              }
              await setState('drafted')

              await setState('validating')
              const validation = validateGeneratedResumeArtifact({
                artifact,
                resume: resumeEvidenceBundle,
                plan: resumePlan,
                policy: generationPolicy,
                gateMode: 'relaxed_release',
              })
              if (!validation.passed && !usedSafeFallback) {
                throw new Error('P06 Composition 编译器输出未通过 Artifact 不变量校验。')
              }
              if (!validation.passed) {
                const blockedByStructure = hasV5BlockingStructureIssue(validation.issues)
                throw new V5WorkflowBlockedError({
                  code: blockedByStructure
                    ? 'V5_STRUCTURE_VALIDATION_BLOCKED'
                    : 'V5_FACT_VALIDATION_BLOCKED',
                  state: blockedByStructure
                    ? 'blocked_structure_validation'
                    : 'blocked_fact_validation',
                  message: 'P06C 的安全回退未通过 v5 确定性门禁。',
                  issues: validation.issues,
                })
              }

              const artifactGenerationDiagnostics = {
                mode: 'composition_v1' as const,
                contractVersion: compositionDiagnostics?.contractVersion ?? blueprint.contractVersion,
                compilerVersion: compositionDiagnostics?.compilerVersion ?? null,
              }
              runtime.context.shared.artifactGeneration = artifactGenerationDiagnostics
              return {
                artifact: validation.value ?? artifact,
                repairAttempts: 0,
                validation,
                usedSafeFallback,
                fallbackIssues,
                artifactGenerationDiagnostics,
              }
            }

            const allowedEvidenceIds = plannedContentEvidenceIds(resumeEvidenceBundle, resumePlan)
            const generationPayload = {
              identityAndTimeline: {
                identity: resumeEvidenceBundle.identity,
                timeline: resumeEvidenceBundle.timeline,
              },
              evidenceAtoms: resumeEvidenceBundle.evidenceAtoms.filter(atom => allowedEvidenceIds.has(atom.evidenceId)),
              requirementAtoms: jobRequirementBundle.requirementAtoms.filter(atom => resumePlan.primaryRequirementIds.includes(atom.requirementId)),
              matchPositioning: matchAnalysis.positioning,
              resumePlan,
            }

            await setState('drafting')
            let artifact: GeneratedResumeArtifact
            let repairAttempts = 0
            let usedSafeFallback = false
            let fallbackIssues: ValidationIssue[] = []
            try {
              const draftStep = await runStep({
                runContext,
                eventBus: this.eventBus,
                stepName: 'v5_p06_draft',
                timeoutMs: Math.min(180000, remaining()),
                execute: stepContext => this.runArtifactStage({
                  component: 'P06',
                  envelope: this.envelope(runContext.runId, generationPayload),
                  stepContext,
                  repairAttempt: 0,
                  documentIds: [sourceDocument.canonicalDocument.documentId, jobDocument.canonicalDocument.documentId],
                }),
              })
              steps.push(draftStep.step)
              artifact = draftStep.result.artifact
              repairAttempts = draftStep.result.repairAttempts
              await setState('drafted')
            } catch (error) {
              if (error instanceof StepRunError) steps.push(error.step)
              const blocked = normalizeBlockedError(error)
              if (!['blocked_fact_validation', 'blocked_structure_validation'].includes(blocked.state)) {
                throw blocked
              }
              fallbackIssues = rejectedArtifactWarnings(error, 'P06/P08 结构化生成失败')
              artifact = renderSourcePreservingArtifact({ resume: resumeEvidenceBundle, plan: resumePlan })
              usedSafeFallback = true
            }

            await setState('validating')
            let validation = validateGeneratedResumeArtifact({
              artifact,
              resume: resumeEvidenceBundle,
              plan: resumePlan,
              policy: generationPolicy,
              gateMode: 'relaxed_release',
            })
            const blockingIssues = validation.issues.filter(item => item.severity === 'error')
            if (
              !validation.passed
              && !usedSafeFallback
              && repairAttempts < 1
              && shouldAttemptV5ArtifactRepair(blockingIssues)
            ) {
              repairAttempts = 1
              await setState('repairing_1')
              try {
                artifact = await this.repairArtifact({
                  runContext,
                  runId: runContext.runId,
                  artifact,
                  issues: blockingIssues,
                  resumeEvidenceBundle,
                  jobRequirementBundle,
                  resumePlan,
                  repairAttempt: repairAttempts,
                  documentIds: [sourceDocument.canonicalDocument.documentId, jobDocument.canonicalDocument.documentId],
                  remaining,
                  steps,
                })
                validation = validateGeneratedResumeArtifact({
                  artifact,
                  resume: resumeEvidenceBundle,
                  plan: resumePlan,
                  policy: generationPolicy,
                  gateMode: 'relaxed_release',
                })
              } catch (error) {
                if (error instanceof StepRunError) steps.push(error.step)
                const blocked = normalizeBlockedError(error)
                if (!['blocked_fact_validation', 'blocked_structure_validation'].includes(blocked.state)) {
                  throw blocked
                }
                fallbackIssues.push(...rejectedArtifactWarnings(error, 'P08 硬错误修复失败'))
              }
            }

            if (!validation.passed && !usedSafeFallback) {
              fallbackIssues.push(...validation.issues
                .filter(item => item.severity !== 'info')
                .map(item => ({
                  ...item,
                  severity: 'warning' as const,
                  message: `已丢弃模型稿：${item.message}`,
                })))
              artifact = renderSourcePreservingArtifact({ resume: resumeEvidenceBundle, plan: resumePlan })
              await setState('validating')
              validation = validateGeneratedResumeArtifact({
                artifact,
                resume: resumeEvidenceBundle,
                plan: resumePlan,
                policy: generationPolicy,
                gateMode: 'relaxed_release',
              })
              usedSafeFallback = validation.passed
            }
            if (!validation.passed) {
              const blockedByStructure = hasV5BlockingStructureIssue(validation.issues)
              throw new V5WorkflowBlockedError({
                code: blockedByStructure
                  ? 'V5_STRUCTURE_VALIDATION_BLOCKED'
                  : 'V5_FACT_VALIDATION_BLOCKED',
                state: blockedByStructure
                  ? 'blocked_structure_validation'
                  : 'blocked_fact_validation',
                message: '生成结果与安全回退均未通过 v5 确定性门禁。',
                issues: validation.issues,
              })
            }
            artifact = validation.value ?? artifact
            const artifactGenerationDiagnostics = {
              mode: 'legacy' as const,
              contractVersion: null,
              compilerVersion: null,
            }
            runtime.context.shared.artifactGeneration = artifactGenerationDiagnostics
            return {
              artifact,
              repairAttempts,
              validation,
              usedSafeFallback,
              fallbackIssues,
              artifactGenerationDiagnostics,
            }
          },
        },
        input,
      })

      const advisoryIssueCodes = [...new Set([
        ...planValidationIssues.filter(item => (
          item.severity === 'warning'
          && RELAXED_PLAN_ADVISORY_CODES.has(item.code)
        )).map(item => item.code),
        ...validation.issues.filter(item => (
          item.severity === 'warning'
          && (RELAXED_RELEASE_ADVISORY_CODES.has(item.code) || WRITING_QUALITY_CODES.has(item.code))
        )).map(item => item.code),
      ])].sort()
      const resultValidationIssues = [
        ...planValidationIssues,
        ...fallbackIssues,
        ...validation.issues,
      ].filter(item => item.severity !== 'info')
      const artifactOrigin = usedSafeFallback
        ? 'server_renderer' as const
        : this.artifactGenerationMode === 'legacy'
          ? repairAttempts > 0 ? 'model_repair' as const : 'model' as const
          : 'server_compiler' as const
      const planOrigin = planResolution.origin === 'primary'
        ? 'model_primary' as const
        : planResolution.origin === 'repair'
          ? 'model_repair' as const
          : 'deterministic_quality' as const
      const usedAnyFallback = usedSafeFallback
        || planResolution.origin === 'deterministic_fallback'
      const deliveryGate = assessV5DeliveryGate({
        validationPassed: validation.passed,
        usedSafeFallback,
        hasAdvisoryQualityIssues: advisoryIssueCodes.length > 0,
        advisoryIssueCodes,
        advisoryPolicy: this.artifactGenerationMode === 'writer_v1' ? 'warnings_only' : 'legacy_block',
      })
      const finalState: ResumeAgentState = deliveryGate.deliveryDecision === 'deliver'
        ? 'succeeded'
        : 'blocked_quality_validation'
      const deliveryDiagnostics = buildV5DeliveryDiagnostics({
        assessment: deliveryGate,
        resume: resumeEvidenceBundle,
        match: matchAnalysis,
        plan: resumePlan,
        policy: generationPolicy,
        artifact,
        state: finalState,
        planOrigin,
        artifactOrigin,
        usedSafeFallback,
        usedAnyFallback,
        interview: deliveryGate.deliveryDecision === 'deliver'
          ? 'deferred'
          : 'skipped_by_gate',
        finalValidationIssues: [...planValidationIssues, ...validation.issues],
        rejectedCandidateIssues: fallbackIssues,
      })

      return await runtime.execute({
        plugin: {
          id: 'response-compatibility',
          version: '5.0.0',
          stage: 'response',
          dependencies: ['artifact-generation'],
          failureMapping: { apiCode: 'V5_RESPONSE_BUILD_FAILED', agentState: 'provider_failure' },
          run: async (): Promise<V5WorkflowResult> => {
            const isDeliverable = deliveryGate.deliveryDecision === 'deliver'
            await setState(finalState)
            const finishedAt = new Date().toISOString()
            await this.eventBus.publish(createHarnessEvent({
              type: isDeliverable ? 'workflow.succeeded' : 'workflow.partial',
              runId: runContext.runId,
              requestId: runContext.requestId,
              payload: {
                workflowName: runContext.workflowName,
                workflowVersion: runContext.workflowVersion,
                finishedAt,
                agentState: runtime.state,
                usedSafeFallback,
                stepCount: steps.length,
                pluginManifest: pluginManifest.plugins,
                artifactGeneration: artifactGenerationDiagnostics,
                deliveryDiagnostics,
                deliveryDecision: deliveryGate.deliveryDecision,
                qualityGates: deliveryGate.qualityGates,
                issueCodes: deliveryDiagnostics.outcome.decisionReasonCodes,
                ...(!isDeliverable ? {
                  errorCode: 'V5_PRODUCT_QUALITY_BLOCKED',
                  errorMessage: '生成流程已完成，但结果未达到可交付质量标准。',
                } : {}),
              },
            }))

            return {
              state: runtime.state,
              stepStatuses: steps,              releaseStatus: 'preproduction_candidate',
              runId: runContext.runId,
              resumeEvidenceBundle,
              jobRequirementBundle,
              matchAnalysis,
              matchScore,
              ...(targetedCandidate ? { requirementAnalysis: buildRequirementAnalysis(targetedCandidate, jobDocument.canonicalDocument) } : {}),
              strategyProfile,
              generationPolicy,
              resumePlan,
              artifact,
              decisionDiagnostics: {version: 'workflow-decisions-v1',
                stageResolutions: [...stageResolutions, {component: 'P05', ...planResolution},
                  {component: this.artifactGenerationMode === 'dsl_v1' ? 'P06D' : this.artifactGenerationMode === 'legacy' ? 'P06' : 'P06C', origin: repairAttempts ? 'repair' : 'primary', repairCount: repairAttempts,
                    triggerIssueCodes: [...new Set(entryCorrections.flatMap(decision => decision.issueCodes))]}],
                sourceSelection: resumePlan.scopeSelectionDecisions ?? [], entryCorrections, recoveredEntryIds,
                fullRewriteApplied: this.artifactGenerationMode !== 'writer_v1' && repairAttempts > 0},
              ...(deliveryMarkdown !== undefined ? { deliveryMarkdown } : {}),
              ...(completionDocument ? { completionDocument } : {}),
              actionPlan, resolvedActionPlan, actionReview, changeManifest,
              preparationTopics: bindPreparationTopicsToCases(routeSourceInformation({atoms: resumeEvidenceBundle.evidenceAtoms, actions: resolvedActionPlan?.actions}).preparationTopics, resumeEvidenceBundle),
              identityState: {name: resumeEvidenceBundle.identity.name.value?.trim() ? 'known' : 'missing', school: resumeEvidenceBundle.timeline.find(scope => scope.kind === 'education' && scope.organization)?.organization ?? undefined},
              deliveryState: assessResumeDelivery({document: completionDocument,
                identity: {name: resumeEvidenceBundle.identity.name.value?.trim() ? 'known' : 'missing'}, review: actionReview, resolvedPlan: resolvedActionPlan, changeManifest,
                fact: deliveryGate.qualityGates.factSafety === 'pass' ? 'pass' : 'block',
                content: deliveryGate.qualityGates.contentCompleteness === 'pass' ? 'pass' : 'warning',
                supplementEvaluated: Boolean(entryWritingRecord?.entryAudits), recoveredEntryIds}),
              ...(entryWritingRecord ? { entryWriting: entryWritingRecord } : {}),
              ...(strategyActionPlan ? { strategyReview: buildStrategyReview({ plan: strategyActionPlan, artifact,
                paragraphs: strategyParagraphs, deliveryMarkdown, gapOutputPaths }) } : {}),
              usedSafeFallback,
              usedAnyFallback,
              executionStatus: 'completed',
              qualityGates: deliveryGate.qualityGates,
              deliveryDecision: deliveryGate.deliveryDecision,
              deliveryDiagnostics,
              generationProvenance: {
                planOrigin,
                artifactOrigin,
                planRepairCount: planResolution.repairCount,
                artifactRepairCount: repairAttempts,
                rejectedPlanIssueCodes: planResolution.triggerIssueCodes,
              },
              validationIssues: resultValidationIssues,
            }
          },
        },
        input,
      })
    } catch (error) {
      if (error instanceof StepRunError) steps.push(error.step)
      const blocked = normalizeBlockedError(error)
      blocked.runId ??= runContext.runId
      recoveredEntryIds = blocked.writingRecovery?.recoveredEntryIds ?? recoveredEntryIds
      await setState(blocked.state)
      const deliveryDiagnostics = buildV5FailureDiagnostics({
        state: blocked.state,
        code: blocked.code,
        retryable: blocked.retryable,
        issues: blocked.issues,
      })
      blocked.deliveryDiagnostics = deliveryDiagnostics
      await this.eventBus.publish(createHarnessEvent({
        type: 'workflow.failed',
        runId: runContext.runId,
        requestId: runContext.requestId,
        payload: {
          workflowName: runContext.workflowName,
          workflowVersion: runContext.workflowVersion,
          finishedAt: new Date().toISOString(),
          errorCode: blocked.code,
          errorMessage: 'v5 工作流未完成。',
          agentState: blocked.state,
          issueCodes: deliveryDiagnostics.outcome.decisionReasonCodes,
          deliveryDiagnostics,
          ...(blocked.writingRecovery ? {writingRecovery: blocked.writingRecovery} : {}),
          decisionDiagnostics: {version: 'workflow-decisions-v1', stageResolutions, sourceSelection,
            entryCorrections, recoveredEntryIds, fullRewriteApplied: false,
            blockedIssueCodes: [...new Set(blocked.issues.map(issue => issue.code))]},
        },
      }))
      throw blocked
    }
  }

  private createRuntime(timeoutMs: number, harness?: HarnessedRequestContext, signal?: AbortSignal) {
    return new V5StageRuntime({
      runContext: harness?.runContext,
      eventBus: harness?.eventBus ?? this.eventBus,
      timeoutMs,
      signal,
      provider: this.provider,
      judgeProvider: this.judgeProvider,
      pluginOverrides: this.pluginOverrides,
      config: { artifactGenerationMode: this.artifactGenerationMode },
    })
  }

  private envelope<T>(runId: string, payload: T): V5StageEnvelope<T> {
    return { schemaVersion: V5_SCHEMA_VERSION, runId, workflowVersion: V5_WORKFLOW_VERSION, payload }
  }

  private runResumeExtractionStep(input: {
    document: ReturnType<typeof canonicalizeSourceDocument>['canonicalDocument']
    runContext: RunContext
    timeoutMs: number
  }) {
    return runStep({
      runContext: input.runContext,
      eventBus: this.eventBus,
      stepName: 'v5_p01_resume_extract',
      timeoutMs: input.timeoutMs,
      execute: async stepContext => {
        const compute = (context: ResumeExtractionComputeContext) => this.extractResumeCandidate({
          document: input.document,
          chunks: context.chunks,
          extractionConcurrency: context.concurrency,
          getValidatedShard: context.getValidatedShard,
          storeValidatedShard: context.storeValidatedShard,
          runId: input.runContext.runId,
          stepContext,
        })
        let resumeExtractionCandidate: ResumeExtractionCandidate
        let trustedShardCount: number
        if (this.resumeExtractionCache) {
          resumeExtractionCandidate = await this.resumeExtractionCache.resolve(input.document, compute)
          trustedShardCount = this.resumeExtractionCache.shardCountFor(input.document)
        } else {
          const chunks = splitResumeDocument(input.document)
          resumeExtractionCandidate = await compute({
            chunks,
            concurrency: DEFAULT_RESUME_EXTRACTION_CONCURRENCY,
          })
          trustedShardCount = chunks.length
        }
        return {
          resumeExtractionCandidate,
          resumeEvidenceBundle: buildResumeEvidenceBundle(
            input.document,
            resumeExtractionCandidate,
            { trustedShardCount }
          ),
        }
      },
    })
  }

  private async extractResumeCandidate(input: {
    document: ReturnType<typeof canonicalizeSourceDocument>['canonicalDocument']
    chunks: ReturnType<typeof splitResumeDocument>
    extractionConcurrency: number
    getValidatedShard?: ResumeExtractionComputeContext['getValidatedShard']
    storeValidatedShard?: ResumeExtractionComputeContext['storeValidatedShard']
    runId: string
    stepContext: StepExecutionContext
  }) {
    // Revalidate cache-provided or otherwise precomputed chunks at the final
    // provider boundary. Deterministic ownership errors must never be handed to
    // P01, and therefore can never consume a P01R repair call.
    validateResumeExtractionChunkPlan(input.document, input.chunks)

    const publishValidationObservation = async (observation: {
      shardIndex: number
      component: 'P01' | 'P01R'
      attempt: 0 | 1
      layer: P01ValidationLayer
      outcome: P01ValidationOutcome
      issues: unknown[]
      retention?: P01RetentionCounts
    }) => {
      const payload: P01ValidationObservationV1 = {
        version: P01_VALIDATION_OBSERVATION_VERSION,
        shardIndex: observation.shardIndex,
        shardCount: input.chunks.length,
        component: observation.component,
        attempt: observation.attempt,
        layer: observation.layer,
        outcome: observation.outcome,
        issueBuckets: bucketP01ValidationIssues(observation.issues, observation.layer),
        ...(observation.retention ? { retention: observation.retention } : {}),
      }
      await this.eventBus.publish(createHarnessEvent({
        type: 'extraction.validation.observed',
        runId: input.stepContext.runId,
        requestId: input.stepContext.requestId,
        stepRunId: input.stepContext.stepRunId,
        attemptId: input.stepContext.attemptId,
        payload: { ...payload },
      }))
    }

    type PrimaryShardResult = {
      chunkIndex: number
      envelope: V5StageEnvelope<unknown>
      status: 'passed'
      candidate: ResumeExtractionCandidate
      validationIssues: ValidationIssue[]
      validationLayer: null
    } | {
      chunkIndex: number
      envelope: V5StageEnvelope<unknown>
      status: 'repair_required'
      currentOutput: unknown
      validationIssues: ValidationIssue[]
      validationLayer: 'schema' | 'domain'
    }

    const runPrimary = async (
      chunk: ReturnType<typeof splitResumeDocument>[number],
      chunkIndex: number
    ): Promise<PrimaryShardResult> => {
      const envelope = this.envelope(input.runId, {
        canonicalSourceDocument: chunk,
        extractionSequence: {
          index: chunkIndex,
          ordinal: chunkIndex + 1,
          total: input.chunks.length,
          firstSourceBlockId: chunk.blocks[0]?.sourceBlockId ?? null,
          lastSourceBlockId: chunk.blocks.at(-1)?.sourceBlockId ?? null,
        },
      })
      const cached = input.getValidatedShard?.(chunkIndex)
      if (cached) {
        return {
          chunkIndex, envelope, status: 'passed', candidate: cached,
          validationIssues: [], validationLayer: null,
        }
      }
      try {
        const result = await runV5StructuredStage<ResumeExtractionCandidate>({
          component: 'P01',
          envelope,
          options: {
            provider: this.provider,
            eventBus: this.eventBus,
            stepContext: {...input.stepContext, sourceShardIndex: chunkIndex},
            inputDocumentIds: [chunk.documentId],
          },
        })
        const validation = validateResumeExtractionCandidate(
          chunk,
          normalizeResumeExtractionChunkCandidate(chunk, result.value),
          { trustedShardCount: 1 }
        )
        const normalizedOutput = validation.value ?? result.value
        const retention = measureP01Retention(chunk, result.value, normalizedOutput)
        if (validation.passed) {
          await input.storeValidatedShard?.(chunkIndex, normalizedOutput)
          await publishValidationObservation({
            shardIndex: chunkIndex,
            component: 'P01',
            attempt: 0,
            layer: 'domain',
            outcome: 'passed',
            issues: validation.issues,
            retention,
          })
          return {
            chunkIndex,
            envelope,
            status: 'passed',
            candidate: normalizedOutput,
            validationIssues: validation.issues,
            validationLayer: null,
          }
        }
        await publishValidationObservation({
          shardIndex: chunkIndex,
          component: 'P01',
          attempt: 0,
          layer: 'domain',
          outcome: 'failed',
          issues: validation.issues,
          retention,
        })
        return {
          chunkIndex,
          envelope,
          status: 'repair_required',
          currentOutput: normalizedOutput,
          validationIssues: validation.issues.filter(issue => issue.severity === 'error'),
          validationLayer: 'domain',
        }
      } catch (error) {
        if (!(error instanceof V5StructuredOutputError)) throw error
        await publishValidationObservation({
          shardIndex: chunkIndex,
          component: 'P01',
          attempt: 0,
          layer: 'schema',
          outcome: 'failed',
          issues: error.validationIssues.length > 0
            ? error.validationIssues
            : [{ code: error.code, path: null }],
        })
        // A truncated value is not a coherent repair input. Retrying it with a
        // larger envelope only compounds cost, so preserve the hard failure.
        if (error.code === 'V5_OUTPUT_TRUNCATED') throw error
        return {
          chunkIndex,
          envelope,
          status: 'repair_required',
          currentOutput: error.unsafeOutput,
          validationIssues: structuredIssues(error).filter(issue => issue.severity === 'error'),
          validationLayer: 'schema',
        }
      }
    }

    // Phase 1 is a bounded streaming map. Every primary shard reaches the
    // barrier before any repair starts; provider response speed therefore
    // cannot decide which shard receives the shared repair budget.
    const primaryResults = await boundedMap(input.chunks, input.extractionConcurrency, async (chunk, chunkIndex) => ({
      chunkIndex, candidate: await runPrimary(chunk, chunkIndex),
    }))

    const orderedPrimaryResults = orderResumeExtractionCandidates(
      primaryResults,
      input.chunks.length
    )
    const initialRepairBudget = resumeExtractionInitialRepairBudget(input.chunks.length)
    const hardRepairBudget = resumeExtractionMaxRepairBudget(input.chunks.length)
    const repairQueue = orderedPrimaryResults.filter(primary => primary.status === 'repair_required')
    if (repairQueue.length > hardRepairBudget) {
      // The barrier makes this failure provable before paying for any repair.
      // Valid primary shards are already checkpointed for a later bounded run.
      await publishValidationObservation({
        shardIndex: repairQueue[0].chunkIndex,
        component: 'P01R', attempt: 1, layer: 'repair_gate', outcome: 'blocked_before_call',
        issues: [{ code: 'P01_REPAIR_BUDGET_EXHAUSTED', severity: 'error', path: null }],
      })
      throw new V5WorkflowBlockedError({
        code: 'P01_REPAIR_BUDGET_EXHAUSTED',
        state: 'blocked_input_validation',
        message: `P01 有 ${repairQueue.length} 个分片需要修复，超过 ${hardRepairBudget} 次上限，已在全部修复请求前阻断。`,
        issues: repairQueue.flatMap(primary => primary.validationIssues),
      })
    }
    let unlockedRepairBudget = initialRepairBudget
    let repairCalls = 0
    const resolvedCandidates = new Map<number, ResumeExtractionCandidate>(
      orderedPrimaryResults.flatMap(primary => (
        primary.status === 'passed' ? [[primary.chunkIndex, primary.candidate] as const] : []
      ))
    )

    // Phase 2 is a deterministic reduce. Repairs are selected in source order;
    // each successful repair proves this batch is recoverable and unlocks one
    // more slot, up to the code-owned hard ceiling.
    for (const primary of orderedPrimaryResults) {
      if (primary.status === 'passed') continue
      if (repairCalls >= unlockedRepairBudget) {
        const unresolvedIssues = orderedPrimaryResults.flatMap(item => (
          item.status === 'repair_required' && !resolvedCandidates.has(item.chunkIndex)
            ? item.validationIssues
            : []
        ))
        await publishValidationObservation({
          shardIndex: primary.chunkIndex,
          component: 'P01R',
          attempt: 1,
          layer: 'repair_gate',
          outcome: 'blocked_before_call',
          issues: [{ code: 'P01_REPAIR_BUDGET_EXHAUSTED', severity: 'error', path: null }],
        })
        throw new V5WorkflowBlockedError({
          code: 'P01_REPAIR_BUDGET_EXHAUSTED',
          state: 'blocked_input_validation',
          message: `P01 已使用 ${repairCalls} 次代码调度的修复额度；硬上限为 ${hardRepairBudget} 次，已在额外请求前阻断。`,
          issues: unresolvedIssues,
        })
      }

      repairCalls += 1
      const chunk = input.chunks[primary.chunkIndex]
      let repairResult
      try {
        repairResult = await runV5StructuredStage<ResumeExtractionCandidate>({
          component: 'P01R',
          envelope: this.envelope(input.stepContext.runId, {
            originalEnvelope: primary.envelope,
            currentOutput: primary.currentOutput,
            validationIssues: primary.validationIssues,
          }),
          options: {
            provider: this.provider,
            eventBus: this.eventBus,
            stepContext: {...input.stepContext, sourceShardIndex: primary.chunkIndex},
            inputDocumentIds: [chunk.documentId],
            repairAttempt: 1,
          },
        })
      } catch (error) {
        if (error instanceof V5StructuredOutputError) {
          await publishValidationObservation({
            shardIndex: primary.chunkIndex,
            component: 'P01R',
            attempt: 1,
            layer: 'schema',
            outcome: 'failed',
            issues: error.validationIssues.length > 0
              ? error.validationIssues
              : [{ code: error.code, path: null }],
          })
        }
        throw error
      }
      const repairedValidation = validateResumeExtractionCandidate(
        chunk,
        normalizeResumeExtractionChunkCandidate(chunk, repairResult.value),
        { trustedShardCount: 1 }
      )
      const retention = measureP01Retention(chunk, repairResult.value, repairedValidation.value ?? repairResult.value)
      if (!repairedValidation.passed) {
        await publishValidationObservation({
          shardIndex: primary.chunkIndex,
          component: 'P01R',
          attempt: 1,
          layer: 'domain',
          outcome: 'failed',
          issues: repairedValidation.issues,
          retention,
        })
        throw new V5WorkflowBlockedError({
          code: 'P01_VALIDATION_FAILED',
          state: 'blocked_input_validation',
          message: `P01 分片 ${primary.chunkIndex + 1} 在一次完整业务修复后仍未通过。`,
          issues: repairedValidation.issues,
        })
      }
      await input.storeValidatedShard?.(
        primary.chunkIndex,
        repairedValidation.value ?? repairResult.value
      )
      await publishValidationObservation({
        shardIndex: primary.chunkIndex,
        component: 'P01R',
        attempt: 1,
        layer: 'domain',
        outcome: 'passed',
        issues: repairedValidation.issues,
        retention,
      })
      resolvedCandidates.set(
        primary.chunkIndex,
        repairedValidation.value ?? repairResult.value
      )
      unlockedRepairBudget = Math.min(hardRepairBudget, unlockedRepairBudget + 1)
    }

    const extracted = orderedPrimaryResults.map(primary => {
      const candidate = resolvedCandidates.get(primary.chunkIndex)
      if (!candidate) {
        throw new Error(`P01 unresolved shard reached merge: ${primary.chunkIndex}`)
      }
      return { chunkIndex: primary.chunkIndex, candidate }
    })
    const ordered = orderResumeExtractionCandidates(extracted, input.chunks.length)
    const merged = ordered.length === 1 ? ordered[0] : mergeResumeExtractionCandidates(ordered)
    const consolidated = consolidateResumeExtractionScopes(input.document, merged)
    const mergedValidation = validateResumeExtractionCandidate(
      input.document,
      consolidated,
      { trustedShardCount: ordered.length }
    )
    if (!mergedValidation.passed) {
      throw new V5WorkflowBlockedError({
        code: 'P01_CHUNK_MERGE_VALIDATION_FAILED',
        state: 'blocked_input_validation',
        message: 'P01 分块提取结果合并后未通过完整源文档校验。',
        issues: mergedValidation.issues,
      })
    }
    return mergedValidation.value ?? consolidated
  }

  private async runRepairableStage<T>(input: {
    component: V5PromptComponent
    repairComponent: V5PromptComponent
    envelope: unknown
    stepContext: StepExecutionContext
    provider?: LlmProvider
    documentIds: string[]
    validate: (value: T) => ValidationResult<T>
    fallback?: () => T
    fallbackBeforeRepair?: boolean
    beforeRepair?: () => void
    onResolution?: (resolution: RepairableStageResolution) => void
    prepareRepair?: (current: T, issues: ValidationIssue[]) => {envelope: unknown; currentOutput: unknown; merge: (repaired: T) => T} | null
    repair?: (current: unknown, issues: ValidationIssue[], schemaValidated: boolean) => Promise<T>
  }): Promise<T> {
    let currentOutput: unknown
    let schemaValidated = false
    let validationIssues: ValidationIssue[] = []
    try {
      const result = await runV5StructuredStage<T>({
        component: input.component,
        envelope: input.envelope,
        options: {
          provider: input.provider ?? this.provider,
          eventBus: this.eventBus,
          stepContext: input.stepContext,
          inputDocumentIds: input.documentIds,
        },
      })
      schemaValidated = true
      const validation = input.validate(result.value)
      const normalizedOutput = validation.value ?? result.value
      currentOutput = normalizedOutput
      if (validation.passed) {
        input.onResolution?.({ origin: 'primary', repairCount: 0, triggerIssueCodes: [] })
        return normalizedOutput
      }
      // Server-resolved warnings describe normalization already reflected in
      // currentOutput. Sending them back to the model wastes tokens and can
      // make it undo deterministic repairs; only unresolved errors reach PxxR.
      validationIssues = validation.issues.filter(issue => issue.severity === 'error')
    } catch (error) {
      if (!(error instanceof V5StructuredOutputError)) throw error
      schemaValidated = false
      if (error.code === 'V5_OUTPUT_TRUNCATED' && !input.fallbackBeforeRepair) throw error
      currentOutput = error.unsafeOutput
      validationIssues = structuredIssues(error).filter(issue => issue.severity === 'error')
    }

    await this.eventBus.publish(createHarnessEvent({type: 'evaluation.completed', runId: input.stepContext.runId,
      requestId: input.stepContext.requestId, stepRunId: input.stepContext.stepRunId, attemptId: input.stepContext.attemptId,
      payload: {evaluatorName: 'structured_stage_repair_decision', passed: false, score: null,
        decisionVersion: 'workflow-decisions-v1', component: input.component, repairComponent: input.repairComponent,
        disposition: input.fallbackBeforeRepair && input.fallback ? 'deterministic_fallback' : 'repair',
        issueCodes: [...new Set(validationIssues.map(issue => issue.code))],
        issuePaths: [...new Set(validationIssues.map(issue => issue.outputPath).filter(Boolean))]}}))
    if (input.fallbackBeforeRepair && input.fallback) {
      const fallback = input.fallback()
      const fallbackValidation = input.validate(fallback)
      if (!fallbackValidation.passed) {
        throw new V5WorkflowBlockedError({
          code: `${input.component}_DETERMINISTIC_FALLBACK_VALIDATION_FAILED`,
          state: input.component === 'P01' || input.component === 'P02' ? 'blocked_input_validation' : 'blocked_fact_validation',
          message: `${input.component} 的模型稿未通过，确定性兜底也未满足代码硬门禁。`,
          issues: fallbackValidation.issues,
        })
      }
      input.onResolution?.({
        origin: 'deterministic_fallback',
        repairCount: 0,
        triggerIssueCodes: [...new Set(validationIssues.map(item => item.code))],
      })
      return fallbackValidation.value ?? fallback
    }

    input.beforeRepair?.()
    const scopedRepair = input.repair ? null : input.prepareRepair?.(currentOutput as T, validationIssues)
    const repairResult = input.repair ? null : await runV5StructuredStage<T>({
      component: input.repairComponent,
      envelope: this.envelope(input.stepContext.runId, {
        originalEnvelope: scopedRepair?.envelope ?? input.envelope,
        currentOutput: scopedRepair?.currentOutput ?? currentOutput,
        validationIssues,
      }),
      options: {
        provider: this.provider,
        eventBus: this.eventBus,
        stepContext: input.stepContext,
        inputDocumentIds: input.documentIds,
        repairAttempt: 1,
      },
    })
    const mergedRepair = input.repair ? await input.repair(currentOutput, validationIssues, schemaValidated)
      : scopedRepair ? scopedRepair.merge(repairResult!.value) : repairResult!.value
    const repairedValidation = input.validate(mergedRepair)
    if (!repairedValidation.passed) {
      if (input.fallback) {
        const fallback = input.fallback()
        const fallbackValidation = input.validate(fallback)
        if (fallbackValidation.passed) {
          input.onResolution?.({
            origin: 'deterministic_fallback',
            repairCount: 1,
            triggerIssueCodes: [...new Set([...validationIssues, ...repairedValidation.issues].map(item => item.code))],
          })
          return fallbackValidation.value ?? fallback
        }
        throw new V5WorkflowBlockedError({
          code: `${input.component}_DETERMINISTIC_FALLBACK_VALIDATION_FAILED`,
          state: input.component === 'P01' || input.component === 'P02' ? 'blocked_input_validation' : 'blocked_fact_validation',
          message: `${input.component} 的模型稿与修复稿均未通过，确定性兜底也未满足硬门禁。`,
          issues: fallbackValidation.issues,
        })
      }
      throw new V5WorkflowBlockedError({
        code: `${input.component}_VALIDATION_FAILED`,
        state: input.component === 'P01' || input.component === 'P02' ? 'blocked_input_validation' : 'blocked_fact_validation',
        message: `${input.component} 在一次完整业务修复后仍未通过。`,
        issues: repairedValidation.issues,
      })
    }
    input.onResolution?.({
      origin: 'repair',
      repairCount: 1,
      triggerIssueCodes: [...new Set(validationIssues.map(item => item.code))],
    })
    return repairedValidation.value ?? mergedRepair
  }

  private async runArtifactStage(input: {
    component: 'P06'
    envelope: unknown
    stepContext: StepExecutionContext
    repairAttempt: number
    documentIds: string[]
  }): Promise<{ artifact: GeneratedResumeArtifact; repairAttempts: number }> {
    try {
      const result = await runV5StructuredStage<GeneratedResumeArtifact>({
        component: input.component,
        envelope: input.envelope,
        options: {
          provider: this.provider,
          eventBus: this.eventBus,
          stepContext: input.stepContext,
          repairAttempt: input.repairAttempt,
          inputDocumentIds: input.documentIds,
        },
      })
      return { artifact: result.value, repairAttempts: 0 }
    } catch (error) {
      if (!(error instanceof V5StructuredOutputError) || input.repairAttempt >= 2) throw error
      if (error.code === 'V5_OUTPUT_TRUNCATED') throw error
      const repaired = await runV5StructuredStage<GeneratedResumeArtifact>({
        component: 'P08',
        envelope: this.envelope(input.stepContext.runId, {
          repairMode: 'schema_only',
          previousArtifact: error.unsafeOutput,
          validationIssues: structuredIssues(error),
          repairAttempt: input.repairAttempt + 1,
        }),
        options: {
          provider: this.provider,
          eventBus: this.eventBus,
          stepContext: input.stepContext,
          repairAttempt: input.repairAttempt + 1,
        },
      })
      return { artifact: repaired.value, repairAttempts: 1 }
    }
  }

  private async repairArtifact(input: {
    runContext: RunContext
    runId: string
    artifact: GeneratedResumeArtifact
    issues: ValidationIssue[]
    resumeEvidenceBundle: V5WorkflowResult['resumeEvidenceBundle']
    jobRequirementBundle: V5WorkflowResult['jobRequirementBundle']
    resumePlan: V5ResumePlan
    repairAttempt: number
    documentIds: string[]
    remaining: () => number
    steps: StepRunSnapshot[]
  }) {
    const allowedEvidenceIds = plannedContentEvidenceIds(input.resumeEvidenceBundle, input.resumePlan)
    const repairStep = await runStep({
      runContext: input.runContext,
      eventBus: this.eventBus,
      stepName: `v5_p08_repair_${input.repairAttempt}`,
      timeoutMs: Math.min(180000, input.remaining()),
      execute: stepContext => runV5StructuredStage<GeneratedResumeArtifact>({
        component: 'P08',
        envelope: this.envelope(input.runId, {
          repairMode: 'artifact_structural',
          evidenceAtoms: input.resumeEvidenceBundle.evidenceAtoms.filter(atom => allowedEvidenceIds.has(atom.evidenceId)),
          requirementAtoms: input.jobRequirementBundle.requirementAtoms.filter(atom => (
            input.resumePlan.primaryRequirementIds.includes(atom.requirementId)
            || input.resumePlan.safeKeywordMappings.some(mapping => mapping.requirementId === atom.requirementId)
            || input.resumePlan.evidencePillars.some(pillar => pillar.requirementIds.includes(atom.requirementId))
          )),
          identityAndTimeline: {
            identity: input.resumeEvidenceBundle.identity,
            timeline: input.resumeEvidenceBundle.timeline,
          },
          resumePlan: input.resumePlan,
          previousArtifact: input.artifact,
          validationIssues: input.issues,
          repairAttempt: input.repairAttempt,
        }),
        options: {
          provider: this.provider,
          eventBus: this.eventBus,
          stepContext,
          repairAttempt: input.repairAttempt,
        },
      }).then(result => result.value),
    })
    input.steps.push(repairStep.step)
    return repairStep.result
  }

}
