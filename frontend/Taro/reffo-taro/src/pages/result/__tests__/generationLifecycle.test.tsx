import {act, renderHook, waitFor} from '@testing-library/react'
import {useDidHide, useDidShow} from '@tarojs/taro'
import {useAuthStore} from '@/store/authStore'
import {useHistoryStore} from '@/store/historyStore'
import {useBackgroundGenerationStore} from '@/store/backgroundGenerationStore'
import {useResumeWorkspaceStore} from '@/store/resumeWorkspaceStore'
import {generationTasksApi, retainGenerationTaskSync, type GenerationTask} from '@/services/backgroundGeneration'
import {clearGuestGenerationSession} from '@/services/guestGenerationSession'
import {savePendingLandingHistory} from '@/utils/pending-landing-data'
import {getLatestResultSession, saveLatestResultSession, type LatestResultSession} from '@/utils/result-session'
import type {ProcessResult, ResumeHistory} from '@/types'
import {usePageModel} from '../usePageModel'

let mockAccount = 'anonymous'
let mockToken: string | null = 'ticket'
let mockPrincipal: 'guest' | 'user' = 'guest'
let mockRouteJobId: string | null = '11111111-1111-4111-8111-111111111111'
const mockNavigate = jest.fn()
const mockReset = jest.fn()
const mockJobId = '11111111-1111-4111-8111-111111111111'

jest.mock('@/shared/routing', () => ({
  usePageRoute: () => ({params: {}, path: '/pages/result/index', readBoolean: () => false,
    readString: (key: string) => key === 'jobId' ? mockRouteJobId : key === 'taskPrincipal' ? mockPrincipal : null}),
  useRouteTransition: () => ({navigate: mockNavigate, reset: mockReset, replace: jest.fn()}),
  routePaths: {home: '/pages/index/index', complete: '/pages/complete/index', create: '/pages/create/index'},
  appendRouteParams: (path: string) => path,
}))
jest.mock('@/services/backgroundGeneration', () => ({
  generationTasksApi: {result: jest.fn(), get: jest.fn(), claim: jest.fn(), action: jest.fn()},
  getGenerationGuestToken: () => mockToken,
  getGenerationTaskSessionKey: (principal = 'user') => principal + ':' + mockAccount + (principal === 'guest' ? ':' + mockToken : ''),
  retainGenerationTaskSync: jest.fn(() => jest.fn()),
}))
jest.mock('@/services/guestGenerationSession', () => ({
  clearGuestGenerationSession: jest.fn(() => {mockToken = null}),
}))
jest.mock('@/utils/result-session', () => ({
  getLatestResultSession: jest.fn(), saveLatestResultSession: jest.fn(), getResultSessionStorageKey: () => 'lifecycle:' + mockAccount,
}))
jest.mock('@/services/runtime-config', () => ({
  getPublicRuntimeConfig: jest.fn(async () => ({appEnv: 'prod', authRequired: true})),
  isLocalRuntimeEnvironment: jest.fn(async () => false),
}))
jest.mock('@/services/resume', () => ({resumeApi: {matchResume: jest.fn(), generateOptimizedResume: jest.fn(), generateInterviewSuggestions: jest.fn()}}))
jest.mock('@/utils/feedback', () => ({feedback: {message: jest.fn(), error: jest.fn(), success: jest.fn()}}))
jest.mock('@/utils/pending-landing-data', () => ({savePendingLandingHistory: jest.fn(async (history: {id: string}) => history.id)}))

const output: ProcessResult = {
  analysis: {quality_score: 80, strengths: [], weaknesses: [], suggestions: [], capability_summary: '',
    structured_resume: {personal_info: {name: '候选人'}, education: [], experience: [], projects: [], skills: {hard_skills: [], soft_skills: []}}},
  matching: {match_score: 80, hard_requirements_match: [], skill_match: {matched_skills: [], missing_skills: [], match_percentage: 80},
    experience_match: {years_required: 0, years_actual: 0, relevant_experience: [], match_percentage: 80}, optimization_suggestions: []},
  optimized: {optimized_resume: '# 可信正文', changes_summary: [], improvement_score: 0},
  interview: {questions: [], story_recommendations: [], follow_up_questions: []},
}
const progress = {analysis: 'done', matching: 'done', optimized: 'done', interview: 'generating'} as const
function task(owned = false): GenerationTask {
  return {id: mockJobId, status: owned ? 'completed' : 'running', stage: 'interview', substage: 'interview',
    version: owned ? 4 : 3, result_revision: owned ? 4 : 3, resume_ready: true, progress, background: true,
    history_id: owned ? 'JD-' + mockJobId : null, read_at: '2026-11-25', confirmed_at: null,
    company: '公司', position: '岗位', location: '', score: 80, error: null, created_at: '2026-11-25', updated_at: '2026-11-25'}
}
function history(owned = false): ResumeHistory {
  return {id: (owned ? 'JD-' : 'GUEST-') + mockJobId, name: '候选人', company: '公司', position: '岗位',
    createdAt: '2026-11-25', qualityScore: 80, matchScore: 80, tags: [], resumeContent: '# 源简历', jdContent: '岗位',
    optimizedContent: output.optimized.optimized_resume, processResult: output, progress}
}
function initial(principal: 'guest' | 'user' = 'guest'): LatestResultSession {
  return {result: output, context: {company: '公司', position: '岗位', resumeContent: '# 源简历', jdContent: '岗位'},
    generationJobId: mockJobId, generationPrincipal: principal, progress}
}
function login(id: string) {
  mockAccount = id
  useAuthStore.setState({session: {accessToken: 'token-' + id, user: {id}}})
}

beforeEach(() => {
  jest.clearAllMocks()
  mockAccount = 'anonymous'; mockToken = 'ticket'; mockPrincipal = 'guest'; mockRouteJobId = mockJobId
  useAuthStore.setState({session: null})
  useHistoryStore.getState().reset()
  useBackgroundGenerationStore.getState().reset()
  useResumeWorkspaceStore.getState().reset()
  jest.mocked(saveLatestResultSession).mockResolvedValue(undefined)
  jest.mocked(getLatestResultSession).mockResolvedValue(initial())
  jest.mocked(retainGenerationTaskSync).mockImplementation(() => jest.fn())
  jest.mocked(generationTasksApi.result).mockImplementation(async (_id, principal) => ({task: task(principal === 'user'), history: history(principal === 'user')}))
  jest.mocked(generationTasksApi.claim).mockResolvedValue({task: task(true), history: history(true)})
  jest.mocked(generationTasksApi.action).mockImplementation(async () => task(true))
})
afterEach(() => {jest.restoreAllMocks()})

test('Create handoff renders matching before the Result page network request completes', async () => {
  mockPrincipal = 'user'
  mockToken = null
  const handoff = {...initial('user'), result: {...output, optimized: {...output.optimized, optimized_resume: ''}},
    progress: {analysis: 'done', matching: 'done', optimized: 'generating', interview: 'pending'} as const}
  jest.mocked(getLatestResultSession).mockResolvedValue(handoff)
  jest.mocked(generationTasksApi.result).mockImplementation(() => new Promise(() => undefined))
  const hook = renderHook(() => usePageModel())
  await waitFor(() => expect(hook.result.current.loading).toBe(false))
  expect(hook.result.current.result?.matching.match_score).toBe(output.matching.match_score)
  expect(hook.result.current.progress.optimized).toBe('generating')
  expect(generationTasksApi.result).toHaveBeenCalledTimes(1)
})

test.each(['different-job', 'different-principal', 'matching-pending'] as const)('ignores a cached handoff with %s', async mismatch => {
  mockPrincipal = 'user'
  mockToken = null
  const handoff = initial('user')
  if (mismatch === 'different-job') handoff.generationJobId = 'another-job'
  if (mismatch === 'different-principal') handoff.generationPrincipal = 'guest'
  if (mismatch === 'matching-pending') handoff.progress = {...progress, matching: 'pending'}
  jest.mocked(getLatestResultSession).mockResolvedValue(handoff)
  jest.mocked(generationTasksApi.result).mockImplementation(() => new Promise(() => undefined))
  const hook = renderHook(() => usePageModel())
  await act(async () => {await Promise.resolve()})
  expect(hook.result.current.loading).toBe(true)
  expect(hook.result.current.result).toBeNull()
})

test('a delayed local handoff cannot replace the newer HTTP snapshot', async () => {
  mockPrincipal = 'user'
  mockToken = null
  let finishHandoff!: (value: LatestResultSession) => void
  jest.mocked(getLatestResultSession).mockImplementation(() => new Promise(resolve => {finishHandoff = resolve}))
  const hook = renderHook(() => usePageModel())
  await waitFor(() => expect(hook.result.current.loading).toBe(false))
  const stale = initial('user')
  stale.result = {...output, matching: {...output.matching, match_score: 1}}
  await act(async () => {finishHandoff(stale)})
  expect(hook.result.current.result?.matching.match_score).toBe(output.matching.match_score)
})

test('mount followed by Taro didShow renders the first match-ready HTTP response without another event', async () => {
  jest.mocked(getLatestResultSession).mockResolvedValue(null)
  mockPrincipal = 'user'
  mockToken = null
  const matchingProgress = {analysis: 'done', matching: 'done', optimized: 'generating', interview: 'pending'} as const
  const matchingTask: GenerationTask = {...task(false), status: 'running', stage: 'optimized', substage: 'generation',
    version: 11, result_revision: 2, resume_ready: false, progress: matchingProgress}
  const matchingHistory: ResumeHistory = {...history(false), id: 'JOB-' + mockJobId, optimizedContent: '',
    progress: matchingProgress, processResult: {...output, optimized: {...output.optimized, optimized_resume: ''}}}
  let finishResult!: (value: {task: GenerationTask; history: ResumeHistory}) => void
  const firstResult = new Promise<{task: GenerationTask; history: ResumeHistory}>(resolve => {finishResult = resolve})
  jest.mocked(generationTasksApi.result).mockReturnValue(firstResult)
  let notifyTask!: (value: GenerationTask) => void
  jest.mocked(retainGenerationTaskSync).mockImplementation(options => {notifyTask = options.onTask; return jest.fn()})
  const hook = renderHook(() => usePageModel())
  expect(hook.result.current.loading).toBe(true)
  expect(generationTasksApi.result).toHaveBeenCalledTimes(1)
  act(() => notifyTask({...matchingTask, version: 13}))
  const show = jest.mocked(useDidShow).mock.calls.at(-1)?.[0]
  expect(show).toBeDefined()
  await act(async () => {show?.(); finishResult({task: matchingTask, history: matchingHistory}); await firstResult})
  expect(hook.result.current.loading).toBe(false)
  expect(hook.result.current.result?.matching.match_score).toBe(output.matching.match_score)
  expect(hook.result.current.progress).toEqual(matchingProgress)
  expect(generationTasksApi.result).toHaveBeenCalledTimes(1)
  act(() => notifyTask({...matchingTask, version: 15, status: 'failed',
    progress: {...matchingProgress, optimized: 'failed'},
    failure: {code: 'V5_SUPPORTED_WRITING_BLOCKED', stage: 'optimized', retryable: false}}))
  expect(hook.result.current.loading).toBe(false)
  expect(hook.result.current.result?.matching.match_score).toBe(output.matching.match_score)
  expect(hook.result.current.progress.optimized).toBe('failed')
  expect(generationTasksApi.result).toHaveBeenCalledTimes(1)
})

test('hide then show replaces the stale in-flight result without accepting hidden-page responses', async () => {
  jest.mocked(getLatestResultSession).mockResolvedValue(null)
  mockPrincipal = 'user'
  mockToken = null
  let resolveOld!: (value: {task: GenerationTask; history: ResumeHistory}) => void
  let resolveNew!: (value: {task: GenerationTask; history: ResumeHistory}) => void
  const oldResult = new Promise<{task: GenerationTask; history: ResumeHistory}>(resolve => {resolveOld = resolve})
  const newResult = new Promise<{task: GenerationTask; history: ResumeHistory}>(resolve => {resolveNew = resolve})
  jest.mocked(generationTasksApi.result).mockReturnValueOnce(oldResult).mockReturnValueOnce(newResult)
  const hook = renderHook(() => usePageModel())
  act(() => jest.mocked(useDidHide).mock.calls.at(-1)?.[0]?.())
  act(() => jest.mocked(useDidShow).mock.calls.at(-1)?.[0]?.())
  expect(generationTasksApi.result).toHaveBeenCalledTimes(2)
  await act(async () => {resolveOld({task: task(false), history: history(false)}); await oldResult})
  expect(hook.result.current.loading).toBe(true)
  await act(async () => {resolveNew({task: task(false), history: history(false)}); await newResult})
  expect(hook.result.current.loading).toBe(false)
  expect(hook.result.current.result?.matching.match_score).toBe(output.matching.match_score)
})

test('guest login claims the authoritative history and confirms with user credentials', async () => {
  const hook = renderHook(() => usePageModel({initialSession: initial()}))
  await waitFor(() => expect(generationTasksApi.result).toHaveBeenCalledWith(mockJobId, 'guest'))
  await act(async () => {login('owner-a')})
  await act(async () => {await hook.result.current.handleComplete()})
  expect(generationTasksApi.claim).toHaveBeenCalledWith(mockJobId)
  expect(clearGuestGenerationSession).toHaveBeenCalledTimes(1)
  expect(saveLatestResultSession).toHaveBeenCalledWith(expect.objectContaining({
    generationPrincipal: 'user', originHistoryId: history(true).id,
  }), 'lifecycle:owner-a')
  expect(retainGenerationTaskSync).toHaveBeenLastCalledWith(expect.objectContaining({principal: 'user'}))
  expect(generationTasksApi.action).toHaveBeenCalledWith(mockJobId, 'confirm', 'user')
  expect(mockNavigate).toHaveBeenCalledWith('/pages/complete/index')
})

test('未登录 Landing guest 完成时写入本地待同步，不要求登录认领', async () => {
  const hook = renderHook(() => usePageModel({enteredFromLanding: true, initialSession: initial()}))
  await waitFor(() => expect(generationTasksApi.result).toHaveBeenCalledWith(mockJobId, 'guest'))

  await act(async () => {await hook.result.current.handleComplete()})

  expect(generationTasksApi.claim).not.toHaveBeenCalled()
  expect(jest.mocked(savePendingLandingHistory)).toHaveBeenCalledTimes(1)
  expect(generationTasksApi.action).toHaveBeenCalledWith(mockJobId, 'confirm', 'guest')
  expect(mockNavigate).toHaveBeenCalledWith('/pages/complete/index')
})

test('an account switch rejects a late guest claim response without adopting history', async () => {
  login('owner-a')
  let resolveClaim!: (value: {task: GenerationTask; history: ResumeHistory}) => void
  jest.mocked(generationTasksApi.claim).mockImplementation(() => new Promise(resolve => {resolveClaim = resolve}))
  const accept = jest.spyOn(useHistoryStore.getState(), 'acceptHistory')
  const hook = renderHook(() => usePageModel({initialSession: initial()}))
  await waitFor(() => expect(generationTasksApi.result).toHaveBeenCalled())
  let pending!: ReturnType<typeof hook.result.current.handleSave>
  act(() => {pending = hook.result.current.handleSave()})
  await waitFor(() => expect(generationTasksApi.claim).toHaveBeenCalledTimes(1))
  await act(async () => {login('owner-b')})
  await act(async () => {resolveClaim({task: task(true), history: history(true)}); await pending})
  expect(accept).not.toHaveBeenCalled()
  expect(clearGuestGenerationSession).not.toHaveBeenCalled()
  expect(hook.result.current.saved).toBe(false)
  expect(saveLatestResultSession).not.toHaveBeenCalledWith(expect.objectContaining({
    generationPrincipal: 'user', originHistoryId: history(true).id,
  }), 'lifecycle:owner-b')
})

test('switching a user-owned page clears the prior account result and never turns it into a guest job', async () => {
  mockPrincipal = 'user'
  login('owner-a')
  const hook = renderHook(() => usePageModel({initialSession: initial('user')}))
  await waitFor(() => expect(generationTasksApi.result).toHaveBeenCalledWith(mockJobId, 'user'))
  jest.mocked(generationTasksApi.result).mockClear()
  await act(async () => {login('owner-b')})
  expect(hook.result.current.result).toBeNull()
  expect(mockReset).toHaveBeenCalledWith('/pages/index/index')
  expect(generationTasksApi.result).not.toHaveBeenCalledWith(mockJobId, 'guest')
})

test('a saving failure keeps the resume usable and retries the same durable job', async () => {
  mockPrincipal = 'user'
  login('owner-a')
  const failed: GenerationTask = {...task(false), status: 'failed', stage: 'saving', substage: 'saving',
    failure: {code: 'RESUME_VERSION_CONFLICT', stage: 'saving'},
  }
  jest.mocked(generationTasksApi.result).mockResolvedValue({task: failed, history: history(false)})
  const hook = renderHook(() => usePageModel({initialSession: initial('user')}))
  await waitFor(() => expect(hook.result.current.completionSaveStatus).toBe('failed'))
  expect(hook.result.current.progress.interview).toBe('generating')
  expect(hook.result.current.result?.optimized.optimized_resume).toBe('# 可信正文')
  const queued: GenerationTask = {...task(false), status: 'queued', stage: 'saving', version: 5}
  jest.mocked(generationTasksApi.action).mockResolvedValue(queued)
  jest.mocked(generationTasksApi.result).mockResolvedValue({task: queued, history: history(false)})
  await act(async () => {await hook.result.current.retryCompletionSave?.()})
  expect(generationTasksApi.action).toHaveBeenCalledWith(mockJobId, 'retry', 'user')
  expect(hook.result.current.completionSaveStatus).toBe('idle')
})

test('a restored guest job adopts the persisted principal before subscribing', async () => {
  mockPrincipal = 'user'
  mockRouteJobId = null
  const hook = renderHook(() => usePageModel())
  await waitFor(() => expect(retainGenerationTaskSync).toHaveBeenCalledWith(expect.objectContaining({principal: 'guest'})))
  expect(hook.result.current.result?.optimized.optimized_resume).toBe('# 可信正文')
})
