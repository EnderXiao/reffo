import {expect, test} from 'bun:test'
import {canonicalizeSourceDocument} from '../canonical-source'
import {calculateV5MatchScore} from '../match-score'
import {projectLegacyMatch} from '../targeting/fit'
import type {RequirementJudgmentBundle} from '../targeting/judgments'
import {createTargetingFixture} from './targeting-fixtures'

type State = RequirementJudgmentBundle['items'][number]['status']
type Row = {text: string; state: State; proof?: string; group?: string; or?: string}
const rows = (state: State, size: number): Row[] => Array.from({length: size}, (_, i) => ({
  text: '参与项目' + i, state, proof: state === 'not_met' ? '从未参与项目' + i : undefined,
}))

function example(requirements: Row[], heading = '岗位职责') {
  const f = createTargetingFixture()
  const match = projectLegacyMatch(f.fit, f.targets, f.resume, f.job)
  const document = canonicalizeSourceDocument([heading, ...requirements.map(r => r.text)].join('\n')).canonicalDocument
  const base = f.job.requirementAtoms[0]!
  const judgment = match.judgmentBundle!.items[0]!
  f.job.requirementAtoms = requirements.map((r, index) => {
    const block = document.blocks[index + 1]!
    return {...base, requirementId: String(index), sourceBlockId: block.sourceBlockId,
      sourceSpan: {start: block.canonicalStart, end: block.canonicalEnd}, verbatimText: r.text,
      logicOperator: r.or ? 'or' as const : null, logicGroupId: r.or ?? null,
      semantics: {...base.semantics!, scoringGroupId: r.group ?? String(index)}}
  })
  match.judgmentBundle!.items = requirements.map((r, index) => {
    const atom = {...f.business, evidenceId: 'proof-' + index, verbatimText: r.proof ?? f.business.verbatimText}
    f.resume.evidenceAtoms.push(atom)
    return {...judgment, requirementId: String(index), status: r.state, conflict: null,
      evidenceIds: r.state === 'unproven' && !r.proof ? [] : [atom.evidenceId]}
  })
  const input = {resume: f.resume, job: f.job, match}
  return {input, document, score: () => calculateV5MatchScore(input, document, 'v4')}
}

test('v4 reproduces the four approved aggregates and distinguishes zero from insufficient material', () => {
  for (const [direct, partial, unmet, unknown, expected] of [
    [1, 10, 0, 6, 68], [1, 6, 0, 4, 69], [1, 9, 0, 1, 76], [8, 8, 0, 2, 85],
    [0, 4, 0, 0, 75], [0, 0, 4, 0, 0], [1, 1, 3, 0, 35], [2, 0, 0, 4, 67],
    [1, 0, 0, 9, null], [2, 0, 0, 5, null], [0, 0, 0, 5, null], [1, 0, 0, 0, null],
    [1, 2, 1, 1, 59], [1, 7, 2, 2, 60], [2, 1, 1, 0, 69], [1, 4, 0, 3, 70],
    [2, 1, 0, 2, 79], [2, 9, 0, 0, 80], [2, 0, 0, 1, 89], [5, 2, 0, 1, 90],
  ] as const) {
    const value = example([...rows('direct', direct), ...rows('transferable_or_partial', partial),
      ...rows('not_met', unmet), ...rows('unproven', unknown)]).score()
    expect(value).toMatchObject({formulaVersion: 'match-score-v4', score: expected})
  }
})

test('hard qualifications require contrary evidence and alternatives are assessed together', () => {
  const score = (...extra: Row[]) => example([...rows('direct', 8), ...extra]).score()
  const license: Row = {text: '必须持有有效驾驶执照', state: 'unproven'}
  expect(score(license).score).toBe(89)
  expect(score({...license, proof: '驾驶执照已过期'})).toMatchObject({score: 59, metadata: {capReason: 'unmet_qualification'}})
  expect(score({...license, proof: '驾驶执照已过期，后已续期'}).score).toBe(89)
  expect(score({...license, state: 'not_met', proof: '会计执照已过期'}).score).toBe(89)
  const unmet: Row = {text: '必须具备本科及以上学历', state: 'not_met', proof: '最高学历为大专', or: '资格'}
  expect(score(unmet).score).toBe(59)
  expect(score(unmet, {...license, or: '资格'}).score).toBe(89)
  expect(score(unmet, {...license, or: '资格', state: 'direct'}).score).toBe(100)
})

test('only source-confirmed preferences are omitted, including in recovery data', () => {
  const score = example([
    {text: '负责优先级管理', state: 'direct'}, {text: '优先处理客户投诉', state: 'direct'},
    {text: '有海外经验者优先', state: 'not_met'}, {text: '要求做需求调研，有海外经验者优先', state: 'transferable_or_partial'},
  ])
  for (const atom of score.input.job.requirementAtoms) atom.importance = 'nice_to_have'
  expect(score.score()).toMatchObject({score: 89, metadata: {counts: {direct: 2, unproven: 1, not_met: 0}}})
  expect(example(rows('direct', 2), '## 加分项').score().metadata?.status).toBe('insufficient_job')
  const duplicate = example([{text: '1-3年', state: 'direct', group: 'years'},
    {text: '3年以上产品相关经验', state: 'unproven', group: 'years'}, ...rows('direct', 2)])
  expect(duplicate.score().metadata?.counts).toEqual({direct: 2, transferable_or_partial: 0, not_met: 0, unproven: 1})
})

test('shadow retains the old public score and only records the comparison internally', () => {
  const f = example(rows('transferable_or_partial', 3))
  const prior = calculateV5MatchScore(f.input, f.document, 'v3')
  const shadow = calculateV5MatchScore(f.input, f.document, 'shadow')
  expect(shadow.score).toBe(prior.score)
  expect(shadow.formulaVersion).toBe('match-score-v3')
  expect(shadow.metadata?.shadowV4?.score).toBe(75)
})
