import {apiClient} from './api'
import {generationTasksApi, getGenerationGuestToken, getGenerationTaskSessionKey, setGenerationGuestToken} from './backgroundGeneration'
import {getPublicRuntimeConfig} from './runtime-config'

let guestToken: string | null = null
let guestTokenExpiresAt = 0
let guestBaseURL = ''
let issueSessionPromise: Promise<void> | null = null
let pendingPrincipalKey = ''
let issueEpoch = 0

const GUEST_SESSION_EXPIRY_SKEW_MS = 30_000

export function clearGuestGenerationSession() {
  issueEpoch += 1
  issueSessionPromise = null
  pendingPrincipalKey = ''
  guestToken = null
  guestTokenExpiresAt = 0
  guestBaseURL = ''
  setGenerationGuestToken(null)
}

export function adoptClaimedGuestGenerationSession() {
  clearGuestGenerationSession()
}

export function ensureGuestGenerationSession(): Promise<void> {
  const baseURL = apiClient.getBaseURL()
  if (guestToken && guestToken === getGenerationGuestToken() && guestBaseURL === baseURL
    && guestTokenExpiresAt - Date.now() > GUEST_SESSION_EXPIRY_SKEW_MS) return Promise.resolve()

  const principal = getGenerationTaskSessionKey('guest')
  if (issueSessionPromise && pendingPrincipalKey === principal) return issueSessionPromise

  const epoch = ++issueEpoch
  pendingPrincipalKey = principal
  const assertCurrent = () => {
    if (epoch !== issueEpoch || principal !== getGenerationTaskSessionKey('guest')) throw new Error('游客会话已切换，请重试')
  }
  const pending = getPublicRuntimeConfig().then(config => {
    if (config.guestGeneration?.enabled !== true) throw new Error('游客生成暂不可用')
    assertCurrent()
    return generationTasksApi.issueGuestSession()
  }).then(({token, expires_at}) => {
    assertCurrent()
    const expiresAt = Date.parse(expires_at)
    if (!token || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new Error('游客会话无效，请重试')
    guestToken = token
    guestTokenExpiresAt = expiresAt
    guestBaseURL = baseURL
    setGenerationGuestToken(token)
  }).finally(() => {
    if (issueSessionPromise === pending) {
      issueSessionPromise = null
      pendingPrincipalKey = ''
    }
  })
  issueSessionPromise = pending
  return pending
}
