import {ReadableStream} from 'node:stream/web'
import {TextDecoder, TextEncoder} from 'node:util'
import {
  generationTasksApi,
  getGenerationTaskSessionKey,
  resetGenerationTaskTransportForTests,
  setGenerationGuestToken,
  subscribeGenerationTaskEvents,
  retainGenerationTaskSync,
  type GenerationTask,
} from '../backgroundGeneration'
import {apiClient} from '../api'

function task(overrides: Partial<GenerationTask> = {}): GenerationTask {
  return {
    id: 'task-1', status: 'running', stage: 'matching', substage: 'matching',
    progress: {analysis: 'done', matching: 'done', optimized: 'pending', interview: 'pending'},
    result_revision: 1, version: 2,
    resume_ready: true, interview_failure: null, background: true, read_at: null,
    confirmed_at: null, history_id: null, company: '公司', position: '岗位',
    location: '', score: null, error: null, created_at: '2026-11-25T00:00:00Z',
    updated_at: '2026-11-25T00:00:01Z', ...overrides,
  }
}
function closedResponse() {
  return {ok: true, status: 200, body: new ReadableStream({start(controller) {controller.close()}})}
}
beforeEach(() => { resetGenerationTaskTransportForTests(); apiClient.setAuthToken(null) })
afterEach(() => { resetGenerationTaskTransportForTests(); jest.useRealTimers(); jest.restoreAllMocks() })

test('create carries the landing preset and resume-completion contract', async () => {
  const input = {request_id: 'request-1', resume_markdown: '# Candidate', company: '公司', position: '岗位', location: '', landing: true, preset_jd_id: 'software'}
  const post = jest.spyOn(apiClient, 'post').mockResolvedValue(task())
  await generationTasksApi.create(input, 'user')
  expect(post).toHaveBeenCalledWith('/generation-jobs/', input, {header: {'X-Reffo-Completion-Schema': 'resume-completion-v4'}})
})

test('guest token is memory-only and excluded from authenticated user calls', async () => {
  apiClient.setAuthToken('user-token')
  setGenerationGuestToken('guest-token')
  const post = jest.spyOn(apiClient, 'post').mockResolvedValue(task())
  await generationTasksApi.create({request_id: 'request-2', resume_markdown: '# Candidate', company: '公司', position: '岗位', location: ''}, 'user')
  expect(post).toHaveBeenCalledWith('/generation-jobs/', expect.any(Object), {header: {
    'X-Reffo-Completion-Schema': 'resume-completion-v4',
  }})
  expect(apiClient.getAuthToken()).toBe('user-token')
  expect(getGenerationTaskSessionKey('user')).toContain('|user:user-token')
  expect(getGenerationTaskSessionKey('guest')).toContain('|guest:guest-token|claim-user:user-token')
  expect(getGenerationTaskSessionKey('guest')).not.toBe(getGenerationTaskSessionKey('user'))
})

test('guest-session accepts an optional captcha token without forwarding signed-in bearer', async () => {
  apiClient.setAuthToken('signed-in-user-token')
  const post = jest.spyOn(apiClient, 'post').mockResolvedValue({token: 'guest', expires_at: '2026-11-26T00:00:00Z'})
  await generationTasksApi.issueGuestSession('challenge')
  expect(post).toHaveBeenCalledWith('/generation-jobs/guest-session', {captcha_token: 'challenge'}, {omitAuthToken: true})
})

test('anonymous user and guest scopes never share request flights', async () => {
  setGenerationGuestToken('guest-ticket')
  expect(getGenerationTaskSessionKey('user')).not.toBe(getGenerationTaskSessionKey('guest'))
  const get = jest.spyOn(apiClient, 'get').mockResolvedValue(task())
  await Promise.all([generationTasksApi.get('task-1', 'user'), generationTasksApi.get('task-1', 'guest')])
  expect(get).toHaveBeenCalledTimes(2)
  expect(get).toHaveBeenCalledWith('/generation-jobs/task-1', {header: {}})
  expect(get).toHaveBeenCalledWith('/generation-jobs/task-1', {
    header: {'X-Reffo-Guest-Token': 'guest-ticket'}, omitAuthToken: true,
  })
})

test('account switches reject late user responses without losing claim capability', async () => {
  apiClient.setAuthToken('account-a')
  setGenerationGuestToken('claim-ticket')
  let resolveGet!: (value: GenerationTask) => void
  jest.spyOn(apiClient, 'get').mockImplementation(() => new Promise<GenerationTask>(resolve => {resolveGet = resolve}) as Promise<never>)
  const pending = generationTasksApi.get('task-1', 'user')
  const rejected = expect(pending).rejects.toThrow('生成任务会话已切换')
  apiClient.setAuthToken('account-b')
  resolveGet(task())
  await rejected
  expect(getGenerationTaskSessionKey('guest')).toContain('|guest:claim-ticket|claim-user:account-b')
})

test('returning to the original account still discards its old response', async () => {
  apiClient.setAuthToken('a')
  let resolveGet!: (value: GenerationTask) => void
  jest.spyOn(apiClient, 'get').mockImplementation(() => new Promise<GenerationTask>(resolve => {resolveGet = resolve}) as Promise<never>)
  const pending = generationTasksApi.get('task-1', 'user')
  const rejected = expect(pending).rejects.toThrow('生成任务会话已切换')
  apiClient.setAuthToken('b')
  apiClient.setAuthToken('a')
  resolveGet(task())
  await rejected
})

test('guest token rotation does not invalidate an independent user request', async () => {
  apiClient.setAuthToken('owner')
  setGenerationGuestToken('first-ticket')
  let resolveGet!: (value: GenerationTask) => void
  jest.spyOn(apiClient, 'get').mockImplementation(() => new Promise<GenerationTask>(resolve => {resolveGet = resolve}) as Promise<never>)
  const pending = generationTasksApi.get('task-1', 'user')
  setGenerationGuestToken('next-ticket')
  resolveGet(task())
  await expect(pending).resolves.toEqual(task())
})

test('same-principal get requests for the same id use single-flight', async () => {
  let resolveGet: ((value: GenerationTask) => void) | undefined
  const get = jest.spyOn(apiClient, 'get').mockImplementation(() => new Promise<GenerationTask>(resolve => {resolveGet = resolve}) as Promise<never>)
  const first = generationTasksApi.get('task-1')
  const second = generationTasksApi.get('task-1')
  expect(get).toHaveBeenCalledTimes(1)
  resolveGet?.(task())
  await expect(Promise.all([first, second])).resolves.toEqual([task(), task()])
})

test('result maps API history to ResumeHistory and is single-flight', async () => {
  const historyRecord = {id: 'GUEST-task-1', position: '岗位', company: '公司', name: '', created_at: '2026-11-25', updated_at: '2026-11-25', quality_score: 0, match_score: null, tags: [], resume_content: '简历', jd_content: 'JD', optimized_content: '', process_result: null}
  const get = jest.spyOn(apiClient, 'get').mockResolvedValue({task: task(), history: historyRecord})
  const [first, second] = await Promise.all([generationTasksApi.result('task-1'), generationTasksApi.result('task-1')])
  expect(get).toHaveBeenCalledTimes(1)
  expect(first).toEqual(second)
  expect(first.history).toMatchObject({id: 'GUEST-task-1', resumeContent: '简历'})
})

test('claim converts its authoritative API record with both credentials intact', async () => {
  apiClient.setAuthToken('claim-owner')
  setGenerationGuestToken('claim-ticket')
  const historyRecord = {id: 'claimed', position: '岗位', company: '公司', name: '', created_at: '2026-11-25', updated_at: '2026-11-25', quality_score: 80, match_score: null, tags: [], resume_content: '简历', jd_content: 'JD', optimized_content: '# 简历'}
  const post = jest.spyOn(apiClient, 'post').mockResolvedValue({task: task({history_id: 'claimed'}), history: historyRecord})
  const claimed = await generationTasksApi.claim('task-1')
  expect(post).toHaveBeenCalledWith('/generation-jobs/task-1/claim', {}, {header: {
    'X-Reffo-Completion-Schema': 'resume-completion-v4', 'X-Reffo-Guest-Token': 'claim-ticket',
  }})
  expect(apiClient.getAuthToken()).toBe('claim-owner')
  expect(claimed.history).toMatchObject({id: 'claimed', resumeContent: '简历'})
})

describe('shared task event stream', () => {
  test('guest and user sync consumers coexist without releasing each other', async () => {
    jest.useFakeTimers()
    Object.assign(globalThis, {ReadableStream, TextDecoder, TextEncoder})
    apiClient.setAuthToken('owner-token')
    setGenerationGuestToken('ticket')
    jest.spyOn(apiClient, 'get').mockResolvedValue(task())
    const controllers = new Map<string, ReadableStreamDefaultController<Uint8Array>>()
    const originalFetch = globalThis.fetch
    const fetchMock = jest.fn(async (_url: string, options?: RequestInit) => {
      const headers = options?.headers as Record<string, string>
      const scope = headers['X-Reffo-Guest-Token'] ? 'guest' : 'user'
      return {ok: true, status: 200, body: new ReadableStream<Uint8Array>({start(controller) {controllers.set(scope, controller)}})}
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const onUserA = jest.fn(), onUserB = jest.fn(), onGuest = jest.fn()
    const releaseUserA = retainGenerationTaskSync({principal: 'user', taskId: 'task-1', onTask: onUserA})
    const releaseGuest = retainGenerationTaskSync({principal: 'guest', taskId: 'task-1', onTask: onGuest})
    const releaseUserB = retainGenerationTaskSync({principal: 'user', taskId: 'task-1', onTask: onUserB})
    const emit = (scope: string, value: GenerationTask) => controllers.get(scope)?.enqueue(
      new TextEncoder().encode('event: job.updated\ndata: ' + JSON.stringify(value) + '\n\n'),
    )
    try {
      await jest.advanceTimersByTimeAsync(0)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      onUserA.mockClear(); onUserB.mockClear(); onGuest.mockClear()
      const userTask = task({version: 3, company: 'user-owned'})
      const guestTask = task({version: 3, company: 'guest-owned'})
      emit('user', userTask); emit('guest', guestTask)
      await jest.advanceTimersByTimeAsync(0)
      expect(onUserA).toHaveBeenLastCalledWith(userTask)
      expect(onUserB).toHaveBeenLastCalledWith(userTask)
      expect(onGuest).toHaveBeenLastCalledWith(guestTask)
      expect(onUserA).not.toHaveBeenCalledWith(guestTask)
      releaseGuest()
      onUserA.mockClear(); onUserB.mockClear()
      emit('user', task({version: 2, company: 'stale'}))
      emit('user', task({version: 4, company: 'still-active'}))
      await jest.advanceTimersByTimeAsync(0)
      expect(onUserA).toHaveBeenCalledTimes(1)
      expect(onUserB).toHaveBeenCalledTimes(1)
      expect(onUserB).toHaveBeenLastCalledWith(expect.objectContaining({company: 'still-active'}))
    } finally {
      releaseUserA(); releaseUserB(); releaseGuest()
      globalThis.fetch = originalFetch
    }
  })

  test('shares one SSE connection and dispatches to every subscriber', async () => {
    Object.assign(globalThis, {ReadableStream, TextDecoder, TextEncoder})
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined
    const stream = new ReadableStream<Uint8Array>({start(value) {controller = value}})
    const originalFetch = globalThis.fetch
    const fetchMock = jest.fn(async () => ({ok: true, status: 200, body: stream}))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const onTaskA = jest.fn(), onTaskB = jest.fn()
    const releaseA = subscribeGenerationTaskEvents({onTask: onTaskA})
    const releaseB = subscribeGenerationTaskEvents({onTask: onTaskB})
    await Promise.resolve()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    controller?.enqueue(new TextEncoder().encode('event: job.updated\ndata: ' + JSON.stringify(task()) + '\n\n'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(onTaskA).toHaveBeenCalledWith(task())
    expect(onTaskB).toHaveBeenCalledWith(task())
    releaseA(); releaseB()
    globalThis.fetch = originalFetch
  })

  test('user principal ignores a stale guest token, while guest SSE retains explicit claim capability', async () => {
    Object.assign(globalThis, {ReadableStream, TextDecoder, TextEncoder})
    apiClient.setAuthToken('bearer')
    setGenerationGuestToken('guest-1')
    let oldController: ReadableStreamDefaultController<Uint8Array> | undefined
    const originalFetch = globalThis.fetch
    const fetchMock = jest.fn(async (_url: string | URL | Request, _init?: RequestInit) => ({ok: true, status: 200, body: new ReadableStream<Uint8Array>({start(c) {oldController = c}})}))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const onTask = jest.fn()
    const release = subscribeGenerationTaskEvents({onTask}, 'user')
    await Promise.resolve()
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({Accept: 'text/event-stream', Authorization: 'Bearer bearer'})
    setGenerationGuestToken('guest-2')
    oldController?.enqueue(new TextEncoder().encode('event: job.updated\ndata: ' + JSON.stringify(task()) + '\n\n'))
    await Promise.resolve()
    expect(onTask).not.toHaveBeenCalled()
    release()

    let guestController: ReadableStreamDefaultController<Uint8Array> | undefined
    const guestFetch = jest.fn(async (_url: string | URL | Request, _init?: RequestInit) => ({ok: true, status: 200, body: new ReadableStream<Uint8Array>({start(c) {guestController = c}})}))
    globalThis.fetch = guestFetch as unknown as typeof fetch
    const guestRelease = subscribeGenerationTaskEvents({onTask}, 'guest')
    await Promise.resolve()
    expect(guestFetch.mock.calls[0][1]?.headers).toEqual({Accept: 'text/event-stream', 'X-Reffo-Guest-Token': 'guest-2'})
    guestRelease()
    globalThis.fetch = originalFetch
  })

  test('401 and 403 stop reconnecting and notify invalid session once', async () => {
    jest.useFakeTimers()
    Object.assign(globalThis, {ReadableStream, TextDecoder, TextEncoder})
    const originalFetch = globalThis.fetch
    const fetchMock = jest.fn(async () => ({ok: false, status: 401, body: null}))
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const onSessionInvalid = jest.fn(), onError = jest.fn()
    const release = subscribeGenerationTaskEvents({onTask: jest.fn(), onError, onSessionInvalid})
    await jest.advanceTimersByTimeAsync(0)
    await jest.advanceTimersByTimeAsync(120000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(onSessionInvalid).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledTimes(1)
    release()
    globalThis.fetch = originalFetch
  })

  test('45 seconds without activity aborts and reconnects with backoff', async () => {
    jest.useFakeTimers()
    Object.assign(globalThis, {ReadableStream, TextDecoder, TextEncoder})
    const originalFetch = globalThis.fetch
    const fetchMock = jest.fn()
      .mockImplementationOnce(async () => ({ok: true, status: 200, body: new ReadableStream<Uint8Array>({start() {}})}))
      .mockImplementationOnce(async () => closedResponse())
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const release = subscribeGenerationTaskEvents({onTask: jest.fn()})
    await jest.advanceTimersByTimeAsync(0)
    await jest.advanceTimersByTimeAsync(45000)
    await jest.advanceTimersByTimeAsync(2000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    release()
    globalThis.fetch = originalFetch
  })
})
