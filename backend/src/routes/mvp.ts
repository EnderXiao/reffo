import {interviewGenerationBasis} from '@/v5/current-interview-snapshot'
import {requireLinkedResumeCapability} from '@/services/completion-capabilities'
import type { StepRunSnapshot } from '@/harness/run-step'
import { Elysia, t } from 'elysia'
import { RequestAuthError, resolveRequestUser } from '@/auth/request-context'
import { getV5ReleaseDescriptor } from '@/v5/release'
import { getBusinessEvaluationErrorDetails } from '@/harness/business-recovery'
import { recoveryAdviceForErrorCode } from '@/harness/recovery-advice'
import { HarnessRunRepository } from '@/repositories/harness-run-repository'
import { getHarnessDatabaseHealth } from '@/repositories/database'
import { normalizeMarkdownText } from '@/services/text-normalizer'
import { isLandingPresetJobId, resolveLandingPresetJob } from '@/config/landing-presets'
import { ResumeOptimizationWorkflow } from '@/workflows/resume-optimization-workflow'
import { V5CheckpointError } from '@/repositories/v5-checkpoint-repository'
import { getV5AnalysisCacheHealth } from '@/repositories/v5-analysis-cache-repository'
import { v5SingleStepAdapter, V5SessionBudgetError, type SingleStepCacheMetadata } from '@/v5/single-step-adapter'
import { V5_WORKFLOW_VERSION } from '@/v5/types'
import { V5WorkflowBlockedError } from '@/v5/errors'
import type { ApiResponse, MvpProcessResponse } from '@/types'
import {consumeResumeQuota, ensureResumeQuotaAvailable, ResumeQuotaError} from '@/services/resume-quota'
import {resumeHistoryRepository} from '@/repositories/resume-history-repository'
import {hasManagedInterview, projectManagedInterview, storedInterview} from '@/services/resume-interview-tasks'
import type {InterviewSuggestions} from '@/types'
import {historyDocumentRef, ResumeHistoryCommitError} from '@/services/resume-history-commit'
import {saveCompletionBaseline} from '@/services/resume-completion-baseline'
import {persistInputParseTrace} from '@/services/generation-input-trace'
import {LandingRecommendationError} from '@/services/landing-recommendation'
import {dashboardAccessFor, dashboardRouter} from '@/auth/dashboard-guard'

const parseReferences = {resume_parse_id: t.Optional(t.String({format: 'uuid'})), jd_parse_id: t.Optional(t.String({format: 'uuid'}))}
function isLegacyHarnessRequest(path: string) {
  const canonical = path.replace(/\/$/, '')
  return canonical === '/api/v1/mvp/dashboard'
    || canonical === '/api/v1/mvp/regression-dataset'
    || canonical.startsWith('/api/v1/mvp/runs/')
}

// Elysia 路由匹配后再次检查已认证的后台身份，覆盖等价路径。
function requireHarnessMember({request}: {request: Request}) {
  dashboardAccessFor(request)
}

async function traceSingleInput(body: {resume_parse_id?: string; jd_parse_id?: string}, stage: string, runId: unknown) {
  await persistInputParseTrace({requestId: typeof runId === 'string' ? runId : '', resumeParseId: body.resume_parse_id, jdParseId: body.jd_parse_id, stage, runId})
}
const failedRunId = (error: unknown) => error && typeof error === 'object' && 'runId' in error ? error.runId : undefined

function getHarnessRunRepository() {
  return new HarnessRunRepository()
}

function buildErrorPayload(code: string, fallbackMessage: string, error: unknown): ApiResponse<never>['error'] {
  const errorCode = error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : undefined
  const details = error instanceof V5WorkflowBlockedError
    ? {
        agent_state: error.state,
        issue_codes: [...new Set(error.issues.map(item => item.code))],
        retryable: error.retryable,
        run_id: error.runId,
      }
    : getBusinessEvaluationErrorDetails(error)
  const recoveryAdvice = recoveryAdviceForErrorCode(errorCode)
  return {
    code,
    message: fallbackMessage,
    details: {
      ...(details && typeof details === 'object' && !Array.isArray(details) ? details : {}),
      ...(errorCode ? { error_code: errorCode } : {}),
        recovery_advice: recoveryAdvice,
        ...(error instanceof V5WorkflowBlockedError && error.providerStatus
          ? { provider_status: error.providerStatus }
          : {}),
    },
  }
}

export function buildMvpProcessErrorResponse(error: unknown) {
  const status = error instanceof V5WorkflowBlockedError ? error.httpStatus : 500
  const message = error instanceof V5WorkflowBlockedError
    ? error.state === 'provider_failure'
      ? error.retryable
        ? '模型服务暂时不可用'
        : '模型请求未完成'
      : error.state === 'workflow_failure'
        ? '服务处理异常'
        : error.state === 'blocked_quality_validation'
          ? '本次结果未达到可投递质量标准，已停止交付不完整简历'
          : '生成结果未通过本地事实或结构安全校验'
    : '处理失败'
  return {
    status,
    response: {
      success: false,
      error: buildErrorPayload(
        error instanceof V5WorkflowBlockedError ? error.code : 'PROCESS_FAILED',
        message,
        error
      ),
    } satisfies ApiResponse<never>,
  }
}

function singleStepFailure(error: unknown, code: string, message: string) {
  if (error instanceof LandingRecommendationError) return {status: error.status, response: {success: false, error: {
    code: error.code, message: error.message, details: {retryable: error.status >= 500},
  }} satisfies ApiResponse<never>}
  if (code === 'GENERATE_FAILED' && error instanceof V5WorkflowBlockedError
    && error.issues.some(issue => issue.code === 'ENTRY_SET_INVALID')) {
    code = 'GENERATED_ENTRIES_INCOMPLETE'
    message = '生成内容不完整，部分经历未正确生成，请重新生成'
  }
  if (error instanceof Error && 'code' in error && error.code === 'RESUME_CLIENT_UPGRADE_REQUIRED') return {status:409,response:{success:false,error:{code:'RESUME_CLIENT_UPGRADE_REQUIRED',message:error.message}} satisfies ApiResponse<never>}
  if (error instanceof RequestAuthError || error instanceof ResumeQuotaError
    || error instanceof V5CheckpointError || error instanceof ResumeHistoryCommitError || error instanceof V5SessionBudgetError) {
    return {status: error.status, response: {success: false, error: {
      code: error.code, message: error.message,
      ...(error instanceof ResumeQuotaError ? {details: {limit: error.limit, used: error.used}} : {}),
    }} satisfies ApiResponse<never>}
  }
  return {status: error instanceof V5WorkflowBlockedError ? error.httpStatus : 500,
    response: {success: false, error: buildErrorPayload(code, message, error)} satisfies ApiResponse<never>}
}

function singleStepSuccess<T>(result: {
  runId: string
  data: T
  steps: StepRunSnapshot[]
  cache?: SingleStepCacheMetadata
  parentRunId?: string
  remainingBudgetMs?: number
}, startedAt: number) {
  return {success: true, data: result.data, meta: {
    cache: result.cache ?? {status: 'not_applicable'},
    harness: {
    run_id: result.runId, workflow_version: V5_WORKFLOW_VERSION, workflow_status: 'succeeded', step_statuses: result.steps, duration_ms: Date.now() - startedAt,
    ...(result.parentRunId ? {parent_run_id: result.parentRunId} : {}),
    ...(result.remainingBudgetMs !== undefined ? {remaining_budget_ms: Math.max(0, result.remainingBudgetMs)} : {}),
  }}} satisfies ApiResponse<T>
}

async function stepOwner(headers: Record<string, string | undefined>, landing: boolean) {
  return landing ? 'guest' : (await resolveRequestUser(headers)).userId
}

/**
 * MVP 路由
 * 提供完整的简历优化流程接口
 */
export const mvpRoutes = new Elysia({ prefix: '/api/v1/mvp' })
  .onBeforeHandle(async ({ headers, path, body, set }) => {
    if (path === '/api/v1/mvp/health') {
      return
    }
    if (isLegacyHarnessRequest(path)) {
      return
    }

    const requestBody = body && typeof body === 'object'
      ? body as Record<string, unknown>
      : null
    const isGuestLandingRequest = (
      path === '/api/v1/mvp/analyze'
      && requestBody?.landing === true
    ) || path === '/api/v1/mvp/landing/recommendations' || (
      path === '/api/v1/mvp/match'
      && requestBody?.landing === true
      && typeof requestBody?.recommendation_option_token === 'string'
    ) || (
      path === '/api/v1/mvp/match'
      && requestBody?.landing === true
      && isLandingPresetJobId(requestBody?.preset_jd_id)
    ) || (
      (path === '/api/v1/mvp/generate' || path === '/api/v1/mvp/interview')
      && requestBody?.landing === true
      && (isLandingPresetJobId(requestBody?.preset_jd_id)
        || typeof requestBody?.recommendation_option_token === 'string')
    )

    if (isGuestLandingRequest) {
      return
    }

    try {
      await resolveRequestUser(headers)
    } catch (error) {
      if (!(error instanceof RequestAuthError)) {
        throw error
      }

      set.status = error.status
      return {
        success: false,
        error: {
          code: error.code,
          message: error.message,
        },
      } satisfies ApiResponse<never>
    }
  })
  .use(dashboardRouter('/api/v1/mvp', {
    matchesRequest: request => isLegacyHarnessRequest(new URL(request.url).pathname),
    bodyFields: () => ['reason'],
  }))
  /**
   * POST /api/v1/mvp/process
   * 多步统一测试入口：简历分析 -> 匹配分析 -> 简历生成 -> 面试建议。
   * 前端生产流程继续使用 /analyze、/match、/generate、/interview 单步接口。
   */
  .post(
    '/process',
    async ({ body, headers, set }) => {
      try {
        requireLinkedResumeCapability(headers)
        const userContext = await resolveRequestUser(headers)
        await ensureResumeQuotaAvailable(userContext)
        const { enable_llm_judge, output_language } = body
        const resume_markdown = normalizeMarkdownText(body.resume_markdown)
        const jd_text = normalizeMarkdownText(body.jd_text)

        const workflow = new ResumeOptimizationWorkflow()
        let interviewBasis: import('@/v5/types').InterviewGenerationBasis | undefined
        const result = await workflow.run({
          resume_markdown,
          jd_text,
          enable_llm_judge,
          output_language,
          onGenerated: result => {interviewBasis = interviewGenerationBasis(result)},
          onAnalysisSucceeded: async () => {
            await consumeResumeQuota(userContext)
          },
        })

        const response: ApiResponse<MvpProcessResponse> = {
          success: true,
          data: {...result, ...(result.step3_completion_document && result.step3_completion_document.schemaVersion !== 'resume-completion-v1'
            ? {step3_completion_context: await saveCompletionBaseline(userContext.userId, result.step3_completion_document, result.step3_action_plan && result.step3_resolved_action_plan ? {actionPlan: result.step3_action_plan, resolvedPlan: result.step3_resolved_action_plan, review: result.step3_action_review,identityState:result.step3_identity_state,deliveryState:result.step3_delivery_state,interviewBasis,matching:result.step2_matching} : undefined)} : {})},
        }
        await traceSingleInput(body, 'process', result.run_id)
        return response
      } catch (error) {
        await traceSingleInput(body, 'process_failed', failedRunId(error))
        if (error instanceof Error && 'code' in error && error.code === 'RESUME_CLIENT_UPGRADE_REQUIRED') {set.status=409;return {success:false,error:{code:error.code,message:error.message}}}
        if (error instanceof ResumeQuotaError) {
          set.status = error.status
          return {success: false, error: {code: error.code, message: error.message, details: {limit: error.limit, used: error.used}}} satisfies ApiResponse<never>
        }
        if (error instanceof V5WorkflowBlockedError) {
          console.error('流程处理失败:', {
            code: error.code,
            state: error.state,
            runId: error.runId,
            issueCodes: [...new Set(error.issues.map(item => item.code))],
          })
        } else {
          console.error('流程处理失败:', error)
        }
        const failure = buildMvpProcessErrorResponse(error)
        set.status = failure.status
        return failure.response
      }
    },
    {
      body: t.Object({
        ...parseReferences,
        resume_markdown: t.String({
          description: 'Markdown 格式的简历内容',
          minLength: 10,
        }),
        jd_text: t.String({
          description: '岗位描述（JD）文本',
          minLength: 10,
        }),
        enable_llm_judge: t.Optional(t.Boolean({
          description: '兼容保留字段；V5 放行由本地代码控制，不会触发额外的 LLM Judge。',
        })),
        output_language: t.Optional(t.String({
          description: 'v5 输出语言偏好，例如 zh-CN 或 en-US。',
          minLength: 2,
          maxLength: 32,
        })),
      }),
      detail: {
        summary: 'MVP 多步统一测试流程',
        description: '仅用于多步工作流测试和回归验证，固定执行 V5 R2；前端生产流程不调用此接口，继续使用单步接口。',
        tags: ['MVP'],
      },
    }
  )

  /**
   * GET /api/v1/mvp/dashboard
   * Harness 质量指标概览
   */
  .get(
    '/dashboard',
    async () => ({
      success: true,
      data: await getHarnessRunRepository().getDashboardMetrics(),
    }),
    {
      beforeHandle: requireHarnessMember,
      detail: {
        summary: 'Harness 指标概览',
        description: '返回 run 状态、step 状态、attempt 延迟/token 和失败样本数量等基础指标',
        tags: ['MVP'],
      },
    }
  )

  /**
   * GET /api/v1/mvp/regression-dataset
   * 导出失败/部分成功运行的回归数据集摘要
   */
  .get(
    '/regression-dataset',
    async ({ query }) => ({
      success: true,
      data: await getHarnessRunRepository().buildRegressionDataset(Number(query.limit ?? 20)),
    }),
    {
      beforeHandle: requireHarnessMember,
      query: t.Object({
        limit: t.Optional(t.String({ description: '最多导出条数，默认 20' })),
      }),
      detail: {
        summary: '导出 Harness 回归数据集',
        description: '基于 failed/partial run 的事件流、摘要 artifact 和 evaluation 生成回归数据集',
        tags: ['MVP'],
      },
    }
  )

  /**
   * GET /api/v1/mvp/runs/:run_id
   * 查询 Harness 运行记录
   */
  .get(
    '/runs/:run_id',
    async ({ params, set }) => {
      const result = await getHarnessRunRepository().getRun(params.run_id)

      if (!result) {
        set.status = 404
        return {
          success: false,
          error: {
            code: 'RUN_NOT_FOUND',
            message: '未找到对应运行记录',
          },
        }
      }

      return {
        success: true,
        data: result,
      }
    },
    {
      beforeHandle: requireHarnessMember,
      params: t.Object({
        run_id: t.String({ description: 'Harness runId' }),
      }),
      detail: {
        summary: '查询 Harness 运行记录',
        description: '按 runId 查询流程状态、step、attempt、artifact、evaluation 和事件流摘要',
        tags: ['MVP'],
      },
    }
  )

  /**
   * GET /api/v1/mvp/runs/:run_id/replay
   * 按事件流 replay 一次 run
   */
  .get(
    '/runs/:run_id/replay',
    async ({ params, set }) => {
      const result = await getHarnessRunRepository().replayRun(params.run_id)

      if (!result) {
        set.status = 404
        return {
          success: false,
          error: {
            code: 'RUN_NOT_FOUND',
            message: '未找到对应运行记录',
          },
        }
      }

      return {
        success: true,
        data: result,
      }
    },
    {
      beforeHandle: requireHarnessMember,
      params: t.Object({
        run_id: t.String({ description: 'Harness runId' }),
      }),
      detail: {
        summary: 'Replay Harness 事件流',
        description: '按 runId 返回可重放的事件流，不包含完整简历/JD/prompt 原文',
        tags: ['MVP'],
      },
    }
  )

  /**
   * POST /api/v1/mvp/runs/:run_id/failure-samples
   * 将失败样本回流到回归数据集
   */
  .post(
    '/runs/:run_id/failure-samples',
    async ({ params, body, set }) => {
      const result = await getHarnessRunRepository().createFailureSample(params.run_id, body.reason)

      if (!result) {
        set.status = 404
        return {
          success: false,
          error: {
            code: 'RUN_NOT_FOUND',
            message: '未找到对应运行记录',
          },
        }
      }

      return {
        success: true,
        data: result,
      }
    },
    {
      beforeHandle: requireHarnessMember,
      params: t.Object({
        run_id: t.String({ description: 'Harness runId' }),
      }),
      body: t.Object({
        reason: t.Optional(t.String({ description: '回流原因' })),
      }),
      detail: {
        summary: '回流失败样本',
        description: '把 run 的摘要和事件流标记为失败样本，用于后续回归数据集',
        tags: ['MVP'],
      },
    }
  )

  .post(
    '/landing/recommendations',
    async ({body, set}) => {
      const startedAt = Date.now()
      try {
        const {mode, ...data} = await v5SingleStepAdapter.createLandingRecommendations(normalizeMarkdownText(body.resume_markdown))
        return {success: true, data, meta: {mode, duration_ms: Date.now() - startedAt}}
      } catch (error) {
        const failure = singleStepFailure(error, 'LANDING_RECOMMENDATION_FAILED', '岗位推荐生成失败，请重试')
        set.status = failure.status
        return failure.response
      }
    },
    {
      body: t.Object({
        resume_parse_id: t.Optional(t.String({format: 'uuid'})),
        resume_markdown: t.String({minLength: 10, description: '上传文件解析后的简历文本'}),
      }),
      detail: {
        summary: '为 Landing 上传简历生成岗位建议',
        description: '从上传文本直接生成三份简短岗位描述，选岗后方进入正式简历分析',
        tags: ['MVP', 'Landing'],
      },
    }
  )
  .post(
    '/analyze',
    async ({ body, headers, set }) => {
      const startedAt = Date.now()
      try {
        const user = body.landing === true ? null : await resolveRequestUser(headers)
        const result = await v5SingleStepAdapter.analyze(
          normalizeMarkdownText(body.resume_markdown),
          user?.userId ?? 'guest',
          user ? {onCacheMiss: async () => { await ensureResumeQuotaAvailable(user) }} : {},
        )
        if (user && (result.cache.status === 'miss' || result.cache.status === 'disabled')) {
          await consumeResumeQuota(user)
        }
        await traceSingleInput(body, 'analysis', result.runId)
        return singleStepSuccess(result, startedAt)
      } catch (error) {
        await traceSingleInput(body, 'analysis_failed', failedRunId(error))
        console.error('analyze request failed:', {
          errorName: error instanceof Error ? error.name : 'UnknownError',
          errorCode: error && typeof error === 'object' && 'code' in error
            && typeof (error as {code?: unknown}).code === 'string'
            ? (error as {code: string}).code
            : undefined,
        })
        const failure = singleStepFailure(error, 'ANALYSIS_FAILED', '分析失败')
        set.status = failure.status
        return failure.response
      }
    },
    {
      body: t.Object({
        ...parseReferences,
        resume_markdown: t.String({
          description: 'Markdown 格式的简历内容',
          minLength: 10,
        }),
        landing: t.Optional(t.Boolean({
          description: '是否为未登录 Landing 体验流程',
        })),
      }),
      detail: {
        summary: '分析简历',
        description: '执行 V5 P01/P01R 简历分析并返回兼容结构；结构中的上下文句柄需原样透传给后续接口',
        tags: ['MVP', 'Analysis'],
      },
    }
  )

  /**
   * POST /api/v1/mvp/match
   * 单独调用：基于结构化简历和 JD 执行匹配分析
   */
  .post(
    '/match',
    async ({ body, headers, set }) => {
      const startedAt = Date.now()
      try {
        const presetJob = resolveLandingPresetJob(body.preset_jd_id)
        const dynamicLanding = body.landing === true && typeof body.recommendation_option_token === 'string'
        const owner = await stepOwner(headers, dynamicLanding || body.landing === true && isLandingPresetJobId(body.preset_jd_id))
        if (dynamicLanding && body.preset_jd_id) throw new V5CheckpointError()
        const jd = dynamicLanding ? '' : normalizeMarkdownText(presetJob || body.jd_text || '')
        if (!dynamicLanding && jd.trim().length < 10) {
          set.status = 400
          return {success: false, error: {code: 'INVALID_JD', message: '请提供有效的目标岗位描述'}}
        }
        const result = await v5SingleStepAdapter.match(body.structured_resume, jd, owner,
          dynamicLanding ? {landingRecommendationOptionToken: body.recommendation_option_token} : {})
        await traceSingleInput(body, 'matching', result.runId)
        return singleStepSuccess(result, startedAt)
      } catch (error) {
        await traceSingleInput(body, 'matching_failed', failedRunId(error))
        const failure = singleStepFailure(error, 'MATCH_FAILED', '匹配分析失败')
        set.status = failure.status
        return failure.response
      }
    },
    {
      body: t.Object({
        ...parseReferences,
        structured_resume: t.Any({
          description: '结构化简历数据',
        }),
        jd_text: t.Optional(t.String({
          description: '岗位描述（JD）文本',
          minLength: 10,
        })),
        recommendation_option_token: t.Optional(t.String({minLength: 64, maxLength: 128, description: 'Landing 服务端签发的动态岗位选项令牌'})),
        preset_jd_id: t.Optional(t.String({
          description: 'Landing 预设岗位 ID',
        })),
        landing: t.Optional(t.Boolean({description: '是否为未登录 Landing 体验流程'})),
      }),
      detail: {
        summary: '匹配分析',
        description: '基于 V5 服务端简历检查点执行 P02/P03；保持结构化简历与 JD 请求格式',
        tags: ['MVP', 'Matching'],
      },
    }
  )

  /**
   * POST /api/v1/mvp/generate
   * 单独调用：基于匹配分析生成优化简历
   */
  .post(
    '/generate',
    async ({ body, headers, set }) => {
      const startedAt = Date.now()
      try {
        const owner = await stepOwner(headers, body.landing === true
          && (isLandingPresetJobId(body.preset_jd_id) || typeof body.recommendation_option_token === 'string'))
        requireLinkedResumeCapability(headers)
        const result = await v5SingleStepAdapter.generate(body.structured_resume, body.matching, owner,
          typeof body.recommendation_option_token === 'string'
            ? {landingRecommendationOptionToken: body.recommendation_option_token}
            : {})
        const document = result.data.completion_document
        if (owner === 'guest' && document && document.schemaVersion !== 'resume-completion-v1' && !result.data.completion_context) {
          result.data.completion_context = await saveCompletionBaseline(owner, document, result.data.action_plan && result.data.resolved_action_plan ? {actionPlan: result.data.action_plan, resolvedPlan: result.data.resolved_action_plan, review: result.data.action_review,identityState:result.data.identity_state,deliveryState:result.data.delivery_state,matching:body.matching} : undefined)
        }
        await traceSingleInput(body, 'optimized', result.runId)
        return singleStepSuccess(result, startedAt)
      } catch (error) {
        await traceSingleInput(body, 'optimized_failed', failedRunId(error))
        const failure = singleStepFailure(error, 'GENERATE_FAILED', '简历生成失败')
        set.status = failure.status
        return failure.response
      }
    },
    {
      body: t.Object({
        ...parseReferences,
        structured_resume: t.Any({
          description: '结构化简历数据',
        }),
        matching: t.Any({
          description: '匹配分析结果，需包含 jd_structure',
        }),
        landing: t.Optional(t.Boolean({description: '是否为未登录 Landing 体验流程'})),
        preset_jd_id: t.Optional(t.String({description: 'Landing 预设岗位 ID'})),
        recommendation_option_token: t.Optional(t.String({minLength: 64, maxLength: 128, description: 'Landing 服务端签发的动态岗位选项令牌'})),
      }),
      detail: {
        summary: '生成优化简历',
        description: '从 V5 匹配检查点继续执行 R5 Writer 和交付门禁，不重复分析与匹配',
        tags: ['MVP', 'Generation'],
      },
    }
  )

  /**
   * POST /api/v1/mvp/interview
   * 单独调用：基于优化后的简历生成面试建议
   */
  .post(
    '/interview',
    async ({ body, headers, set }) => {
      const startedAt = Date.now()
      try {
        const owner = await stepOwner(headers, body.landing === true
          && (isLandingPresetJobId(body.preset_jd_id) || typeof body.recommendation_option_token === 'string'))
        const history = body.history_id ? await resumeHistoryRepository.findById({userId:owner,useServiceRole:true},body.history_id) : undefined
        if (body.history_id && !history) throw new ResumeHistoryCommitError('RESUME_VERSION_CONFLICT','简历历史已删除，请重新打开当前记录')
        if (history) {
          if (typeof body.recommendation_option_token === 'string') {
            await v5SingleStepAdapter.validateLandingRecommendationOption(body.analysis, body.recommendation_option_token)
          }
          const interview = storedInterview(history)
          if (interview) return {success: true, data: interview} satisfies ApiResponse<InterviewSuggestions>
          if (hasManagedInterview(history)) {
            const status = projectManagedInterview(history).interview_task?.status
            set.status = 409
            return status === 'pending'
              ? {success: false, error: {code: 'INTERVIEW_BACKGROUND_PENDING', message: '面试建议将在后台生成，稍后重新打开查看'}}
              : {success: false, error: {code: 'INTERVIEW_TASK_UNAVAILABLE', message: '请在结果页查看首轮面试任务状态'}}
          }
          const actual=historyDocumentRef(history.process_result)
          if (!body.document_ref || body.document_ref.documentId!==actual.documentId || body.document_ref.revision!==actual.revision
            || (body.document_ref.resolvedDigest!==undefined && body.document_ref.resolvedDigest!==actual.resolvedDigest)) {
            throw new ResumeHistoryCommitError('RESUME_VERSION_CONFLICT','当前稿已更新，请先保存当前版本再生成面试建议')
          }
        }
        return singleStepSuccess(await v5SingleStepAdapter.interview(body.analysis, body.matching, body.optimized_resume, owner, {
          history: history ?? undefined,
          ...(typeof body.recommendation_option_token === 'string' ? {landingRecommendationOptionToken: body.recommendation_option_token} : {}),
        }), startedAt)
      } catch (error) {
        const failure = singleStepFailure(error, 'INTERVIEW_FAILED', '面试建议生成失败')
        set.status = failure.status
        return failure.response
      }
    },
    {
      body: t.Object({
        history_id:t.Optional(t.String({minLength:1})),
        document_ref:t.Optional(t.Object({documentId:t.String(),revision:t.Number({minimum:0}),resolvedDigest:t.Optional(t.String())})),
        analysis: t.Any({
          description: '简历分析结果',
        }),
        matching: t.Any({
          description: '岗位匹配分析结果',
        }),
        optimized_resume: t.String({
          description: '优化后的 Markdown 简历',
          minLength: 10,
        }),
        landing: t.Optional(t.Boolean({description: '是否为未登录 Landing 体验流程'})),
        preset_jd_id: t.Optional(t.String({description: 'Landing 预设岗位 ID'})),
        recommendation_option_token: t.Optional(t.String({minLength: 64, maxLength: 128, description: 'Landing 服务端签发的动态岗位选项令牌'})),
      }),
      detail: {
        summary: '生成面试建议',
        description: '基于已交付的 V5 简历执行按需 P10/P10R 面试建议；不自动加入 /process',
        tags: ['MVP', 'Interview'],
      },
    }
  )

  /**
   * GET /api/v1/mvp/health
   * 健康检查接口
   */
  .get(
    '/health',
    async () => {
      const harnessDatabase = getHarnessDatabaseHealth()
      const analysisCache = await getV5AnalysisCacheHealth()
      return {
        status: 'ok',
        timestamp: new Date().toISOString(),
        service: 'reffo-mvp',
        generation: getV5ReleaseDescriptor(),
        dependencies: {
          harnessDatabase,
          analysisCache,
        },
      }
    },
    {
      detail: {
        summary: '健康检查',
        description: '检查服务是否正常运行',
        tags: ['System'],
      },
    }
  )
