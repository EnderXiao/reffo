import type {ResumeHistory, ResultSessionProgress} from '@/types'
import {apiClient} from './api'
import {toResumeHistory, type ResumeHistoryApiRecord} from './resumeHistory'

export type GenerationTaskStage = 'analysis' | 'matching' | 'optimized' | 'interview' | 'saving'
export type GenerationTaskSubstage = 'resume_analysis' | 'job_analysis' | 'matching' | 'generation' | 'interview' | 'saving'

export interface GenerationTaskFailure {
  code: string
  stage: GenerationTaskStage
  runId?: string
  issueCodes?: string[]
  retryable?: boolean
  action?: string
  occurredAt?: string
  writingRecovery?: {
    type: string
    suggestedAction?: string
  }
}

export interface GenerationTaskProgress extends ResultSessionProgress {
  job_analysis?: ResultSessionProgress['matching']
}

export interface GenerationTask {
  id: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
  stage: GenerationTaskStage
  substage?: GenerationTaskSubstage | null
  progress?: GenerationTaskProgress
  result_revision?: number
  version?: number
  resume_ready?: boolean
  failure?: GenerationTaskFailure | null
  interview_failure?: GenerationTaskFailure | null
  background: boolean
  read_at: string | null
  confirmed_at: string | null
  history_id: string | null
  company: string
  position: string
  location: string
  score: number | null
  error: string | null
  created_at: string
  updated_at: string
  interview_status?: 'pending' | 'running' | 'done' | 'failed' | 'unavailable' | null
}

export interface GenerationTaskInput {
  request_id: string
  resume_markdown: string
  jd_text?: string
  jd_parse_id?: string
  resume_parse_id?: string
  company: string
  position: string
  location: string
  landing?: boolean
  preset_jd_id?: string
}

export interface GenerationTaskResult {
  task: GenerationTask
  history: ResumeHistory | null
}

export interface GenerationGuestSession {
  token: string
  expires_at: string
}

export interface GenerationTaskStreamHandlers {
  onTask: (task: GenerationTask) => void
  onOpen?: () => void
  onActivity?: () => void
  onError?: (error: unknown) => void
  onClose?: () => void
  onSessionInvalid?: () => void
}

export type GenerationTaskPrincipal = 'guest' | 'user'

export interface GenerationTaskSyncOptions {
  taskId?: string
  principal?: GenerationTaskPrincipal
  onTask: (task: GenerationTask) => void
  onError?: (error: unknown) => void
  onSessionInvalid?: () => void
  isTaskActive?: (task: GenerationTask) => boolean
}

const GENERATION_STREAM_RECONNECT_DELAYS = [2000, 5000, 10000, 30000]
const GENERATION_STREAM_HEARTBEAT_TIMEOUT_MS = 45000
const SINGLE_FLIGHT_SESSION_CHANGED = '生成任务会话已切换'
let guestToken: string | null = null
let userPrincipalEpoch = 0
let guestPrincipalEpoch = 0
let nextSubscriberId = 1
const streamEntries = new Map<string, SharedGenerationTaskStream>()
const principalListeners = new Set<() => void>()
const singleFlights = new Map<string, Promise<unknown>>()

interface SharedGenerationTaskStream {
  principalKey: string
  principal: GenerationTaskPrincipal
  subscribers: Map<number, GenerationTaskStreamHandlers>
  controller: AbortController | null
  reconnectTimer?: ReturnType<typeof setTimeout>
  heartbeatTimer?: ReturnType<typeof setTimeout>
  reconnectAttempt: number
  stopped: boolean
  opened: boolean
}

interface GenerationTaskSyncState {
  principalKey: string
  principal: GenerationTaskPrincipal
  consumers: Map<number, GenerationTaskSyncOptions>
  tasks: Map<string, GenerationTask>
  unsubscribeStream: () => void
  unsubscribePrincipal: () => void
  unsubscribeLifecycle: () => void
  fallbackTimer?: ReturnType<typeof setTimeout>
  fallbackDelay: number
  streamHealthy: boolean
  stopped: boolean
  sessionInvalid: boolean
  reconcilePromise: Promise<GenerationTask[]> | null
  calibrated: boolean
}

const taskSyncStates = new Map<string, GenerationTaskSyncState>()

function createSessionChangedError() {
  return new Error(SINGLE_FLIGHT_SESSION_CHANGED)
}

export function getGenerationGuestToken() {
  return guestToken
}

function defaultGenerationTaskPrincipal(): GenerationTaskPrincipal {
  return apiClient.getAuthToken() ? 'user' : guestToken ? 'guest' : 'user'
}

export function getGenerationTaskSessionKey(principal = defaultGenerationTaskPrincipal()): string {
  const baseURL = apiClient.getBaseURL()
  const bearer = apiClient.getAuthToken()
  const token = principal === 'guest'
    ? (guestToken ? '|guest:' + guestToken : '|guest:anonymous') + (bearer ? '|claim-user:' + bearer : '')
    : bearer ? '|user:' + bearer : '|user:anonymous'
  return baseURL + token + '|epoch:' + (principal === 'user' ? userPrincipalEpoch : guestPrincipalEpoch)
}

function notifyPrincipalChanged() {
  for (const entry of Array.from(streamEntries.values())) {
    if (entry.principalKey !== getGenerationTaskSessionKey(entry.principal)) {
      stopSharedStream(entry, createSessionChangedError())
    }
  }
  principalListeners.forEach(listener => listener())
}

const apiClientPrototype = Object.getPrototypeOf(apiClient) as {setAuthToken: (token: string | null) => void}
const invokeOriginalSetAuthToken = (token: string | null) => apiClientPrototype.setAuthToken.call(apiClient, token)
apiClient.setAuthToken = (token: string | null) => {
  const previousToken = apiClient.getAuthToken()
  invokeOriginalSetAuthToken(token)
  if (previousToken !== token) {
    userPrincipalEpoch += 1
    guestPrincipalEpoch += 1
    notifyPrincipalChanged()
  }
}

export function setGenerationGuestToken(token: string | null) {
  if (guestToken === token) return
  guestToken = token
  guestPrincipalEpoch += 1
  notifyPrincipalChanged()
}

export function subscribeGenerationTaskSessionChanges(listener: () => void) {
  principalListeners.add(listener)
  return () => principalListeners.delete(listener)
}

function generationGuestHeaders(principal: GenerationTaskPrincipal): Record<string, string> {
  return principal === 'guest' && guestToken ? {'X-Reffo-Guest-Token': guestToken} : {}
}

function currentPrincipalOrThrow(expected: string, principal: GenerationTaskPrincipal) {
  if (getGenerationTaskSessionKey(principal) !== expected) throw createSessionChangedError()
}

function singleFlight<T>(key: string, request: () => Promise<T>, principal: GenerationTaskPrincipal = defaultGenerationTaskPrincipal()): Promise<T> {
  const principalKey = getGenerationTaskSessionKey(principal)
  const flightKey = principalKey + '|' + key
  const active = singleFlights.get(flightKey)
  if (active) return active as Promise<T>

  const next = request().then(value => {
    currentPrincipalOrThrow(principalKey, principal)
    return value
  }).finally(() => {
    if (singleFlights.get(flightKey) === next) singleFlights.delete(flightKey)
  })
  singleFlights.set(flightKey, next)
  return next
}

function dispatchToSubscribers(
  entry: SharedGenerationTaskStream,
  dispatch: (handlers: GenerationTaskStreamHandlers) => void,
) {
  if (entry.stopped || getGenerationTaskSessionKey(entry.principal) !== entry.principalKey) return
  entry.subscribers.forEach(dispatch)
}

function parseGenerationTaskEvent(block: string, entry: SharedGenerationTaskStream) {
  let eventName = 'message'
  const dataLines: string[] = []
  block.split('\n').forEach(line => {
    if (!line || line.startsWith(':')) {
      dispatchToSubscribers(entry, handlers => handlers.onActivity?.())
      return
    }
    const separatorIndex = line.indexOf(':')
    const field = separatorIndex === -1 ? line : line.slice(0, separatorIndex)
    const value = separatorIndex === -1 ? '' : line.slice(separatorIndex + 1).replace(/^ /, '')
    if (field === 'event') eventName = value
    else if (field === 'data') dataLines.push(value)
  })

  if (eventName !== 'job.updated' || dataLines.length === 0) return
  try {
    const payload = JSON.parse(dataLines.join('\n')) as {task?: GenerationTask; job?: GenerationTask} & Partial<GenerationTask>
    const task = payload.task || payload.job || payload as GenerationTask
    if (task?.id) dispatchToSubscribers(entry, handlers => handlers.onTask(task))
  } catch (error) {
    dispatchToSubscribers(entry, handlers => handlers.onError?.(error))
  }
}

function clearHeartbeatTimer(entry: SharedGenerationTaskStream) {
  if (entry.heartbeatTimer) clearTimeout(entry.heartbeatTimer)
  entry.heartbeatTimer = undefined
}

function stopSharedStream(entry: SharedGenerationTaskStream, error?: unknown, invalid = false) {
  if (entry.stopped) return
  const subscribers = Array.from(entry.subscribers.values())
  entry.stopped = true
  if (entry.reconnectTimer) clearTimeout(entry.reconnectTimer)
  entry.reconnectTimer = undefined
  clearHeartbeatTimer(entry)
  entry.controller?.abort()
  entry.controller = null
  if (streamEntries.get(entry.principalKey) === entry) streamEntries.delete(entry.principalKey)
  if (error) subscribers.forEach(handlers => {
    if (invalid) handlers.onSessionInvalid?.()
    handlers.onError?.(error)
  })
  subscribers.forEach(handlers => handlers.onClose?.())
  entry.subscribers.clear()
}

function armHeartbeatTimeout(entry: SharedGenerationTaskStream) {
  clearHeartbeatTimer(entry)
  entry.heartbeatTimer = setTimeout(() => {
    if (!entry.stopped) entry.controller?.abort()
  }, GENERATION_STREAM_HEARTBEAT_TIMEOUT_MS)
}

function scheduleReconnect(entry: SharedGenerationTaskStream) {
  if (entry.stopped || entry.reconnectTimer || !entry.subscribers.size) return
  const delay = GENERATION_STREAM_RECONNECT_DELAYS[Math.min(entry.reconnectAttempt, GENERATION_STREAM_RECONNECT_DELAYS.length - 1)]
  entry.reconnectAttempt += 1
  entry.reconnectTimer = setTimeout(() => {
    entry.reconnectTimer = undefined
    if (!entry.stopped) void readGenerationTaskStream(entry)
  }, delay)
}

async function readGenerationTaskStream(entry: SharedGenerationTaskStream) {
  if (entry.stopped || !entry.subscribers.size) return
  if (getGenerationTaskSessionKey(entry.principal) !== entry.principalKey) {
    stopSharedStream(entry, createSessionChangedError())
    return
  }

  const controller = new AbortController()
  entry.controller = controller
  let abortRead: () => void = () => undefined
  const aborted = new Promise<never>((_, reject) => {
    abortRead = () => {
      const error = new Error('实时任务流连接已中止')
      error.name = 'AbortError'
      reject(error)
    }
    controller.signal.addEventListener('abort', abortRead, {once: true})
  })
  armHeartbeatTimeout(entry)
  try {
    const token = entry.principal === 'user' ? apiClient.getAuthToken() : null
    const response = await Promise.race([fetch(apiClient.getBaseURL() + '/generation-jobs/events', {
      headers: {
        Accept: 'text/event-stream',
        ...(token ? {Authorization: 'Bearer ' + token} : {}),
        ...generationGuestHeaders(entry.principal),
      },
      signal: controller.signal,
      credentials: 'include',
    }), aborted])
    if (getGenerationTaskSessionKey(entry.principal) !== entry.principalKey) {
      stopSharedStream(entry, createSessionChangedError())
      return
    }
    if (response.status === 401 || response.status === 403) {
      stopSharedStream(entry, new Error('登录状态已失效，请重新登录'), true)
      return
    }
    if (!response.ok || !response.body) throw new Error('实时任务流连接失败 (' + response.status + ')')

    entry.opened = true
    entry.reconnectAttempt = 0
    dispatchToSubscribers(entry, handlers => handlers.onOpen?.())
    armHeartbeatTimeout(entry)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (!entry.stopped) {
      const {done, value} = await Promise.race([reader.read(), aborted])
      if (done) break
      if (getGenerationTaskSessionKey(entry.principal) !== entry.principalKey) {
        stopSharedStream(entry, createSessionChangedError())
        return
      }
      armHeartbeatTimeout(entry)
      dispatchToSubscribers(entry, handlers => handlers.onActivity?.())
      buffer += decoder.decode(value, {stream: true}).replace(/\r\n/g, '\n')
      const blocks = buffer.split(/\n\n/)
      buffer = blocks.pop() || ''
      blocks.forEach(block => parseGenerationTaskEvent(block, entry))
    }
  } catch (error) {
    if (!entry.stopped && !(error instanceof Error && error.name === 'AbortError')) {
      dispatchToSubscribers(entry, handlers => handlers.onError?.(error))
    }
  } finally {
    controller.signal.removeEventListener('abort', abortRead)
    if (entry.controller === controller) entry.controller = null
    clearHeartbeatTimer(entry)
    if (!entry.stopped && entry.subscribers.size) {
      entry.opened = false
      dispatchToSubscribers(entry, handlers => handlers.onClose?.())
      scheduleReconnect(entry)
    }
  }
}

function getOrCreateSharedStream(principalKey: string, principal: GenerationTaskPrincipal) {
  const existing = streamEntries.get(principalKey)
  if (existing && !existing.stopped) return existing
  const entry: SharedGenerationTaskStream = {
    principalKey,
    principal,
    subscribers: new Map(),
    controller: null,
    reconnectAttempt: 0,
    stopped: false,
    opened: false,
  }
  streamEntries.set(principalKey, entry)
  return entry
}

export function subscribeGenerationTaskEvents(handlers: GenerationTaskStreamHandlers, principal: GenerationTaskPrincipal = defaultGenerationTaskPrincipal()): () => void {
  if (typeof fetch !== 'function' || typeof ReadableStream === 'undefined') {
    handlers.onError?.(new Error('当前运行环境不支持实时任务流'))
    handlers.onClose?.()
    return () => undefined
  }
  const principalKey = getGenerationTaskSessionKey(principal)
  const entry = getOrCreateSharedStream(principalKey, principal)
  const subscriberId = nextSubscriberId++
  entry.subscribers.set(subscriberId, handlers)
  if (!entry.controller && !entry.reconnectTimer && !entry.opened) void readGenerationTaskStream(entry)
  if (entry.opened) Promise.resolve().then(() => {
    if (!entry.stopped && entry.subscribers.has(subscriberId)) handlers.onOpen?.()
  })
  return () => {
    if (!entry.subscribers.delete(subscriberId)) return
    if (!entry.subscribers.size) stopSharedStream(entry)
  }
}

export function createGenerationRequestId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
    const value = Math.floor(Math.random() * 16)
    return (character === 'x' ? value : (value & 3) | 8).toString(16)
  })
}

function taskVersion(task: GenerationTask) {
  return task.version ?? task.result_revision ?? (Date.parse(task.updated_at) || 0)
}

function taskIsActive(task: GenerationTask) {
  return task.status === 'queued' || task.status === 'running'
}

function hasActiveConsumers(state: GenerationTaskSyncState) {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false
  if (!state.calibrated) return state.consumers.size > 0
  return Array.from(state.tasks.values()).some(task => taskIsActive(task)
    && Array.from(state.consumers.values()).some(options => (!options.taskId || options.taskId === task.id)
      && (options.isTaskActive?.(task) ?? true)))
}

function clearFallback(state: GenerationTaskSyncState) {
  if (state.fallbackTimer) clearTimeout(state.fallbackTimer)
  state.fallbackTimer = undefined
}

function notifyTaskSyncError(state: GenerationTaskSyncState, error: unknown) {
  if (state.stopped || state.principalKey !== getGenerationTaskSessionKey(state.principal)) return
  const candidate = error as {statusCode?: number; status?: number}
  if (candidate?.statusCode === 401 || candidate?.statusCode === 403 || candidate?.status === 401 || candidate?.status === 403) {
    invalidateTaskSync(state)
    return
  }
  state.consumers.forEach(options => options.onError?.(error))
}

function deliverTask(state: GenerationTaskSyncState, task: GenerationTask) {
  if (state.stopped || state.principalKey !== getGenerationTaskSessionKey(state.principal)) return
  const previous = state.tasks.get(task.id)
  if (previous && taskVersion(task) < taskVersion(previous)) return
  state.tasks.set(task.id, task)
  state.consumers.forEach(options => {
    if (!options.taskId || options.taskId === task.id) options.onTask(task)
  })
  if (!hasActiveConsumers(state)) clearFallback(state)
  else if (!state.streamHealthy) scheduleFallback(state)
}

function invalidateTaskSync(state: GenerationTaskSyncState) {
  if (state.stopped || state.sessionInvalid) return
  state.sessionInvalid = true
  state.unsubscribeStream()
  clearFallback(state)
  state.consumers.forEach(options => options.onSessionInvalid?.())
}

async function reconcileConsumers(state: GenerationTaskSyncState): Promise<GenerationTask[]> {
  if (state.reconcilePromise) return state.reconcilePromise
  const principalKey = state.principalKey
  const broadConsumer = Array.from(state.consumers.values()).some(options => !options.taskId)
  const taskIds = Array.from(new Set(Array.from(state.consumers.values()).flatMap(options => options.taskId ? [options.taskId] : [])))
  const request = (async () => {
    const tasks = broadConsumer ? await generationTasksApi.list(state.principal) : []
    const known = new Set(tasks.map(task => task.id))
    const missing = taskIds.filter(id => !known.has(id))
    const pinned = await Promise.all(missing.map(id => generationTasksApi.get(id, state.principal)))
    const allTasks = [...tasks, ...pinned]
    currentPrincipalOrThrow(principalKey, state.principal)
    if (!state.stopped && !state.sessionInvalid && taskSyncStates.get(state.principalKey) === state) {
      state.calibrated = true
      if (broadConsumer) {
        const ids = new Set(allTasks.map(task => task.id))
        state.tasks.forEach((_, id) => { if (!ids.has(id)) state.tasks.delete(id) })
      }
      allTasks.forEach(task => deliverTask(state, task))
      if (!hasActiveConsumers(state)) clearFallback(state)
    }
    return allTasks
  })()
  state.reconcilePromise = request
  try {
    return await request
  } finally {
    if (state.reconcilePromise === request) state.reconcilePromise = null
  }
}

function scheduleFallback(state: GenerationTaskSyncState) {
  clearFallback(state)
  if (state.stopped || state.sessionInvalid || state.streamHealthy || !state.consumers.size || !hasActiveConsumers(state)
    || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return
  state.fallbackTimer = setTimeout(() => {
    state.fallbackTimer = undefined
    if (state.stopped || state.sessionInvalid || state.streamHealthy || !hasActiveConsumers(state)
      || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return
    void reconcileConsumers(state).catch(error => notifyTaskSyncError(state, error)).finally(() => {
      if (state.stopped || state.sessionInvalid) return
      state.fallbackDelay = Math.min(state.fallbackDelay * 2, 60000)
      scheduleFallback(state)
    })
  }, state.fallbackDelay)
}

function onTaskSyncVisibilityChange(state: GenerationTaskSyncState) {
  if (state.stopped || state.sessionInvalid) return
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
    state.fallbackDelay = 15000
    connectTaskSyncStream(state)
    void reconcileConsumers(state).catch(error => notifyTaskSyncError(state, error))
      .finally(() => scheduleFallback(state))
  } else {
    state.unsubscribeStream()
    state.unsubscribeStream = () => undefined
    state.streamHealthy = false
    clearFallback(state)
  }
}

function onTaskSyncOnline(state: GenerationTaskSyncState) {
  if (state.stopped || state.sessionInvalid || state.streamHealthy) return
  onTaskSyncVisibilityChange(state)
}

function stopTaskSyncState(state: GenerationTaskSyncState) {
  if (state.stopped) return
  state.stopped = true
  clearFallback(state)
  state.unsubscribeStream()
  state.unsubscribePrincipal()
  state.unsubscribeLifecycle()
  state.consumers.clear()
  if (taskSyncStates.get(state.principalKey) === state) taskSyncStates.delete(state.principalKey)
}

function createTaskSyncState(principalKey: string, principal: GenerationTaskPrincipal): GenerationTaskSyncState {
  const state: GenerationTaskSyncState = {
    principalKey,
    principal,
    consumers: new Map(),
    tasks: new Map(),
    unsubscribeStream: () => undefined,
    unsubscribePrincipal: () => undefined,
    unsubscribeLifecycle: () => undefined,
    fallbackDelay: 15000,
    streamHealthy: false,
    stopped: false,
    sessionInvalid: false,
    reconcilePromise: null,
    calibrated: false,
  }
  state.unsubscribePrincipal = subscribeGenerationTaskSessionChanges(() => {
    if (getGenerationTaskSessionKey(state.principal) !== state.principalKey) {
      stopTaskSyncState(state)
    }
  })
  const visibilityChange = () => onTaskSyncVisibilityChange(state)
  const online = () => onTaskSyncOnline(state)
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', visibilityChange)
  if (typeof window !== 'undefined') window.addEventListener('online', online)
  state.unsubscribeLifecycle = () => {
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibilityChange)
    if (typeof window !== 'undefined') window.removeEventListener('online', online)
  }
  return state
}

function connectTaskSyncStream(state: GenerationTaskSyncState) {
  state.unsubscribeStream()
  state.unsubscribeStream = subscribeGenerationTaskEvents({
    onOpen: () => {
      if (state.stopped || state.principalKey !== getGenerationTaskSessionKey(state.principal)) return
      state.streamHealthy = true
      clearFallback(state)
      state.fallbackDelay = 15000
      void reconcileConsumers(state).catch(error => notifyTaskSyncError(state, error))
    },
    onTask: task => deliverTask(state, task),
    onActivity: () => {
      if (state.stopped) return
      state.streamHealthy = true
      clearFallback(state)
    },
    onError: error => {
      if (state.stopped) return
      state.streamHealthy = false
      notifyTaskSyncError(state, error)
      scheduleFallback(state)
    },
    onClose: () => {
      if (state.stopped) return
      state.streamHealthy = false
      scheduleFallback(state)
    },
    onSessionInvalid: () => invalidateTaskSync(state),
  }, state.principal)
}

export function retainGenerationTaskSync(options: GenerationTaskSyncOptions): () => void {
  const principal = options.principal ?? defaultGenerationTaskPrincipal()
  const principalKey = getGenerationTaskSessionKey(principal)
  let state = taskSyncStates.get(principalKey)
  if (!state || state.stopped) {
    state = createTaskSyncState(principalKey, principal)
    taskSyncStates.set(principalKey, state)
  }
  const id = nextSubscriberId++
  const firstConsumer = state.consumers.size === 0
  state.consumers.set(id, options)
  if (firstConsumer && (typeof document === 'undefined' || document.visibilityState !== 'hidden')) connectTaskSyncStream(state)
  if (state.sessionInvalid) options.onSessionInvalid?.()
  else void reconcileConsumers(state).catch(error => notifyTaskSyncError(state, error))
    .finally(() => scheduleFallback(state))
  return () => {
    if (!state.consumers.delete(id)) return
    if (!state.consumers.size) {
      stopTaskSyncState(state)
      return
    }
    if (!hasActiveConsumers(state)) clearFallback(state)
  }
}

export const retainGenerationTask = retainGenerationTaskSync

export function reconcileGenerationTasks(options: {taskId?: string; principal?: GenerationTaskPrincipal} = {}): Promise<GenerationTask[]> {
  const principal = options.principal ?? defaultGenerationTaskPrincipal()
  const principalKey = getGenerationTaskSessionKey(principal)
  const request = options.taskId
    ? generationTasksApi.get(options.taskId, principal).then(task => [task])
    : generationTasksApi.list(principal)
  return request.then(tasks => {
    currentPrincipalOrThrow(principalKey, principal)
    const state = taskSyncStates.get(principalKey)
    if (state && !state.stopped) tasks.forEach(task => deliverTask(state, task))
    return tasks
  })
}


export function resetGenerationTaskTransportForTests() {
  for (const entry of Array.from(streamEntries.values())) stopSharedStream(entry)
  streamEntries.clear()
  for (const state of Array.from(taskSyncStates.values())) stopTaskSyncState(state)
  taskSyncStates.clear()
  singleFlights.clear()
  guestToken = null
  userPrincipalEpoch += 1
  guestPrincipalEpoch += 1
}

export const generationTasksApi = {
  create: (input: GenerationTaskInput, principal: GenerationTaskPrincipal = defaultGenerationTaskPrincipal()) => singleFlight('create:' + input.request_id, () => apiClient.post<GenerationTask>(
    '/generation-jobs/', input,
    {header: {'X-Reffo-Completion-Schema': 'resume-completion-v4', ...generationGuestHeaders(principal)}, ...(principal === 'guest' ? {omitAuthToken: true} : {})},
  ), principal),
  issueGuestSession: (captchaToken?: string) => apiClient.post<GenerationGuestSession>(
    '/generation-jobs/guest-session', captchaToken ? {captcha_token: captchaToken} : {}, {omitAuthToken: true},
  ),
  list: (principal: GenerationTaskPrincipal = defaultGenerationTaskPrincipal()) => singleFlight('list', () => apiClient.get<GenerationTask[]>('/generation-jobs/', {header: generationGuestHeaders(principal), ...(principal === 'guest' ? {omitAuthToken: true} : {})}), principal),
  get: (id: string, principal: GenerationTaskPrincipal = defaultGenerationTaskPrincipal()) => singleFlight('get:' + id, () => apiClient.get<GenerationTask>(
    '/generation-jobs/' + encodeURIComponent(id), {header: generationGuestHeaders(principal), ...(principal === 'guest' ? {omitAuthToken: true} : {})},
  ), principal),
  result: (id: string, principal: GenerationTaskPrincipal = defaultGenerationTaskPrincipal()) => singleFlight('result:' + id, async () => {
    const response = await apiClient.get<{task: GenerationTask; history: ResumeHistoryApiRecord | null}>(
      '/generation-jobs/' + encodeURIComponent(id) + '/result', {header: generationGuestHeaders(principal), ...(principal === 'guest' ? {omitAuthToken: true} : {})},
    )
    return {task: response.task, history: response.history ? toResumeHistory(response.history) : null} as GenerationTaskResult
  }, principal),
  claim: (id: string) => singleFlight('claim:' + id, async () => {
    const response = await apiClient.post<{task: GenerationTask; history: ResumeHistoryApiRecord}>(
      '/generation-jobs/' + encodeURIComponent(id) + '/claim', {},
      {header: {'X-Reffo-Completion-Schema': 'resume-completion-v4', ...generationGuestHeaders('guest')}},
    )
    return {task: response.task, history: toResumeHistory(response.history)}
  }, 'guest'),
  action: (id: string, action: 'background' | 'read' | 'confirm' | 'retry' | 'cancel', principal: GenerationTaskPrincipal = defaultGenerationTaskPrincipal()) =>
    singleFlight('action:' + id + ':' + action, () => action === 'retry'
      ? apiClient.post<GenerationTask>('/generation-jobs/' + encodeURIComponent(id) + '/' + action, {}, {
        header: {'X-Reffo-Completion-Schema': 'resume-completion-v4', ...generationGuestHeaders(principal)},
        ...(principal === 'guest' ? {omitAuthToken: true} : {}),
      })
      : apiClient.post<GenerationTask>('/generation-jobs/' + encodeURIComponent(id) + '/' + action, {}, {
        header: generationGuestHeaders(principal),
        ...(principal === 'guest' ? {omitAuthToken: true} : {}),
      }),principal),
}
