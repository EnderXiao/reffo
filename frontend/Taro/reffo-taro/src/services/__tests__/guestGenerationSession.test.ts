import {apiClient} from '../api'
import {generationTasksApi, getGenerationGuestToken, resetGenerationTaskTransportForTests} from '../backgroundGeneration'
import {clearGuestGenerationSession, ensureGuestGenerationSession} from '../guestGenerationSession'
import {getPublicRuntimeConfig} from '../runtime-config'

jest.mock('../runtime-config', () => ({getPublicRuntimeConfig: jest.fn()}))

beforeEach(() => {
  clearGuestGenerationSession()
  resetGenerationTaskTransportForTests()
  ;(getPublicRuntimeConfig as jest.Mock).mockResolvedValue({guestGeneration: {enabled: true}})
})
afterEach(() => {
  clearGuestGenerationSession()
  resetGenerationTaskTransportForTests()
  jest.restoreAllMocks()
})

function ticket(token = 'ticket') {
  return {token, expires_at: new Date(Date.now() + 3_600_000).toISOString()}
}

test('concurrent issuance is single-flight and a cached ticket survives sign-in for claim', async () => {
  const issue = jest.spyOn(generationTasksApi, 'issueGuestSession').mockResolvedValue(ticket())
  await Promise.all([ensureGuestGenerationSession(), ensureGuestGenerationSession()])
  expect(issue).toHaveBeenCalledTimes(1)
  expect(getGenerationGuestToken()).toBe('ticket')
  apiClient.setAuthToken('signed-in-owner')
  await ensureGuestGenerationSession()
  expect(issue).toHaveBeenCalledTimes(1)
  expect(getGenerationGuestToken()).toBe('ticket')
})

test('clearing a session rejects an in-flight ticket instead of adopting it', async () => {
  let resolveIssue!: (value: ReturnType<typeof ticket>) => void
  jest.spyOn(generationTasksApi, 'issueGuestSession').mockImplementation(() => new Promise(resolve => {resolveIssue = resolve}))
  const pending = ensureGuestGenerationSession()
  const rejected = expect(pending).rejects.toThrow('游客会话已切换')
  await Promise.resolve()
  clearGuestGenerationSession()
  resolveIssue(ticket('abandoned-ticket'))
  await rejected
  expect(getGenerationGuestToken()).toBeNull()
})

test('account changes during issuance cannot adopt the old capability', async () => {
  let resolveIssue!: (value: ReturnType<typeof ticket>) => void
  jest.spyOn(generationTasksApi, 'issueGuestSession').mockImplementation(() => new Promise(resolve => {resolveIssue = resolve}))
  const pending = ensureGuestGenerationSession()
  const rejected = expect(pending).rejects.toThrow('游客会话已切换')
  await Promise.resolve()
  apiClient.setAuthToken('new-owner')
  resolveIssue(ticket('wrong-owner-ticket'))
  await rejected
  expect(getGenerationGuestToken()).toBeNull()
})

test('disabled guest policy does not issue a ticket', async () => {
  ;(getPublicRuntimeConfig as jest.Mock).mockResolvedValue({guestGeneration: {enabled: false}})
  const issue = jest.spyOn(generationTasksApi, 'issueGuestSession')
  await expect(ensureGuestGenerationSession()).rejects.toThrow('游客生成暂不可用')
  expect(issue).not.toHaveBeenCalled()
})

test('expired issuance is rejected and a later request can recover', async () => {
  const issue = jest.spyOn(generationTasksApi, 'issueGuestSession')
    .mockResolvedValueOnce({token: 'expired', expires_at: new Date(Date.now() - 1).toISOString()})
    .mockResolvedValueOnce(ticket('fresh'))
  await expect(ensureGuestGenerationSession()).rejects.toThrow('游客会话无效')
  await ensureGuestGenerationSession()
  expect(issue).toHaveBeenCalledTimes(2)
  expect(getGenerationGuestToken()).toBe('fresh')
})
