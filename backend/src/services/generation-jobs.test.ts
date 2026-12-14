import {expect, test} from 'bun:test'
import {GenerationJobWorker} from '@/services/generation-jobs'
import type {GenerationJob} from '@/types/generation-job'
import type {ResumeHistoryRecord, SaveResumeHistoryInput} from '@/types'

function createJob(): GenerationJob {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    user_id: 'user-1',
    status: 'running',
    stage: 'analysis',
    background: false,
    read_at: null,
    confirmed_at: null,
    history_id: null,
    error: null,
    created_at: '2026-10-13T12:00:00.000Z',
    updated_at: '2026-10-13T12:00:01.000Z',
    lease_token: 'lease-token',
    lease_expires_at: '2026-10-13T12:05:00.000Z',
    quota_charged: false,
    payload: {
      input: {
        resume_markdown: '# Jeremy Smith\n\n## Experience',
        jd_text: '岗位职责：负责前端架构与交付',
        company: 'OpenAI',
        position: '前端工程师',
        location: '上海',
      },
    },
  }
}

const analysis = {
  quality_score: 88,
  structured_resume: {
    personal_info: {name: 'Jeremy Smith'},
    education: [],
    experience: [],
    projects: [],
    skills: {hard_skills: [], soft_skills: []},
  },
  strengths: [],
  weaknesses: [],
  suggestions: [],
  capability_summary: '',
}

const matching = {
  match_score: 91,
  hard_requirements_match: {TypeScript: true},
  skill_match: {matched: ['TypeScript'], missing: []},
  experience_match: '具备相关经验',
  optimization_suggestions: ['补充量化结果'],
}

const optimized = {
  optimized_resume: '# Jeremy Smith\n\n## Optimized',
  changes_summary: ['突出架构能力'],
  improvement_score: 4,
}

const interview = {
  questions: ['请介绍一次架构优化'],
  story_recommendations: [],
  follow_up_questions: [],
}

test('worker persists initial resume once then CAS merges interview metadata', async () => {
  let job = createJob()
  const historyInputs: SaveResumeHistoryInput[] = []
  const repository = {
    patch: async (
      _userId: string,
      _id: string,
      changes: Partial<GenerationJob>,
    ) => {
      job = {...job, ...changes}
      return job
    },
    renew: async () => job,
    quota: async () => undefined,
    claim: async () => null,
    create: async () => job,
    get: async () => job,
    list: async () => [job],
  }
  let savedRecord:ResumeHistoryRecord|null=null
  const histories = {
    saveGenerated: async (_context: unknown, _jobId: string, _inputDigest: string, input: SaveResumeHistoryInput) => {
      historyInputs.push(input)
      savedRecord={...input,id:input.id??`JD-${job.id}`,optimized_content:input.optimized_content} as unknown as ResumeHistoryRecord
      return savedRecord
    },
    updateGenerationMetadata: async (_context: unknown, previous: ResumeHistoryRecord, metadata: unknown, progress: ResumeHistoryRecord['progress']) => {
      historyInputs.push({id:previous.id,process_result:metadata,progress} as unknown as SaveResumeHistoryInput)
      savedRecord={...previous,process_result:metadata,progress} as ResumeHistoryRecord
      return savedRecord
    },
    list: async () => [],
    findById: async () => savedRecord,
    findGenerated: async () => savedRecord,
    delete: async () => true,
    clear: async () => 0,
  }
  const adapter = {
    analyze: async () => ({data: analysis, cache: {status: 'miss'}}),
    match: async () => ({data: matching}),
    generate: async () => ({data: optimized}),
    interview: async () => ({data: interview}),
  }
  const worker = new GenerationJobWorker(
    repository as never,
    adapter as never,
    histories as never,
  )

  await worker.execute(createJob())

  expect(historyInputs).toHaveLength(2)
  expect(historyInputs[0].id).toBe(`JD-${job.id}`)
  expect(historyInputs[0].process_result).toMatchObject({analysis,optimized})
  expect((historyInputs[0].process_result as {matching?:{match_score?:number}}).matching?.match_score).toBe(matching.match_score)
  expect(historyInputs[0].progress).toEqual({
    analysis: 'done',
    matching: 'done',
    optimized: 'done',
    interview: 'pending',
  })
  const finalResult = historyInputs.at(-1)?.process_result as {
    analysis?: typeof analysis
    matching?: {match_score?: number}
    optimized?: typeof optimized
    interview?: typeof interview
  }
  expect(finalResult).toMatchObject({analysis, optimized, interview})
  expect(finalResult.matching?.match_score).toBe(matching.match_score)
  expect(job.status).toBe('completed')
  expect(job.history_id).toBe(`JD-${job.id}`)
})
