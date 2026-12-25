import {parseApi, documentParseId} from '../parse'
import {apiClient} from '../api'
import {getJSON} from '@/utils/storage'
import {resetPublicRuntimeConfigCache} from '../runtime-config'
import {getGenerationGuestToken, getGenerationTaskSessionKey} from '../backgroundGeneration'
import {ensureGuestGenerationSession} from '../guestGenerationSession'

jest.mock('../api', () => ({
  apiClient: {get: jest.fn(), post: jest.fn(), setAuthToken: jest.fn(), getAuthToken: jest.fn(() => null)},
}))
jest.mock('@/utils/storage', () => ({
  getJSON: jest.fn(), setJSON: jest.fn(), storage: {removeItem: jest.fn()},
}))
jest.mock('../backgroundGeneration', () => ({
  getGenerationGuestToken: jest.fn(() => null),
  getGenerationTaskSessionKey: jest.fn(() => 'test-principal'),
}))
jest.mock('../guestGenerationSession', () => ({ensureGuestGenerationSession: jest.fn()}))

describe('documentParseId', () => {
  const parseId = '22222222-2222-4222-8222-222222222222'
  const runId = '33333333-3333-4333-8333-333333333333'

  test('优先采用 parse_id，同时兼容旧解析响应的 run_id', () => {
    expect(documentParseId({parse_id: parseId, run_id: runId})).toBe(parseId)
    expect(documentParseId({run_id: runId})).toBe(runId)
    expect(documentParseId({})).toBeUndefined()
  })

  test('不把 OCR 文本或文件名作为解析关联标识', () => {
    expect(documentParseId({parse_id: '候选人负责 AI 产品规划'})).toBeUndefined()
    expect(documentParseId({run_id: 'jd-image.png'})).toBeUndefined()
  })
})

describe('resume upload authentication', () => {
  const originalFetch = globalThis.fetch
  const session = {accessToken: 'cached-token', user: {id: 'user-1'}}
  const file = new File(['%PDF'], 'resume.pdf', {type: 'application/pdf'})
  const pickedFile = {name: file.name, size: file.size, path: 'blob:resume', file}

  beforeEach(() => {
    jest.clearAllMocks()
    ;(apiClient.getAuthToken as jest.Mock).mockReturnValue(null)
    ;(apiClient.setAuthToken as jest.Mock).mockImplementation((token: string | null) => (apiClient.getAuthToken as jest.Mock).mockReturnValue(token))
    ;(getGenerationGuestToken as jest.Mock).mockReturnValue(null)
    ;(getGenerationTaskSessionKey as jest.Mock).mockReturnValue('parse-principal')
    ;(ensureGuestGenerationSession as jest.Mock).mockReset()
    ;(apiClient.post as jest.Mock).mockReset()
    resetPublicRuntimeConfigCache()
    globalThis.fetch = jest.fn(async () => ({ok: true})) as unknown as typeof fetch
    ;(getJSON as jest.Mock).mockResolvedValue(session)
    ;(apiClient.post as jest.Mock).mockResolvedValue({rawText: 'test resume'})
  })

  afterEach(() => { globalThis.fetch = originalFetch })

  test('uploads inline in local no-login mode despite a cached cloud session', async () => {
    ;(apiClient.get as jest.Mock).mockResolvedValue({appEnv: 'local', authRequired: false})

    await parseApi.parseResumeFile(pickedFile)

    expect(apiClient.post).toHaveBeenCalledWith('/parse/resume-file', {
      file_name: 'resume.pdf', mime_type: 'application/pdf', content_base64: 'JVBERg==',
    }, {timeout: 180000})
    expect(apiClient.setAuthToken).toHaveBeenCalledWith(null)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })


  test('guest parsing attaches the issued capability and never uses private storage', async () => {
    ;(getJSON as jest.Mock).mockResolvedValue(null)
    ;(ensureGuestGenerationSession as jest.Mock).mockImplementation(async () => {
      ;(getGenerationGuestToken as jest.Mock).mockReturnValue('guest-parse-token')
    })
    ;(apiClient.get as jest.Mock).mockResolvedValue({appEnv: 'prod', authRequired: true})

    await parseApi.parseResumeFile(pickedFile)

    expect(apiClient.post).toHaveBeenCalledWith('/parse/resume-file', expect.objectContaining({
      file_name: 'resume.pdf', mime_type: 'application/pdf', content_base64: 'JVBERg==',
    }), {timeout: 180000, header: {'X-Reffo-Guest-Token': 'guest-parse-token'}, omitAuthToken: true})
    expect(ensureGuestGenerationSession).toHaveBeenCalledTimes(1)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  test('rejects a response that arrives after the parser principal changes', async () => {
    ;(apiClient.get as jest.Mock).mockResolvedValue({appEnv: 'local', authRequired: false})
    ;(apiClient.post as jest.Mock).mockImplementation(async () => {
      ;(getGenerationTaskSessionKey as jest.Mock).mockReturnValue('other-principal')
      return {rawText: 'stale content'}
    })
    await expect(parseApi.parseResumeFile(pickedFile)).rejects.toThrow('解析会话已切换')
  })

  test('does not send a paid parse after account switching during the storage upload', async () => {
    ;(apiClient.get as jest.Mock).mockResolvedValue({
      appEnv: 'nonprod', authRequired: true,
      supabase: {url: 'https://example.supabase.co', publishableKey: 'public-key', storageBucket: 'user-files'},
    })
    globalThis.fetch = jest.fn(async () => {
      ;(getGenerationTaskSessionKey as jest.Mock).mockReturnValue('changed-during-storage')
      return {ok: true}
    }) as unknown as typeof fetch
    await expect(parseApi.parseResumeFile(pickedFile)).rejects.toThrow('解析会话已切换')
    expect(apiClient.post).not.toHaveBeenCalled()
  })

  test('authenticated parsing ignores an unclaimed guest capability', async () => {
    ;(getGenerationGuestToken as jest.Mock).mockReturnValue('claim-ticket')
    ;(apiClient.get as jest.Mock).mockResolvedValue({
      appEnv: 'prod', authRequired: true,
      supabase: {url: 'https://example.supabase.co', publishableKey: 'public-key', storageBucket: 'user-files'},
    })
    await parseApi.parseResumeFile(pickedFile)
    expect(apiClient.post).toHaveBeenCalledWith('/parse/resume-file', expect.any(Object), {timeout: 180000})
    expect(ensureGuestGenerationSession).not.toHaveBeenCalled()
  })

  test('keeps authenticated private storage uploads for nonprod', async () => {
    ;(apiClient.get as jest.Mock).mockResolvedValue({
      appEnv: 'nonprod', authRequired: true,
      supabase: {url: 'https://example.supabase.co', publishableKey: 'public-key', storageBucket: 'user-files'},
    })

    await parseApi.parseResumeFile(pickedFile)

    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/storage/v1/object/user-files/user-1/resume/'),
      expect.objectContaining({headers: expect.objectContaining({Authorization: 'Bearer cached-token'})}),
    )
    expect(apiClient.post).toHaveBeenCalledWith('/parse/resume-file', expect.objectContaining({
      storage_path: expect.stringContaining('user-1/resume/'),
    }), {timeout: 180000})
    expect((apiClient.post as jest.Mock).mock.calls[0][1]).not.toHaveProperty('content_base64')
  })
})
