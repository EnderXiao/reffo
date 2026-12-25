import { expect, spyOn, test } from 'bun:test'
import { V5CheckpointRepository, V5CheckpointError } from '@/repositories/v5-checkpoint-repository'
import { analysisCacheKeyFor, singleStepFingerprint, sessionStepTimeoutMs, V5SessionBudgetError, V5SingleStepAdapter } from '@/v5/single-step-adapter'
import * as landingRecommendations from '@/services/landing-recommendation'
import { env } from '@/config/env'
import { createSingleStepFixture } from './single-step-fixtures'
import { MemoryCheckpointStorage } from './checkpoint-storage-fixture'
import { MemoryAnalysisCacheStorage } from './analysis-cache-storage-fixture'
import { V5AnalysisCacheRepository } from '@/repositories/v5-analysis-cache-repository'
import { createV5ResultFixture, FIXTURE_RESUME, FIXTURE_JD } from './fixtures'
import { V5WorkflowBlockedError } from '@/v5/errors'

const uncachedStages: ConstructorParameters<typeof V5SingleStepAdapter>[3] = {resolve: async input => ({value: await input.compute({timeoutMs:205000,signal:new AbortController().signal}), cacheStatus: 'disabled'})}

test('快速推荐在正式分析前返回，选定的岗位只对原简历有效并贯穿匹配与生成', async () => {
  const repository = new V5CheckpointRepository('landing-selection', new MemoryCheckpointStorage())
  const fixture = createSingleStepFixture()
  const adapter = new V5SingleStepAdapter(repository, fixture.createWorkflow,
    new V5AnalysisCacheRepository(new MemoryAnalysisCacheStorage()), uncachedStages)
  const directions = ['direct_match', 'horizontal_transfer', 'cross_industry_transfer'] as const
  const jobs = directions.map(direction => ({
    id: direction, direction, title: direction, company: '示例公司', location: '未限定', experience: '按职责要求',
    summary: '示例岗位', responsibilities: [], requirements: [], bonus: '', cardSummary: '', keywords: [],
    accent: '', recommendationReason: '', supportingEvidenceIds: [], transferPath: '', skillGaps: [], jdText: FIXTURE_JD,
  }))
  const generator = spyOn(landingRecommendations, 'generateLandingRecommendations').mockResolvedValue({jobs, profileDigest: 'profile', mode: 'model'})
  try {
    const [first, concurrent] = await Promise.all([adapter.createLandingRecommendations(FIXTURE_RESUME), adapter.createLandingRecommendations(FIXTURE_RESUME)])
    expect(concurrent.jobs.map(job => job.title)).toEqual(first.jobs.map(job => job.title))
    expect(concurrent.jobs[0].recommendation_option_token).not.toBe(first.jobs[0].recommendation_option_token)
    expect(generator).toHaveBeenCalledTimes(1)
    expect(fixture.versions).toHaveLength(0)
    const tokens = first.jobs.map(job => job.recommendation_option_token)
    expect(new Set(tokens).size).toBe(3)
    const analysis = (await adapter.analyze(FIXTURE_RESUME, 'guest')).data
    const resume = analysis.structured_resume
    const chosen = {landingRecommendationOptionToken: tokens[1]}
    const matching = (await adapter.match(resume, '', 'guest', chosen)).data
    await expect(adapter.generate(resume, matching, 'guest')).rejects.toBeInstanceOf(V5CheckpointError)
    await expect(adapter.generate(resume, matching, 'guest', {landingRecommendationOptionToken: tokens[0]})).rejects.toBeInstanceOf(V5CheckpointError)
    const generated = (await adapter.generate(resume, matching, 'guest', chosen)).data
    expect(generated.optimized_resume).toBeTruthy()
    expect((await adapter.interview(analysis, matching, generated.optimized_resume, 'guest', chosen)).data.questions.length).toBeGreaterThan(0)
    const other = (await adapter.analyze(FIXTURE_RESUME + '\n额外经历：测试产品上线。', 'guest')).data
    await expect(adapter.match(other.structured_resume, '', 'guest', chosen)).rejects.toBeInstanceOf(V5CheckpointError)
  } finally {
    generator.mockRestore()
  }
})

test('old matching cache hits repair presentation without another model call or mutation', async () => {
  const fixture = createSingleStepFixture()
  let oldMatching: unknown
  const cache: ConstructorParameters<typeof V5SingleStepAdapter>[3] = {resolve: async input => {
    if (input.stage === 'matching' && oldMatching && input.validate(oldMatching)) return {value: await oldMatching, cacheStatus: 'hit'}
    const value = await input.compute({timeoutMs: 205000, signal: new AbortController().signal})
    if (input.stage === 'matching') oldMatching = {...value as object,
      requirementAnalysis: {...(value as {requirementAnalysis?: object}).requirementAnalysis, portrait: null, portraitStatus: undefined}}
    return {value, cacheStatus: 'miss'}
  }}
  const adapter = new V5SingleStepAdapter(new V5CheckpointRepository('portrait-cache', new MemoryCheckpointStorage()),
    fixture.createWorkflow, new V5AnalysisCacheRepository(new MemoryAnalysisCacheStorage()), cache)
  const analyzed = await adapter.analyze(FIXTURE_RESUME, 'portrait-owner')
  const fresh = await adapter.match(analyzed.data.structured_resume, FIXTURE_JD, 'portrait-owner')
  const callCount = fixture.versions.length
  const cachedBefore = structuredClone(oldMatching)
  const hit = await adapter.match(analyzed.data.structured_resume, FIXTURE_JD, 'portrait-owner')
  expect(hit.data.requirement_analysis).toEqual(fresh.data.requirement_analysis)
  expect(hit.data.requirement_analysis?.portraitStatus).toBe('recovered')
  expect(hit.data.match_score).toBe(fresh.data.match_score)
  expect(fixture.versions).toHaveLength(callCount)
  expect(oldMatching).toEqual(cachedBefore)
})

test('new sessions rescore matching and generated cache hits, while old sessions retain their formula', async () => {
  const fixture = createSingleStepFixture()
  const artifacts = new Map<string, unknown>()
  const cache: ConstructorParameters<typeof V5SingleStepAdapter>[3] = {resolve: async input => {
    const hit = artifacts.get(input.stage)
    if (hit && input.validate(hit)) return {value: await hit, cacheStatus: 'hit'}
    const value = await input.compute({timeoutMs: 205000, signal: new AbortController().signal})
    artifacts.set(input.stage, value)
    return {value, cacheStatus: 'miss'}
  }}
  const repository = new V5CheckpointRepository('score-policy', new MemoryCheckpointStorage())
  const adapter = new V5SingleStepAdapter(repository, fixture.createWorkflow,
    new V5AnalysisCacheRepository(new MemoryAnalysisCacheStorage()), cache)
  const owner = 'score-owner'
  const old = await adapter.analyze(FIXTURE_RESUME, owner, {scorePolicy: 'v3'})
  const current = await adapter.analyze(FIXTURE_RESUME, owner, {scorePolicy: 'v4'})
  const first = await adapter.match(old.data.structured_resume, FIXTURE_JD, owner)
  await adapter.generate(old.data.structured_resume, first.data, owner)
  const calls = fixture.versions.length
  const next = await adapter.match(current.data.structured_resume, FIXTURE_JD, owner)
  await adapter.generate(current.data.structured_resume, next.data, owner)
  const saved = await repository.load(String(next.data.jd_structure._v5_context), owner)
  expect(saved.payload).toMatchObject({generated: {matchScore: {formulaVersion: 'match-score-v4', score: next.data.match_score}}})
  expect(next.data.score_formula_version).toBe('match-score-v4')
  expect(first.data.score_formula_version).toBe('match-score-v3')
  expect(next.data.match_score).not.toBe(first.data.match_score)
  expect((await adapter.match(old.data.structured_resume, FIXTURE_JD, owner)).data.match_score).toBe(first.data.match_score)
  expect(fixture.versions.length).toBe(calls)
})

test('single-stage workflows use the remaining coordinator budget and its cancellation signal',async()=>{
  const controller=new AbortController(),fixture=createSingleStepFixture(),received:Array<{timeoutMs:number|undefined;signal:AbortSignal|undefined}>=[]
  const adapter=new V5SingleStepAdapter(new V5CheckpointRepository('remaining-budget',new MemoryCheckpointStorage()),()=>{
    const workflow=fixture.createWorkflow()
    return {extractResume:input=>workflow.extractResume(input),
      matchResume:(input,extraction)=>{received.push({timeoutMs:input.workflowTimeoutMs,signal:input.signal});return workflow.matchResume(input,extraction)},
      generateResume:(checkpoint,options)=>{received.push({timeoutMs:options?.workflowTimeoutMs,signal:options?.signal});return workflow.generateResume(checkpoint,options)},
      prepareInterview:(basis,timeoutMs,signal)=>{received.push({timeoutMs,signal});return workflow.prepareInterview(basis,timeoutMs,signal)}}
  },new V5AnalysisCacheRepository(new MemoryAnalysisCacheStorage()),{resolve:async input=>({value:await input.compute({timeoutMs:54321,signal:controller.signal}),cacheStatus:'miss'})})
  const analysis=await adapter.analyze(FIXTURE_RESUME,'budget-owner')
  const matching=await adapter.match(analysis.data.structured_resume,FIXTURE_JD,'budget-owner')
  const generated=await adapter.generate(analysis.data.structured_resume,matching.data,'budget-owner')
  await adapter.interview(analysis.data,matching.data,generated.data.optimized_resume,'budget-owner')
  expect(received).toHaveLength(3)
  expect(received.every(value=>value.timeoutMs===54321&&value.signal===controller.signal)).toBe(true)
})

function reverseObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseObjectKeys)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reverseObjectKeys(item)]))
}

class JsonbReorderingAnalysisCacheStorage extends MemoryAnalysisCacheStorage {
  async complete(input: Parameters<MemoryAnalysisCacheStorage['complete']>[0]) {
    await super.complete({...input, payload: reverseObjectKeys(input.payload)})
  }
}

test('legacy-shaped single requests run V5 only, preserve context across instances and cache successful generation', async () => {
  const storage = new MemoryCheckpointStorage()
  const analysisCacheStorage = new JsonbReorderingAnalysisCacheStorage()
  const {createWorkflow, versions} = createSingleStepFixture()
  const adapter = () => new V5SingleStepAdapter(
    new V5CheckpointRepository('fixture', storage),
    createWorkflow,
    new V5AnalysisCacheRepository(analysisCacheStorage),
    uncachedStages,
  )
  let cacheMissChecks = 0
  const analysis = await adapter().analyze(FIXTURE_RESUME, 'user1', {
    onCacheMiss: async () => { cacheMissChecks += 1 },
  })
  expect(analysis.data.structured_resume._v5_context).toMatch(/^[a-f0-9]{64}$/)
  expect(JSON.stringify(analysis.data)).not.toContain('resumeEvidenceBundle')
  await expect(adapter().match(analysis.data.structured_resume, FIXTURE_JD, 'user2')).rejects.toBeInstanceOf(V5CheckpointError)
  await expect(adapter().match({...analysis.data.structured_resume, personal_info: {name: '伪造'}}, FIXTURE_JD, 'user1')).rejects.toBeInstanceOf(V5CheckpointError)
  expect(versions).toHaveLength(1)
  const cacheMiss = analysis.cache.status
  const cachedAnalysis = await adapter().analyze(FIXTURE_RESUME, 'user1', {
    onCacheMiss: async () => { throw new Error('cache hit invoked quota check') },
  })
  expect(cacheMiss).toBe('miss')
  expect(cacheMissChecks).toBe(1)
  expect(cachedAnalysis.cache.status).toBe('hit')
  expect(cachedAnalysis.data.structured_resume._v5_context).toMatch(/^[a-f0-9]{64}$/)
  expect(cachedAnalysis.data.structured_resume._v5_context).not.toBe(analysis.data.structured_resume._v5_context)
  expect(JSON.stringify([...analysisCacheStorage.rows.values()][0]?.payload)).not.toContain('_v5_context')
  expect(versions).toHaveLength(1)

  const matching = await adapter().match(cachedAnalysis.data.structured_resume, FIXTURE_JD, 'user1')
  expect(versions).toHaveLength(3)
  expect(typeof matching.data.match_score).toBe('number')
  expect(matching.data.score_formula_version).toBe('match-score-v3')
  expect(matching.data.score_calibration_status).toBe('rules_based')
  // 前端的匹配标准化会重建外层对象，但原样保留 jd_structure。
  const normalized = {match_score: 999, jd_structure: JSON.parse(JSON.stringify(matching.data.jd_structure))}
  const generated = await adapter().generate(cachedAnalysis.data.structured_resume, normalized, 'user1')
  expect(versions).toHaveLength(4)
  expect(generated.data.optimized_resume).toContain('产品迭代')
  expect(await adapter().generate(cachedAnalysis.data.structured_resume, normalized, 'user1')).toEqual(generated)
  expect(versions).toHaveLength(4)

  await expect(adapter().interview(cachedAnalysis.data, normalized, '伪造的成品', 'user1')).rejects.toBeInstanceOf(V5CheckpointError)
  const interview = await adapter().interview(cachedAnalysis.data, normalized, generated.data.optimized_resume, 'user1')
  expect(versions).toHaveLength(5)
  expect(versions[4]).toContain('-p10-')
  expect(interview.data.questions).toHaveLength(4)
  expect(interview.data.story_recommendations).toHaveLength(1)
  expect(interview.data.follow_up_questions).toHaveLength(3)
  expect(await adapter().interview(cachedAnalysis.data, normalized, generated.data.optimized_resume, 'user1')).toEqual(interview)
  expect(versions).toHaveLength(5)
})

test('blocked, fallback and structurally invalid results never enter the successful checkpoint cache', async () => {
  for (const kind of ['blocked', 'fallback', 'invalid_document'] as const) {
    const storage = new MemoryCheckpointStorage()
    const fixture = createSingleStepFixture()
    const baseWorkflow = fixture.createWorkflow()
    const rejected = createV5ResultFixture()
    if (kind === 'blocked') rejected.deliveryDecision = 'block'
    else if (kind === 'fallback') {
      rejected.usedSafeFallback = true
      rejected.usedAnyFallback = true
      rejected.generationProvenance!.artifactOrigin = 'server_renderer'
      rejected.deliveryDiagnostics.provenance.usedSafeFallback = true
      rejected.deliveryDiagnostics.provenance.usedAnyFallback = true
    } else {
      rejected.completionDocument = {schemaVersion: 'resume-completion-v4'} as NonNullable<typeof rejected.completionDocument>
    }
    const adapter = new V5SingleStepAdapter(
      new V5CheckpointRepository(`rejected-${kind}`, storage),
      () => ({
        extractResume: input => baseWorkflow.extractResume(input),
        matchResume: (input, extraction) => baseWorkflow.matchResume(input, extraction),
        generateResume: async () => rejected,
        prepareInterview: (basis, timeoutMs, signal) => baseWorkflow.prepareInterview(basis, timeoutMs, signal),
      }),
      new V5AnalysisCacheRepository(new MemoryAnalysisCacheStorage()),
      uncachedStages,
    )
    const analysis = await adapter.analyze(FIXTURE_RESUME, `rejected-${kind}`)
    const matching = await adapter.match(analysis.data.structured_resume, FIXTURE_JD, `rejected-${kind}`)
    const token = matching.data.jd_structure._v5_context

    await expect(adapter.generate(analysis.data.structured_resume, matching.data, `rejected-${kind}`))
      .rejects.toBeInstanceOf(V5WorkflowBlockedError)

    const saved = (await new V5CheckpointRepository(`rejected-${kind}`, storage).load(token, `rejected-${kind}`)).payload as {
      generated?: unknown
      generationFingerprint?: string
    }
    expect(saved.generated).toBeUndefined()
    expect(saved.generationFingerprint).toBeUndefined()
  }
})

test('analysis cache keys isolate users, resume content and release configuration', () => {
  const base = analysisCacheKeyFor(FIXTURE_RESUME, 'user1')
  expect(analysisCacheKeyFor(FIXTURE_RESUME, 'user1')).toBe(base)
  expect(analysisCacheKeyFor(`${FIXTURE_RESUME}\n\n新增项目经历`, 'user1')).not.toBe(base)
  expect(analysisCacheKeyFor(FIXTURE_RESUME, 'user2')).not.toBe(base)
})

test('a prompt context-budget change invalidates old checkpoints and cached results', async () => {
  const previousWindow = env.V5_CONTEXT_WINDOW_TOKENS
  const storage = new MemoryCheckpointStorage()
  const previousFingerprint = singleStepFingerprint()
  const previousKey = analysisCacheKeyFor(FIXTURE_RESUME, 'user1')
  const token = await new V5CheckpointRepository(previousFingerprint, storage).save('user1', {kind: 'matching'})
  try {
    env.V5_CONTEXT_WINDOW_TOKENS = previousWindow + 1024
    const nextFingerprint = singleStepFingerprint()
    expect(nextFingerprint).not.toBe(previousFingerprint)
    expect(analysisCacheKeyFor(FIXTURE_RESUME, 'user1')).not.toBe(previousKey)
    await expect(new V5CheckpointRepository(nextFingerprint, storage).load(token, 'user1')).rejects.toBeInstanceOf(V5CheckpointError)
  } finally { env.V5_CONTEXT_WINDOW_TOKENS = previousWindow }
  expect(singleStepFingerprint()).toBe(previousFingerprint)
})

test('analysis continues with a fresh checkpoint when persistent cache is unavailable', async () => {
  class CacheUnavailableStorage extends MemoryAnalysisCacheStorage {
    async claim(): Promise<never> {
      throw new Error('v5_analysis_cache missing')
    }
  }
  const log = spyOn(console, 'error').mockImplementation(() => {})
  const checkpointStorage = new MemoryCheckpointStorage()
  const {createWorkflow, versions} = createSingleStepFixture()
  const adapter = new V5SingleStepAdapter(
    new V5CheckpointRepository('fixture', checkpointStorage),
    createWorkflow,
    new V5AnalysisCacheRepository(new CacheUnavailableStorage()),
    uncachedStages,
  )
  let cacheMissChecks = 0
  try {
    const analysis = await adapter.analyze(FIXTURE_RESUME, 'user1', {
      onCacheMiss: async () => { cacheMissChecks += 1 },
    })
    expect(analysis.cache.status).toBe('disabled')
    expect(cacheMissChecks).toBe(1)
    expect(versions).toHaveLength(1)
    expect(analysis.data.structured_resume._v5_context).toMatch(/^[a-f0-9]{64}$/)
    expect(checkpointStorage.rows.size).toBe(1)
  } finally {
    log.mockRestore()
  }
})

test('checkpoint tokens reject expired, unknown and different-release state', async () => {
  const storage = new MemoryCheckpointStorage()
  const repo = new V5CheckpointRepository('release1', storage)
  const token = await repo.save('user1', {kind: 'test'})
  expect((await repo.load(token, 'user1')).payload).toEqual({kind: 'test'})
  await expect(new V5CheckpointRepository('release2', storage).load(token, 'user1')).rejects.toBeInstanceOf(V5CheckpointError)
  await expect(repo.load('invalid', 'user1')).rejects.toBeInstanceOf(V5CheckpointError)
  await expect(repo.load('0'.repeat(64), 'user1')).rejects.toBeInstanceOf(V5CheckpointError)
  const row = storage.rows.values().next().value!
  row.expires_at = '2000-01-01T00:00:00.000Z'
  await expect(repo.load(token, 'user1')).rejects.toBeInstanceOf(V5CheckpointError)
  await storage.cleanup()
  expect(storage.rows.size).toBe(0)
})

test('interview checkpoint compares the delivered skeleton and keeps facts private', async () => {
  const storage = new MemoryCheckpointStorage()
  const {createWorkflow} = createSingleStepFixture()
  const adapter = new V5SingleStepAdapter(new V5CheckpointRepository('skeleton', storage), createWorkflow,
    new V5AnalysisCacheRepository(new MemoryAnalysisCacheStorage()),uncachedStages)
  const analysis = await adapter.analyze(FIXTURE_RESUME, 'skeleton-user')
  const matching = await adapter.match(analysis.data.structured_resume, FIXTURE_JD, 'skeleton-user')
  const generated = await adapter.generate(analysis.data.structured_resume, matching.data, 'skeleton-user')
  const row = [...storage.rows.values()].find(item => (item.payload as {kind?: string}).kind === 'matching')!
  const stored = row.payload as {generated: import('@/v5/types').V5WorkflowResult}
  const factualMarkdown = stored.generated.artifact.markdown
  const deliveryMarkdown = `${generated.data.optimized_resume}\n- 【待完善：填实际问题；补明背景；无则删去该短语】`
  delete stored.generated.completionDocument // Historical checkpoints have only a delivery snapshot.
  stored.generated.deliveryMarkdown = deliveryMarkdown
  expect((await adapter.generate(analysis.data.structured_resume, matching.data, 'skeleton-user')).data.optimized_resume).toBe(deliveryMarkdown)
  await expect(adapter.interview(analysis.data, matching.data, factualMarkdown, 'skeleton-user')).rejects.toBeInstanceOf(V5CheckpointError)
  const interview = await adapter.interview(analysis.data, matching.data, deliveryMarkdown, 'skeleton-user')
  expect(interview.data.questions.length).toBeGreaterThan(0)
  expect(stored.generated.artifact.markdown).toBe(factualMarkdown)
})

test('typed Writer gaps reach public output without entering claims or the P10 input', async () => {
  const {createWorkflow, versions, interviewInputs} = createSingleStepFixture({inlineGap: true})
  const workflow = createWorkflow()
  const extraction = await workflow.extractResume({resumeMarkdown: FIXTURE_RESUME})
  const matching = await workflow.matchResume({resumeMarkdown: FIXTURE_RESUME, jobDescription: FIXTURE_JD}, extraction)
  const result = await workflow.generateResume(matching)
  expect(result.deliveryMarkdown).toContain('【待完善：')
  expect(result.completionDocument?.documentId).toBe(`completion:${result.runId}`)
  expect(result.artifact.markdown).not.toContain('【待完善')
  expect(result.artifact.markdown).toContain('参与团队产品迭代。')
  expect(JSON.stringify(result.artifact.claims)).not.toContain('填一项实际业务问题')
  expect(result.strategyReview?.resumeFingerprint).not.toBeUndefined()
  await workflow.prepareInterview(result)
  expect(interviewInputs).toHaveLength(1)
  expect(JSON.stringify(interviewInputs[0])).not.toContain('【待完善')
  expect(JSON.stringify(interviewInputs[0])).not.toContain('使方案对应的痛点明确')
  expect(versions.filter(version => version.includes('-p06c-'))).toHaveLength(1)
})

test('session budget cap applies only when the remaining session time is tighter', () => {
  expect(sessionStepTimeoutMs(undefined, 180000)).toBe(180000)
  expect(sessionStepTimeoutMs({deadlineMs: Date.now() + 300000, totalMs: 480000}, 180000)).toBe(180000)
  expect(sessionStepTimeoutMs({deadlineMs: Date.now() + 50000, totalMs: 480000}, 180000)).toBeLessThanOrEqual(50000)
  expect(sessionStepTimeoutMs({deadlineMs: Date.now() + 50000, totalMs: 480000}, 180000)).toBeGreaterThan(40000)
  expect(() => sessionStepTimeoutMs({deadlineMs: Date.now() - 1, totalMs: 480000}, 180000)).toThrow(V5SessionBudgetError)
})

test('session budget flows through steps and response meta carries the shared run chain', async () => {
  const storage = new MemoryCheckpointStorage()
  const {createWorkflow} = createSingleStepFixture()
  const adapter = () => new V5SingleStepAdapter(
    new V5CheckpointRepository('fixture', storage),
    createWorkflow,
    new V5AnalysisCacheRepository(new MemoryAnalysisCacheStorage()),
  )
  const analysis = await adapter().analyze(FIXTURE_RESUME, 'user1')
  expect(analysis.remainingBudgetMs).toBeGreaterThan(0)

  const matching = await adapter().match(analysis.data.structured_resume, FIXTURE_JD, 'user1')
  expect(matching.remainingBudgetMs).toBeGreaterThan(0)
  expect(matching.parentRunId).toBe(analysis.runId)

  const normalized = {match_score: 999, jd_structure: JSON.parse(JSON.stringify(matching.data.jd_structure))}
  const generated = await adapter().generate(analysis.data.structured_resume, normalized, 'user1')
  expect(generated.remainingBudgetMs).toBeGreaterThan(0)
  expect(generated.parentRunId).toBe(matching.runId)

  const interview = await adapter().interview(analysis.data, normalized, generated.data.optimized_resume, 'user1')
  expect(interview.remainingBudgetMs).toBeGreaterThan(0)
  expect(interview.parentRunId).toBe(generated.runId)
})

test('expired session budget fails fast while legacy checkpoints keep per-step caps', async () => {
  const storage = new MemoryCheckpointStorage()
  const {createWorkflow} = createSingleStepFixture()
  const adapter = () => new V5SingleStepAdapter(
    new V5CheckpointRepository('fixture', storage),
    createWorkflow,
    new V5AnalysisCacheRepository(new MemoryAnalysisCacheStorage()),
  )
  const analysis = await adapter().analyze(FIXTURE_RESUME, 'user1')

  // 预算到期：/match 应在任何 provider 调用前快速失败
  const expiredRow = [...storage.rows.values()][0]!
  expiredRow.payload = {...(expiredRow.payload as Record<string, unknown>), budget: {deadlineMs: Date.now() - 1000, totalMs: 480000}}
  await expect(adapter().match(analysis.data.structured_resume, FIXTURE_JD, 'user1')).rejects.toBeInstanceOf(V5SessionBudgetError)

  // 旧检查点没有 budget 字段：按独立上限继续跑
  const legacyRow = [...storage.rows.values()][0]!
  const legacyPayload = legacyRow.payload as Record<string, unknown>
  delete legacyPayload.budget
  const legacy = await adapter().match(analysis.data.structured_resume, FIXTURE_JD, 'user1')
  expect(legacy.remainingBudgetMs).toBeUndefined()
})

test('cached generation and interview stay available after the session budget expires', async () => {
  const storage = new MemoryCheckpointStorage()
  const {createWorkflow} = createSingleStepFixture()
  const adapter = () => new V5SingleStepAdapter(
    new V5CheckpointRepository('fixture', storage),
    createWorkflow,
    new V5AnalysisCacheRepository(new MemoryAnalysisCacheStorage()),
  )
  const analysis = await adapter().analyze(FIXTURE_RESUME, 'user1')
  const matching = await adapter().match(analysis.data.structured_resume, FIXTURE_JD, 'user1')
  const normalized = {match_score: 999, jd_structure: JSON.parse(JSON.stringify(matching.data.jd_structure))}
  const generated = await adapter().generate(analysis.data.structured_resume, normalized, 'user1')
  const interview = await adapter().interview(analysis.data, normalized, generated.data.optimized_resume, 'user1')

  // 会话预算过期后，已缓存的生成结果与面试建议仍可幂等读取，不再消耗模型预算
  const matchingRow = [...storage.rows.values()].find(row => (row.payload as Record<string, unknown>).kind === 'matching')!
  matchingRow.payload = {...(matchingRow.payload as Record<string, unknown>), budget: {deadlineMs: Date.now() - 1000, totalMs: 480000}}
  expect(await adapter().generate(analysis.data.structured_resume, normalized, 'user1')).toEqual(generated)
  expect(await adapter().interview(analysis.data, normalized, generated.data.optimized_resume, 'user1')).toEqual(interview)
})
