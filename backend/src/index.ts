import { Elysia } from 'elysia'
import { swagger } from '@elysiajs/swagger'
import { cors } from '@elysiajs/cors'
import { env, validateEnv } from '@/config/env'
import { getV5ReleaseDescriptor } from '@/v5/release'
import { mvpRoutes } from '@/routes/mvp'
import { parseRoutes } from '@/routes/parse'
import { sourceResumeRoutes } from '@/routes/source-resume'
import { resumeHistoryRoutes } from '@/routes/resume-history'
import { shareLinkRoutes } from '@/routes/share-links'
import { systemRoutes } from '@/routes/system'
import { authRoutes } from '@/routes/auth'
import { profileRoutes } from '@/routes/profile'
import { startV5CheckpointCleanup } from '@/repositories/v5-checkpoint-repository'
import { startSupabaseHarnessCleanup } from '@/harness/supabase-cleanup'
import {generationJobRoutes} from '@/routes/generation-jobs'
import {telemetryRoutes} from '@/routes/telemetry'
import {dashboardRoutes} from '@/routes/dashboard'
import {dashboardDiagnosticsRoutes} from '@/routes/dashboard-diagnostics'
import {dashboardPagesRoutes} from '@/routes/dashboard-pages'
import {trackingRequirementRoutes} from '@/routes/tracking-requirements'
import {generationJobWorker, guestGenerationWorker} from '@/services/generation-jobs'
import {guestGenerationRepository} from '@/repositories/guest-generation-repository'
import {resumeInterviewWorker} from '@/services/resume-interview-tasks'
import {resumeExportRoutes} from '@/routes/resume-export'
import {cleanupResumeTransientData} from '@/services/resume-transient-data'
import {cleanupProviderCallEvents} from '@/services/provider-call-recorder'
import {evaluateResumeAction} from '@/services/resume-action-evaluator'
import {registerResumeActionEvaluator, startResumeReviewWorker} from '@/services/resume-review-service'
import {startResumeExportCleanup} from '@/services/resume-export-service'
import {requestTraceStorage, getTraceId} from '@/shared/request-context'
import {httpErrorHandler} from '@/http-error-handler'

/**
 * 启动应用
 */
async function bootstrap() {
  // 验证环境变量
  try {
    validateEnv()
    getV5ReleaseDescriptor()
  } catch (error) {
    console.error('❌ 环境变量验证失败:', error instanceof Error ? error.message : error)
    process.exit(1)
  }

  // 创建 Elysia 应用
  let serving: ReturnType<typeof Bun.serve> | undefined
  const app = new Elysia()
    // Swagger 文档
    .use(
      swagger({
        documentation: {
          info: {
            title: 'Reffo MVP API',
            version: '0.1.0',
            description: 'AI-powered resume optimization service - MVP version',
          },
          tags: [
            { name: 'MVP', description: 'MVP 核心功能接口' },
            { name: 'Analysis', description: '简历分析相关接口' },
            { name: 'Parse', description: '文件和 OCR 解析接口' },
            { name: 'SourceResume', description: '源简历存储与查询接口' },
            { name: 'ResumeHistory', description: '生成卡片历史接口' },
            { name: 'ShareLink', description: '公开分享链接接口' },
            { name: 'System', description: '系统接口' },
            { name: 'Auth', description: '账号认证辅助接口' },
          ],
        },
      })
    )
    // CORS 支持
    .use(
      cors({
        origin: Array.isArray(env.CORS_ORIGIN) ? [...env.CORS_ORIGIN, ...env.DASHBOARD_ALLOWED_ORIGINS] : env.CORS_ORIGIN,
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Reffo-Completion-Schema', 'X-Reffo-Guest-Token', 'X-Request-Id'],
        credentials: true,
        exposeHeaders: ['X-Request-Id', 'Retry-After'],
      })
    )
    // 请求级 traceId：响应头回传，供前端报障时定位
    .onRequest(({ set }) => {
      const traceId = getTraceId()
      if (traceId) set.headers['X-Request-Id'] = traceId
    })
    // 全局错误处理
    .onError(httpErrorHandler)
    // 根路径
    .get('/', () => ({
      message: 'Welcome to Reffo MVP API',
      version: '0.1.0',
      docs: '/swagger',
      health: '/api/v1/mvp/health',
    }))
    // 注册路由
    .use(systemRoutes)
    .use(authRoutes)
    .use(profileRoutes)
    .use(mvpRoutes)
    .use(parseRoutes)
    .use(sourceResumeRoutes)
    .use(resumeHistoryRoutes)
    .use(resumeExportRoutes)
    .use(shareLinkRoutes)
    .use(generationJobRoutes)
    .use(telemetryRoutes)
    .use(dashboardRoutes)
    .use(dashboardDiagnosticsRoutes)
    .use(dashboardPagesRoutes)
    .use(trackingRequirementRoutes)
    // 启动服务
  serving = Bun.serve({
    hostname: env.HOST,
    port: env.PORT,
    fetch: (request) => {
      // SSE has its own heartbeat and capability expiry; Bun's default idle timeout races the first ping.
      if (new URL(request.url).pathname === '/api/v1/generation-jobs/events') serving?.timeout(request, 0)
      const traceId = request.headers.get('x-request-id') ?? crypto.randomUUID()
      const remoteAddress = serving?.requestIP(request)?.address
      return requestTraceStorage.run({ traceId, remoteAddress }, () => app.handle(request))
    },
  })

  startSupabaseHarnessCleanup()
  startV5CheckpointCleanup()
  startResumeExportCleanup()
  registerResumeActionEvaluator(evaluateResumeAction)
  startResumeReviewWorker()
  const transientCleanup=setInterval(()=>{void Promise.all([cleanupResumeTransientData(),cleanupProviderCallEvents(),guestGenerationRepository.cleanup()]).catch(()=>console.error('[Retention] 短期数据清理暂未完成'))},60_000)
  transientCleanup.unref?.()
  generationJobWorker.start()
  guestGenerationWorker.start()
  resumeInterviewWorker.start()

  console.log('\n🚀 Reffo MVP 服务启动成功！')
  console.log('========================================')
  console.log(`📡 服务地址: http://${env.HOST}:${env.PORT}`)
  console.log(`📚 API 文档: http://${env.HOST}:${env.PORT}/swagger`)
  console.log(`💚 健康检查: http://${env.HOST}:${env.PORT}/api/v1/mvp/health`)
  console.log('========================================')
  console.log(`🤖 AI 模型: ${env.AI_MODEL}`)
  console.log(`🔗 API 地址: ${env.OPENAI_BASE_URL}`)
  console.log(`📄 OCR 模型: ${env.GLM_OCR_MODEL}`)
  console.log('========================================\n')
}

// 启动应用
bootstrap().catch((error) => {
  console.error('❌ 应用启动失败:', error)
  process.exit(1)
})
