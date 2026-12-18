import {expect, test} from 'bun:test'
import {publicResumeHistory} from '@/routes/resume-history'
import type {ResumeHistoryRecord} from '@/types'
import {resolveRequirementAnalysis} from './portrait'
import {projectJobAnalysis} from '@/shared/job-analysis'

const jd = '产品经理\n负责对接美方PM与内部交付团队，推进需求澄清与优先级确认。\n本科及以上学历，3年及以上相关经验；美国客户项目经验优先。'

test('history read repairs missing portraits without mutating persisted scores, document or judgments', () => {
  const matching = {match_score: 52, score_status: 'evaluated', weakness_details: [{id: 'G1', weakness: '需确认交付经历'}]}
  const record: ResumeHistoryRecord = {id: 'owned-history', position: '产品经理', company: '测试公司', name: '测试用户',
    created_at: '2026-12-01', updated_at: '2026-12-01', quality_score: 80, match_score: 52, tags: [], resume_content: '# 本地简历', jd_content: jd,
    optimized_content: '# 已生成的正文', process_result: {matching}}
  const before = structuredClone(record)
  const projected = publicResumeHistory(record)
  const process = projected.process_result as {matching: typeof matching & {requirement_analysis: ReturnType<typeof resolveRequirementAnalysis>}}
  expect(process.matching.requirement_analysis.portraitStatus).toBe('recovered')
  expect(process.matching.requirement_analysis.portrait?.text).toContain('推进需求澄清与优先级确认')
  const {requirement_analysis: _analysis, ...rest} = process.matching
  expect(rest).toEqual(projectJobAnalysis(matching))
  expect(projected.match_score).toBe(52)
  expect(projected.optimized_content).toBe(record.optimized_content)
  expect(record).toEqual(before)
  expect(publicResumeHistory(projected)).toEqual(projected)
  const empty = publicResumeHistory({...record, jd_content: ''})
  expect((empty.process_result as typeof process).matching.requirement_analysis.portraitStatus).toBe('legacy_basis_missing')
})
