import { parseDeepSeekExtractionThinking } from './deepseek-thinking'
import { assertV5ReleaseConfiguration } from './v5-release'

const NONPROD_CORS_ORIGINS = [
  'https://reffo-web-nonprod.onrender.com',
  'https://nonprod.reffo.cn',
]

const DEFAULT_CORS_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'http://localhost:10086',
  'http://127.0.0.1:10086',
  ...NONPROD_CORS_ORIGINS,
]

function parseCorsOrigin(value: string | undefined, appEnv: AppEnv) {
  const normalizedValue = value?.trim()
  if (!normalizedValue) {
    return DEFAULT_CORS_ORIGINS
  }

  if (normalizedValue === '*') {
    return true
  }

  const origins = normalizedValue
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean)

  if (appEnv === 'nonprod') {
    for (const origin of NONPROD_CORS_ORIGINS) {
      if (!origins.includes(origin)) origins.push(origin)
    }
  }

  return origins
}

type AppEnv = 'local' | 'nonprod' | 'prod'
type SupabaseProjectEnv = 'nonprod' | 'prod' | ''
type DatabaseProvider = 'sqlite' | 'supabase'
export type V5StructuredOutputMode = 'auto' | 'native' | 'json_object'

function parseAppEnv(value: string | undefined): AppEnv {
  const normalizedValue = value?.trim().toLowerCase()

  if (normalizedValue === 'nonprod' || normalizedValue === 'prod') {
    return normalizedValue
  }

  return 'local'
}

function parseDatabaseProvider(value: string | undefined): DatabaseProvider {
  const normalizedValue = value?.trim().toLowerCase()

  if (normalizedValue === 'supabase') {
    return 'supabase'
  }

  return 'sqlite'
}

function parseSupabaseProjectEnv(value: string | undefined): SupabaseProjectEnv {
  const normalizedValue = value?.trim().toLowerCase()

  if (normalizedValue === 'nonprod' || normalizedValue === 'prod') {
    return normalizedValue
  }

  return ''
}

function parseV5StructuredOutputMode(value: string | undefined): V5StructuredOutputMode {
  const normalizedValue = value?.trim().toLowerCase()
  if (normalizedValue === 'native' || normalizedValue === 'json_object') return normalizedValue
  return 'auto'
}

function parseBoolean(value: string | undefined, fallback: boolean) {
  const normalizedValue = value?.trim().toLowerCase()

  if (!normalizedValue) {
    return fallback
  }

  return ['1', 'true', 'yes', 'on'].includes(normalizedValue)
}

function parsePositiveInteger(value: string | undefined, fallback: number) {
  const parsed = Number.parseInt(value || '', 10)

  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

function parseUserIdList(value: string | undefined) {
  return (value || '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
}

/**
 * 环境变量配置
 */
export const env = {
  // Runtime Environment
  APP_ENV: parseAppEnv(process.env.APP_ENV),
  DATABASE_PROVIDER: parseDatabaseProvider(process.env.DATABASE_PROVIDER),
  AUTH_REQUIRED: parseBoolean(process.env.AUTH_REQUIRED, parseAppEnv(process.env.APP_ENV) === 'prod'),
  DEV_USER_ID: process.env.DEV_USER_ID || '00000000-0000-4000-8000-000000000001',
  // Guest generation is opt-in in every environment.
  GUEST_GENERATION_ENABLED: parseBoolean(process.env.GUEST_GENERATION_ENABLED, false),
  GUEST_GENERATION_ISSUE_POLICY: parseBoolean(process.env.GUEST_GENERATION_ISSUE_POLICY, false),
  GUEST_GENERATION_TOKEN_SECRET: process.env.GUEST_GENERATION_TOKEN_SECRET || (parseAppEnv(process.env.APP_ENV) === 'local' ? 'local-only-guest-generation-token-secret' : ''),
  GUEST_GENERATION_SESSION_TTL_MS: parsePositiveInteger(process.env.GUEST_GENERATION_SESSION_TTL_MS, 60 * 60 * 1000),
  GUEST_GENERATION_GLOBAL_HOURLY_CAP: parsePositiveInteger(process.env.GUEST_GENERATION_GLOBAL_HOURLY_CAP, 200),
  GUEST_GENERATION_GLOBAL_DAILY_CAP: parsePositiveInteger(process.env.GUEST_GENERATION_GLOBAL_DAILY_CAP, 1000),
  GUEST_GENERATION_RISK_HOURLY_CAP: parsePositiveInteger(process.env.GUEST_GENERATION_RISK_HOURLY_CAP, 5),
  GUEST_GENERATION_RISK_DAILY_CAP: parsePositiveInteger(process.env.GUEST_GENERATION_RISK_DAILY_CAP, 20),
  GUEST_GENERATION_MAX_RESUME_CHARS: parsePositiveInteger(process.env.GUEST_GENERATION_MAX_RESUME_CHARS, 20000),
  GUEST_GENERATION_JOB_RETENTION_MS: parsePositiveInteger(process.env.GUEST_GENERATION_JOB_RETENTION_MS, 60 * 60 * 1000),

  // 后台始终认证；名单仅用于引导首位 owner，数据库中的禁用/降权优先。
  DASHBOARD_OWNER_USER_IDS: parseUserIdList(process.env.DASHBOARD_OWNER_USER_IDS),
  DASHBOARD_ALLOWED_ORIGINS: (process.env.DASHBOARD_ALLOWED_ORIGINS || '').split(',').map(item => item.trim()).filter(Boolean),

  // Supabase Configuration
  SUPABASE_URL: process.env.SUPABASE_URL || '',
  SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY || '',
  SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY || '',
  SUPABASE_PROJECT_ENV: parseSupabaseProjectEnv(process.env.SUPABASE_PROJECT_ENV),
  SUPABASE_STORAGE_BUCKET: process.env.SUPABASE_STORAGE_BUCKET || 'user-files',
  AUTH_OTP_LENGTH: parsePositiveInteger(process.env.AUTH_OTP_LENGTH, 6),
  AUTH_OTP_RESEND_SECONDS: parsePositiveInteger(process.env.AUTH_OTP_RESEND_SECONDS, 60),
  AUTH_PASSWORD_ENCRYPTION_PRIVATE_KEY: process.env.AUTH_PASSWORD_ENCRYPTION_PRIVATE_KEY || '',

  // 内测简历生成配额。无限额用户使用逗号分隔的用户 ID 配置。
  RESUME_DAILY_LIMIT: parsePositiveInteger(process.env.RESUME_DAILY_LIMIT, 3),
  RESUME_QUOTA_TIME_ZONE: process.env.RESUME_QUOTA_TIME_ZONE || 'Asia/Shanghai',
  RESUME_QUOTA_UNLIMITED_USER_IDS: parseUserIdList(process.env.RESUME_QUOTA_UNLIMITED_USER_IDS),

  // Harness runtime database
  HARNESS_DATABASE_PATH: process.env.HARNESS_DATABASE_PATH || '',
  HARNESS_RETENTION_DAYS: parseInt(process.env.HARNESS_RETENTION_DAYS || '7', 10),
  HARNESS_MAX_RUNS: parseInt(process.env.HARNESS_MAX_RUNS || '1000', 10),
  HARNESS_CLEANUP_INTERVAL_MS: parsePositiveInteger(process.env.HARNESS_CLEANUP_INTERVAL_MS, 24 * 60 * 60 * 1000),

  // AI Provider Configuration
  OPENAI_API_KEY: process.env.OPENAI_API_KEY || '',
  OPENAI_BASE_URL: process.env.OPENAI_BASE_URL || 'https://api.deepseek.com',
  AI_MODEL: process.env.AI_MODEL || 'deepseek-v4-flash',
  DEEPSEEK_THINKING_MODE: process.env.DEEPSEEK_THINKING_MODE || 'enabled',
  DEEPSEEK_P01_THINKING_MODE: parseDeepSeekExtractionThinking(process.env.DEEPSEEK_P01_THINKING_MODE || 'enabled'),
  DEEPSEEK_REASONING_EFFORT: process.env.DEEPSEEK_REASONING_EFFORT || 'high',
  // 生产默认全局关 think 时，写作阶段（P06C）单独开低强度推理，压住证据引用错位率。
  DEEPSEEK_WRITING_THINKING_MODE: process.env.DEEPSEEK_WRITING_THINKING_MODE || 'enabled',
  DEEPSEEK_WRITING_REASONING_EFFORT: process.env.DEEPSEEK_WRITING_REASONING_EFFORT || 'low',
  // DeepSeek thinking consumes the same completion budget as final output.
  // Reserve an explicit budget when a provider caller omits maxOutputTokens.
  DEEPSEEK_THINKING_MAX_TOKENS: parsePositiveInteger(process.env.DEEPSEEK_THINKING_MAX_TOKENS, 12000),
  AI_FALLBACK_MODELS: (process.env.AI_FALLBACK_MODELS || '')
    .split(',')
    .map((model) => model.trim())
    .filter(Boolean),
  V5_QUALITY_JUDGE_ENABLED: parseBoolean(process.env.V5_QUALITY_JUDGE_ENABLED, false),
  // 分步调用共享的会话级时间预算：/analyze 起算，/match、/generate、/interview 按剩余预算收紧各自上限。
  V5_SESSION_BUDGET_MS: parsePositiveInteger(process.env.V5_SESSION_BUDGET_MS, 480000),
  V5_CONTEXT_WINDOW_TOKENS: parsePositiveInteger(process.env.V5_CONTEXT_WINDOW_TOKENS, 64000),
  V5_STRUCTURED_OUTPUT_MODE: parseV5StructuredOutputMode(process.env.V5_STRUCTURED_OUTPUT_MODE),
  // GLM-OCR Configuration
  GLM_API_KEY: process.env.GLM_API_KEY || '',
  GLM_ENDPOINT: process.env.GLM_ENDPOINT || '',
  GLM_BASE_URL: process.env.GLM_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4',
  GLM_OCR_API_KEY: process.env.GLM_OCR_API_KEY || '',
  GLM_OCR_ENDPOINT: process.env.GLM_OCR_ENDPOINT || '',
  GLM_OCR_BASE_URL: process.env.GLM_OCR_BASE_URL || '',
  GLM_OCR_MODEL: process.env.GLM_OCR_MODEL || 'glm-ocr',
  OCR_CA_CERT_PATH: process.env.OCR_CA_CERT_PATH || '',
  OCR_TIMEOUT_MS: parseInt(process.env.OCR_TIMEOUT_MS || '150000', 10),
  OCR_MAX_FILE_SIZE_MB: parseInt(process.env.OCR_MAX_FILE_SIZE_MB || '10', 10),

  // PDF rendering is server-side; the bundled Chromium is used unless explicitly overridden locally.
  PDF_CHROMIUM_EXECUTABLE_PATH: process.env.PDF_CHROMIUM_EXECUTABLE_PATH || '',
  PDF_RENDER_TIMEOUT_MS: parsePositiveInteger(process.env.PDF_RENDER_TIMEOUT_MS, 20000),
  PDF_MAX_CONCURRENT: parsePositiveInteger(process.env.PDF_MAX_CONCURRENT, 1),
  PDF_EXPORT_TTL_MS: parsePositiveInteger(process.env.PDF_EXPORT_TTL_MS, 15 * 60 * 1000),
  RESUME_STAGE_CACHE_TTL_MS: parsePositiveInteger(process.env.RESUME_STAGE_CACHE_TTL_MS, 24 * 60 * 60 * 1000),
  DIAGNOSTIC_RETENTION_MS: parsePositiveInteger(process.env.DIAGNOSTIC_RETENTION_MS, 72 * 60 * 60 * 1000),

  // Server Configuration
  PORT: parseInt(process.env.PORT || '3000', 10),
  HOST: process.env.HOST || '0.0.0.0',

  // Public share links
  PUBLIC_WEB_BASE_URL: process.env.PUBLIC_WEB_BASE_URL || 'http://localhost:4173',
  SHARE_LINK_TTL_DAYS: parsePositiveInteger(process.env.SHARE_LINK_TTL_DAYS, 30),
  SHARE_LINK_TOKEN_SECRET: process.env.SHARE_LINK_TOKEN_SECRET || 'local-only-share-link-token-secret',

  // CORS Configuration
  CORS_ORIGIN: parseCorsOrigin(process.env.CORS_ORIGIN, parseAppEnv(process.env.APP_ENV)),
}

export function getOcrEnvStatus() {
  const hasApiKey = Boolean(env.GLM_OCR_API_KEY || env.GLM_API_KEY)
  const endpoint = env.GLM_OCR_ENDPOINT || env.GLM_ENDPOINT || env.GLM_OCR_BASE_URL || env.GLM_BASE_URL
  const hasEndpoint = Boolean(endpoint)
  const timeoutValid = Number.isFinite(env.OCR_TIMEOUT_MS) && env.OCR_TIMEOUT_MS > 0
  const maxFileSizeValid = Number.isFinite(env.OCR_MAX_FILE_SIZE_MB) && env.OCR_MAX_FILE_SIZE_MB > 0
  const missing: string[] = []

  if (!hasApiKey) {
    missing.push('GLM_OCR_API_KEY 或 GLM_API_KEY')
  }

  if (!hasEndpoint) {
    missing.push('GLM_OCR_ENDPOINT / GLM_ENDPOINT / GLM_OCR_BASE_URL / GLM_BASE_URL')
  }

  if (!timeoutValid) {
    missing.push('OCR_TIMEOUT_MS')
  }

  if (!maxFileSizeValid) {
    missing.push('OCR_MAX_FILE_SIZE_MB')
  }

  return {
    configured: missing.length === 0,
    missing,
    model: env.GLM_OCR_MODEL,
    endpoint,
    timeoutMs: env.OCR_TIMEOUT_MS,
    maxFileSizeMb: env.OCR_MAX_FILE_SIZE_MB,
  }
}

/**
 * 验证必需的环境变量
 */
export function validateEnv() {
  for (const userId of env.DASHBOARD_OWNER_USER_IDS) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) throw new Error('DASHBOARD_OWNER_USER_IDS must contain UUIDs')
  }
  for (const origin of env.DASHBOARD_ALLOWED_ORIGINS) {
    const url = new URL(origin)
    if (url.origin !== origin || (url.protocol !== 'https:' && !(env.APP_ENV === 'local' && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new Error('DASHBOARD_ALLOWED_ORIGINS must contain exact HTTPS origins (loopback HTTP is local only)')
  }
  if (env.APP_ENV !== 'local' && env.CORS_ORIGIN === true) throw new Error('Wildcard CORS is not allowed outside local')
  assertV5ReleaseConfiguration(env)
  if (!env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is required in environment variables')
  }

  if (!Number.isFinite(env.PORT) || env.PORT <= 0) {
    throw new Error('PORT must be a positive number')
  }

  if (!Number.isFinite(env.HARNESS_RETENTION_DAYS) || env.HARNESS_RETENTION_DAYS < 0) {
    throw new Error('HARNESS_RETENTION_DAYS must be a non-negative number')
  }

  if (!Number.isFinite(env.HARNESS_MAX_RUNS) || env.HARNESS_MAX_RUNS < 0) {
    throw new Error('HARNESS_MAX_RUNS must be a non-negative number')
  }

  try {
    new Intl.DateTimeFormat('en-CA', {timeZone: env.RESUME_QUOTA_TIME_ZONE}).format(new Date())
  } catch {
    throw new Error('RESUME_QUOTA_TIME_ZONE must be a valid IANA time zone')
  }

  if (env.APP_ENV !== 'local') {
    if (env.DATABASE_PROVIDER !== 'supabase') {
      throw new Error('DATABASE_PROVIDER must be supabase when APP_ENV is non-local')
    }

    if (!env.AUTH_REQUIRED) {
      throw new Error('AUTH_REQUIRED cannot be false when APP_ENV is non-local')
    }

    if (!env.AUTH_PASSWORD_ENCRYPTION_PRIVATE_KEY) {
      console.warn('⚠️ AUTH_PASSWORD_ENCRYPTION_PRIVATE_KEY 未配置，当前实例将使用临时密钥；多实例部署前必须配置稳定私钥')
    }

    if (
      env.SHARE_LINK_TOKEN_SECRET === 'local-only-share-link-token-secret'
      || env.SHARE_LINK_TOKEN_SECRET.length < 32
    ) {
      throw new Error('SHARE_LINK_TOKEN_SECRET must be a stable random secret with at least 32 characters')
    }
  }

  try {
    const publicWebBaseUrl = new URL(env.PUBLIC_WEB_BASE_URL)
    if (!['http:', 'https:'].includes(publicWebBaseUrl.protocol)) {
      throw new Error('unsupported protocol')
    }
  } catch {
    throw new Error('PUBLIC_WEB_BASE_URL must be a valid HTTP(S) URL')
  }

  if (env.APP_ENV === 'prod') {

    if (process.env.DEV_USER_ID) {
      throw new Error('DEV_USER_ID cannot be set when APP_ENV=prod')
    }

    if (env.SUPABASE_PROJECT_ENV !== 'prod') {
      throw new Error('SUPABASE_PROJECT_ENV must be prod when APP_ENV=prod')
    }
  }

  if (env.DATABASE_PROVIDER === 'supabase') {
    const missing = [
      ['SUPABASE_URL', env.SUPABASE_URL],
      ['SUPABASE_PUBLISHABLE_KEY', env.SUPABASE_PUBLISHABLE_KEY],
      ['SUPABASE_SECRET_KEY', env.SUPABASE_SECRET_KEY],
    ].filter(([, value]) => !value)

    if (missing.length > 0) {
      throw new Error(`Supabase 配置未完整：缺少 ${missing.map(([name]) => name).join('、')}`)
    }

    if (!env.SUPABASE_PROJECT_ENV) {
      throw new Error('Supabase 配置未完整：缺少 SUPABASE_PROJECT_ENV')
    }

    if (env.APP_ENV === 'nonprod' && env.SUPABASE_PROJECT_ENV !== 'nonprod') {
      throw new Error('SUPABASE_PROJECT_ENV must be nonprod when APP_ENV=nonprod')
    }
  }

  const ocrStatus = getOcrEnvStatus()
  if (!ocrStatus.configured) {
    console.warn(`⚠️ OCR 配置未完整，文件解析接口将不可用：缺少 ${ocrStatus.missing.join('、')}`)
  }
}
