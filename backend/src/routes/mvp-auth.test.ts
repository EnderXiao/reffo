import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Elysia } from 'elysia'
import * as supabase from '@/repositories/supabase/client'
import * as dashboardSecurity from '@/repositories/dashboard-security'
import { HarnessRunRepository } from '@/repositories/harness-run-repository'
import { mvpRoutes } from '@/routes/mvp'
import { ResumeOptimizationWorkflow } from '@/workflows/resume-optimization-workflow'
import { ResumeQuotaError } from '@/services/resume-quota'

const TEST_USER = '11111111-1111-4111-8111-111111111111'
const mounted = new Elysia().use(mvpRoutes)

describe('mvpRoutes auth guard', () => {
  const spies: Array<{mockRestore(): void}> = []
  let dashboardRole: 'owner' | 'viewer' | null
  beforeEach(() => {
    dashboardRole = null
    spies.push(spyOn(supabase, 'getSupabaseAuthUser').mockResolvedValue({id: TEST_USER}))
    spies.push(spyOn(dashboardSecurity, 'findDashboardMember').mockImplementation(async () =>
      dashboardRole ? {user_id: TEST_USER, role: dashboardRole, status: 'active'} : null))
    spies.push(spyOn(dashboardSecurity, 'insertDashboardAudit').mockResolvedValue(undefined))
  })
  afterEach(() => {
    for (const spy of spies.splice(0).reverse()) spy.mockRestore()
  })

  test('requires staff membership for every legacy harness read including trailing slash aliases', async () => {
    for (const app of [mvpRoutes, mounted]) {
      for (const route of ['dashboard', 'regression-dataset', 'runs/test-run', 'runs/test-run/replay']) {
        for (const suffix of ['', '/']) {
          const response = await app.handle(new Request('http://localhost/api/v1/mvp/' + route + suffix, {
            headers: {Authorization: 'Bearer test-token'},
          }))
          expect(response.status).toBe(403)
          await expect(response.json()).resolves.toMatchObject({error: {code: 'DASHBOARD_FORBIDDEN'}})
        }
      }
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
    const write = spyOn(HarnessRunRepository.prototype, 'createFailureSample').mockReturnValue(null)
    spies.push(write)
    const response = await mvpRoutes.handle(new Request('http://localhost/api/v1/mvp/runs/run-1/failure-samples', {
      method: 'POST',
      headers: {Authorization: 'Bearer test-token', 'Content-Type': 'application/json'},
      body: JSON.stringify({reason: 'test'}),
    }))
    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toMatchObject({error: {code: 'RUN_NOT_FOUND'}})
    expect(write).toHaveBeenCalledWith('run-1', 'test')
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
