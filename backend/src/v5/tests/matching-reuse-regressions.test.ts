import {expect, test} from 'bun:test'
import {randomUUID} from 'node:crypto'
import {createDigest} from '@/harness/run-context'
import {V5CheckpointError, V5CheckpointRepository} from '@/repositories/v5-checkpoint-repository'
import {V5AnalysisCacheRepository} from '@/repositories/v5-analysis-cache-repository'
import {ResumeStageCacheRepository} from '@/repositories/resume-stage-cache-repository'
import {V5SingleStepAdapter} from '@/v5/single-step-adapter'
import type {V5ResumeExtractionResult} from '@/v5/types'
import {createSingleStepFixture} from './single-step-fixtures'
import {MemoryCheckpointStorage} from './checkpoint-storage-fixture'
import {MemoryAnalysisCacheStorage} from './analysis-cache-storage-fixture'
import {FIXTURE_RESUME, FIXTURE_JD} from './fixtures'

type Phase = 'job_analysis' | 'matching'
type MatchCacheRequest<T> = {owner: string; stage: 'matching'; dependency: unknown; sourceDigest: string; timeoutMs?: number;
  compute: (context: {timeoutMs: number; signal: AbortSignal}) => Promise<T>; validate: (value: unknown) => value is T}
function setup(stageCache: Pick<ResumeStageCacheRepository, 'resolve'> = new ResumeStageCacheRepository({pollMs: 1})) {
  const owner = 'matching-regression-' + randomUUID()
  const storage = new MemoryCheckpointStorage(), analysis = new MemoryAnalysisCacheStorage()
  const repository = new V5CheckpointRepository('matching-regression', storage)
  const fixture = createSingleStepFixture()
  const statuses: string[] = []
  const adapter = new V5SingleStepAdapter(repository, fixture.createWorkflow, new V5AnalysisCacheRepository(analysis), {
    resolve: async input => {const result = await stageCache.resolve(input); statuses.push(result.cacheStatus); return result},
  })
  return {owner, storage, analysis, repository, fixture, statuses, adapter}
}

test('guest session owners bypass UUID-keyed stage cache', async () => {
  const repository = new ResumeStageCacheRepository({pollMs: 1})
  let computed = 0
  const result = await repository.resolve({
    owner: 'guest:' + randomUUID(),
    stage: 'matching',
    dependency: {jd: 'guest'},
    sourceDigest: 'a'.repeat(64),
    compute: async () => { computed += 1; return {state: 'matched' as const} },
    validate: (value): value is {state: 'matched'} => Boolean(value && typeof value === 'object'
      && (value as {state?: string}).state === 'matched'),
  })
  expect(result.cacheStatus).toBe('disabled')
  expect(computed).toBe(1)
})

test('match-only executes P02/P03 with ordered callbacks and no writing stage', async () => {
  const {createWorkflow, versions} = createSingleStepFixture()
  const extraction = await createWorkflow().extractResume({resumeMarkdown: FIXTURE_RESUME})
  const phases: Array<{phase: Phase; calls: number}> = []
  const matching = await createWorkflow().matchResume({resumeMarkdown: FIXTURE_RESUME, jobDescription: FIXTURE_JD,
    onMatchingPhase: phase => {phases.push({phase, calls: versions.length})}}, extraction)
  expect(phases).toEqual([{phase: 'job_analysis', calls: 1}, {phase: 'matching', calls: 2}])
  expect(versions.map(version => version.match(/-p[0-9]+[a-z]?-/)?.[0])).toEqual(['-p01-', '-p02-', '-p03-'])
  expect(matching.stepStatuses.map(step => step.stepName)).toEqual(['v5_p02_job_extract', 'v5_p03_match'])
  expect(matching).not.toHaveProperty('artifact')
  expect(matching).not.toHaveProperty('completionDocument')
})

test('cache hit and coalesced matches both emit job_analysis then matching without duplicate calls', async () => {
  let calls = 0
  const statuses: string[] = []
  const fixture = createSingleStepFixture()
  const extraction = await fixture.createWorkflow().extractResume({resumeMarkdown: FIXTURE_RESUME})
  const artifact = await fixture.createWorkflow().matchResume({resumeMarkdown: FIXTURE_RESUME, jobDescription: FIXTURE_JD}, extraction)
  const cacheMock: Pick<ResumeStageCacheRepository, 'resolve'> = {
    async resolve<T>(input: MatchCacheRequest<T>) {
      calls += 1
      const value = artifact as unknown as Awaited<T> & object
      expect(input.validate(value)).toBe(true)
      const cacheStatus = calls === 1 ? 'hit' as const : 'coalesced' as const
      statuses.push(cacheStatus)
      return {value, cacheStatus}
    },
  }
  const {owner, adapter} = setup(cacheMock)
  const analysis = await adapter.analyze(FIXTURE_RESUME, owner)
  const phases: Phase[][] = [[], []]
  await Promise.all([0, 1].map(index => adapter.match(analysis.data.structured_resume, FIXTURE_JD, owner,
    {onPhase: phase => {phases[index].push(phase)}})))
  expect(statuses).toEqual(['hit', 'coalesced'])
  expect(phases).toEqual(Array.from({length: 2}, () => ['job_analysis', 'matching']))
  expect(fixture.versions).toHaveLength(3)
})

test('fresh P01 random context reuses matching artifacts and a prior matching capability for the same owner/source', async () => {
  const {owner, adapter, analysis, repository, fixture, statuses} = setup()
  const first = await adapter.analyze(FIXTURE_RESUME, owner)
  const matching = await adapter.match(first.data.structured_resume, FIXTURE_JD, owner)
  analysis.rows.clear() // Force a genuine P01 execution, not only a refreshed cache token.
  const second = await adapter.analyze(FIXTURE_RESUME, owner)
  expect(second.data.structured_resume._v5_context).not.toBe(first.data.structured_resume._v5_context)
  const firstRow = await repository.load(first.data.structured_resume._v5_context, owner)
  const secondRow = await repository.load(second.data.structured_resume._v5_context, owner)
  const firstExtraction = (firstRow.payload as {extraction: V5ResumeExtractionResult}).extraction
  const secondExtraction = (secondRow.payload as {extraction: V5ResumeExtractionResult}).extraction
  expect(secondExtraction.canonicalSourceDocument.documentId).not.toBe(firstExtraction.canonicalSourceDocument.documentId)
  const reused = await adapter.match(second.data.structured_resume, FIXTURE_JD, owner)
  expect(reused.runId).toBe(matching.runId)
  expect(statuses).toEqual(['miss', 'hit'])
  expect(fixture.versions).toHaveLength(4)
  const generated = await adapter.generate(second.data.structured_resume, matching.data, owner)
  expect(generated.data.optimized_resume).toContain('参与团队产品迭代')
  expect(fixture.versions).toHaveLength(5)
  expect(fixture.versions[4]).toContain('-p06c-entry-')
})

test('matching capability reuse rejects foreign owners/sources, expired parents and changed fingerprints', async () => {
  const {owner, adapter, analysis, storage, fixture} = setup()
  const first = await adapter.analyze(FIXTURE_RESUME, owner)
  const matching = await adapter.match(first.data.structured_resume, FIXTURE_JD, owner)
  analysis.rows.clear()
  const second = await adapter.analyze(FIXTURE_RESUME, owner)
  const foreign = await adapter.analyze(FIXTURE_RESUME, owner + '-foreign')
  await expect(adapter.generate(foreign.data.structured_resume, matching.data, owner + '-foreign')).rejects.toBeInstanceOf(V5CheckpointError)
  const otherSource = await adapter.analyze(FIXTURE_RESUME + '\n', owner)
  await expect(adapter.generate(otherSource.data.structured_resume, matching.data, owner)).rejects.toBeInstanceOf(V5CheckpointError)

  const parentId = createDigest(first.data.structured_resume._v5_context)
  const currentId = createDigest(second.data.structured_resume._v5_context)
  const matchingId = createDigest(matching.data.jd_structure._v5_context)
  const mutations = [
    {id: parentId, field: 'stageFingerprint'}, {id: currentId, field: 'stageFingerprint'},
    {id: matchingId, field: 'stageFingerprint'}, {id: parentId, field: 'sourceDigest'},
    {id: matchingId, field: 'sourceDigest'},
  ]
  for (const {id, field} of mutations) {
    const original = structuredClone(storage.rows.get(id)!)
    storage.rows.set(id, {...original, payload: {...original.payload as Record<string, unknown>, [field]: 'changed'}})
    await expect(adapter.generate(second.data.structured_resume, matching.data, owner)).rejects.toBeInstanceOf(V5CheckpointError)
    storage.rows.set(id, original)
  }
  for (const id of [parentId, currentId, matchingId]) {
    const original = structuredClone(storage.rows.get(id)!)
    storage.rows.set(id, {...original, expires_at: '2000-01-01T00:00:00.000Z'})
    await expect(adapter.generate(second.data.structured_resume, matching.data, owner)).rejects.toBeInstanceOf(V5CheckpointError)
    storage.rows.set(id, original)
  }
  await expect(new V5CheckpointRepository('other-release', storage).load(matching.data.jd_structure._v5_context, owner)).rejects.toBeInstanceOf(V5CheckpointError)
  expect(fixture.versions.some(version => version.includes('-p06c-'))).toBe(false)
})
