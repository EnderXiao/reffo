import {describe, expect, test} from '@jest/globals'
import type {GenerationTask} from '@/services/backgroundGeneration'
import {isNewGenerationResultRevision, getGenerationFailureStage, isPersistedGenerationHistoryId, mergeGenerationSnapshotResult} from '../generationSnapshot'
import type {ProcessResult} from '@/types'

const task: GenerationTask = {id: 'job', status: 'failed', stage: 'interview', progress: {analysis: 'done', matching: 'done', optimized: 'done', interview: 'failed'}, background: false, read_at: null, confirmed_at: null, history_id: null, company: '', position: '', location: '', score: null, error: null, created_at: '', updated_at: ''}
const result = {analysis: {quality_score: 0, strengths: [], weaknesses: [], suggestions: [], capability_summary: '', structured_resume: {personal_info: {name: ''}, education: [], experience: [], projects: [], skills: {hard_skills: [], soft_skills: []}}}, matching: {match_score: null, hard_requirements_match: [], skill_match: {matched_skills: [], missing_skills: [], match_percentage: 0}, experience_match: {years_required: 0, years_actual: 0, relevant_experience: [], match_percentage: 0}, optimization_suggestions: []}, optimized: {optimized_resume: 'server', changes_summary: [], improvement_score: 0}, interview: {questions: [], story_recommendations: [], follow_up_questions: []}} satisfies ProcessResult

describe('unified generation result snapshots', () => {
  test('accepts only strictly newer revisions, including repeated event revisions', () => {
    expect(isNewGenerationResultRevision(3, 4)).toBe(true)
    expect(isNewGenerationResultRevision(4, 4)).toBe(false)
    expect(isNewGenerationResultRevision(4, 2)).toBe(false)
  })

  test('projects interview failure independently from a ready resume', () => {
    expect(getGenerationFailureStage(task)).toBe('interview')
    expect(task.progress?.optimized).toBe('done')
  })

  test('rejects guest and provisional job IDs as stored history', () => {
    expect(isPersistedGenerationHistoryId('history-123')).toBe(true)
    expect(isPersistedGenerationHistoryId('GUEST-job-1')).toBe(false)
    expect(isPersistedGenerationHistoryId('JOB-job-1')).toBe(false)
    expect(isPersistedGenerationHistoryId(null)).toBe(false)
  })

  test('preserves a local dirty edit over a newer server projection', () => {
    const current: ProcessResult = {...result, optimized: {...result.optimized, optimized_resume: 'local dirty edit'}}
    expect(mergeGenerationSnapshotResult(current, result, true).optimized.optimized_resume).toBe('local dirty edit')
    expect(mergeGenerationSnapshotResult(current, result, false).optimized.optimized_resume).toBe('server')
  })
})
