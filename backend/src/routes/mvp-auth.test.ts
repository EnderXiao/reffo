import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { ResumeOptimizationWorkflow } from '@/workflows/resume-optimization-workflow'
import { ResumeQuotaError } from '@/services/resume-quota'

const TEST_USER = '11111111-1111-4111-8111-111111111111'
let dashboardRole: 'owner' | 'viewer' | null = 'owner'

mock.module('@/repositories/supabase/client', () => ({
  createSupabaseRestClient: () => ({request: async () => []}),
  getSupabaseAuthUser: async () => ({id: TEST_USER}),
  SupabaseRestError: class SupabaseRestError extends Error {status = 500},
}))
mock.module('@/repositories/dashboard-security', () => ({
  findDashboardMember: async () => dashboardRole ? {user_id: TEST_USER, role: dashboardRole, status: 'active'} : null,
  insertDashboardAudit: async () => undefined,
}))

const { mvpRoutes } = await import('@/routes/mvp')

afterEach(() => {
  dashboardRole = 'owner'
})

describe('mvpRoutes auth guard', () => {
  test('requires dashboard membership for legacy harness reads', async () => {
    dashboardRole = null
    try {
      const response = await mvpRoutes.handle(new Request('http://localhost/api/v1/mvp/dashboard', {
        headers: {Authorization: 'Bearer test-token'},
      }))
      expect(response.status).toBe(403)
      await expect(response.json()).resolves.toMatchObject({success: false, error: {code: 'DASHBOARD_FORBIDDEN'}})
    } finally {
      dashboardRole = 'owner'
    }
  })

  test('requires dashboard authentication before resolving an ordinary user', async () => {
    const response = await mvpRoutes.handle(new Request('http://localhost/api/v1/mvp/dashboard'))
    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toMatchObject({success: false, error: {code: 'DASHBOARD_AUTH_REQUIRED'}})
  })

  test('allows viewer reads while keeping legacy harness writes owner-only', async () => {
    dashboardRole = 'viewer'
    const readResponse = await mvpRoutes.handle(new Request('http://localhost/api/v1/mvp/dashboard', {
      headers: {Authorization: 'Bearer test-token'},
    }))
    expect(readResponse.status).toBe(200)

    const writeResponse = await mvpRoutes.handle(new Request('http://localhost/api/v1/mvp/runs/run-1/failure-samples', {
      method: 'POST',
      headers: {Authorization: 'Bearer test-token', 'Content-Type': 'application/json'},
      body: JSON.stringify({reason: 'test'}),
    }))
    expect(writeResponse.status).toBe(403)
    await expect(writeResponse.json()).resolves.toMatchObject({success: false, error: {code: 'DASHBOARD_FORBIDDEN'}})
  })

  test('allows legacy harness writes for owners', async () => {
    dashboardRole = 'owner'
    const write = spyOn((await import('@/repositories/harness-run-repository')).HarnessRunRepository.prototype, 'createFailureSample')
      .mockImplementation(async () => ({id: 'sample-1'} as never))
    const response = await mvpRoutes.handle(new Request('http://localhost/api/v1/mvp/runs/run-1/failure-samples', {
      method: 'POST',
      headers: {Authorization: 'Bearer test-token', 'Content-Type': 'application/json'},
      body: JSON.stringify({reason: 'test'}),
    }))
    expect(response.status).toBe(200)
    expect(write).toHaveBeenCalledWith('run-1', 'test')
    write.mockRestore()
  })

  test('returns 429 when analysis completion encounters an exhausted quota', async () => {
    const run = spyOn(ResumeOptimizationWorkflow.prototype, 'run').mockImplementation(async input => {
      expect(input.onAnalysisSucceeded).toBeFunction()
      expect(input.output_language).toBe('en-US')
      expect(await input.onAnalysisSucceeded?.()).toBeUndefined()
      throw new ResumeQuotaError(3, 3)
    })
    try {
      const response = await mvpRoutes.handle(new Request('http://localhost/api/v1/mvp/process', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json','X-Reffo-Completion-Schema':'resume-completion-v4' },
        body: JSON.stringify({ resume_markdown: 'source resume markdown', jd_text: 'target job description', output_language: 'en-US' }),
      }))
      expect(response.status).toBe(429)
      await expect(response.json()).resolves.toMatchObject({
        success: false,
        error: { code: 'RESUME_DAILY_LIMIT_REACHED', details: { limit: 3, used: 3 } },
      })
    } finally {
      run.mockRestore()
    }
  })

  test('keeps health public', async () => {
    const response = await mvpRoutes.handle(new Request('http://localhost/api/v1/mvp/health'))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      status: 'ok',
      dependencies: {analysisCache: {status: 'ok'}},
    })
  })

  test('rejects malformed authorization headers on protected routes', async () => {
    const response = await mvpRoutes.handle(new Request('http://localhost/api/v1/mvp/dashboard', {
      headers: { Authorization: 'Token invalid-token' },
    }))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toMatchObject({success: false, error: {code: 'DASHBOARD_AUTH_REQUIRED'}})
  })
})
