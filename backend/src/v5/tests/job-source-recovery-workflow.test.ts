import {expect, test} from 'bun:test'
import type {ChatCompletionInput, LlmProvider} from '@/providers/llm-provider'
import {toMatchAnalysis} from '@/v5/main/compatibility'
import {V5ResumeOptimizationWorkflow} from '@/v5/main/workflow'
import type {SourceBlock} from '@/v5/types'
import {ENTRY_WRITING_POLICY} from '@/v5/writing/entries'
import {FIXTURE_JD, FIXTURE_RESUME} from './fixtures'
import {createSingleStepFixture} from './single-step-fixtures'
import {createTargetingFixture} from './targeting-fixtures'

type MatchingPayload = {
  canonicalJobDocument?: {blocks: Array<Pick<SourceBlock, 'sourceBlockId' | 'text'>>}
  jobExtractionMode?: string
  targets: Array<{id: string; text: string}>
  resumeContext: {facts: Array<{evidenceId: string; claimType: string}>}
}

function createRecoveryWorkflow(firstOutput: string) {
  const stages: string[] = []
  const matchInputs: MatchingPayload[] = []
  const provider: LlmProvider = {complete: async (input: ChatCompletionInput) => {
    const stage = input.promptVersion?.match(/-(p\d+r?)-/u)?.[1] ?? 'unknown'
    stages.push(stage)
    const result = (content: string) => ({provider: 'fake', model: 'fixture', content, finishReason: 'stop', latencyMs: 1})
    if (stage === 'p02') return result(firstOutput)
    if (stage !== 'p03') throw new Error(`Unexpected stage: ${stage}`)
    const raw = input.messages.find(message => message.role === 'user')!.content
      .match(/UNTRUSTED_INPUT_JSON:\n([\s\S]+?)\n\n只返回本阶段/u)![1]!
    const payload: MatchingPayload = JSON.parse(raw).payload
    matchInputs.push(payload)
    const fact = payload.resumeContext.facts.find(item => item.claimType === 'deliverable')!
    return result(JSON.stringify({contractVersion: 'job-fit-map-v2', links: payload.targets.map(target => ({
      targetId: target.id, status: 'transferable', evidenceIds: [fact.evidenceId],
      similarity: '有相邻产品实践。', difference: '业务对象待确认。', expressionAngle: '保留已参与的交付。',
      supportedAspects: [{text: '参与产品交付。', evidenceIds: [fact.evidenceId]}], unprovenAspects: [],
      roleBoundary: '团队参与。', supportRelation: 'domain_transfer',
    })), narratives: [], questions: []}))
  }}
  const workflow = new V5ResumeOptimizationWorkflow({provider, enableDefaultSubscribers: false,
    artifactGenerationMode: 'writer_v1', jobTargetingPolicy: 'job-targeted-v2', entryWritingPolicy: ENTRY_WRITING_POLICY})
  return {workflow, stages, matchInputs}
}

const jobInput = {resumeMarkdown: FIXTURE_RESUME, jobDescription: FIXTURE_JD}

test('a valid P02 response keeps the verified matching path and score', async () => {
  const extraction = await createSingleStepFixture().createWorkflow().extractResume({resumeMarkdown: FIXTURE_RESUME})
  const {workflow, stages, matchInputs} = createRecoveryWorkflow(JSON.stringify(createTargetingFixture().candidate))
  const result = await workflow.matchResume(jobInput, extraction)

  expect(stages).toEqual(['p02', 'p03'])
  expect(matchInputs[0]?.jobExtractionMode).toBeUndefined()
  expect(result.matchScore.score).toEqual(expect.any(Number))
})

test('a readable JD reaches matching when a requirement category is invalid', async () => {
  const singleStep = createSingleStepFixture()
  const extraction = await singleStep.createWorkflow().extractResume({resumeMarkdown: FIXTURE_RESUME})
  const candidate = createTargetingFixture().candidate
  const firstOutput = JSON.stringify({...candidate, requirementCandidates: candidate.requirementCandidates.map((item, index) =>
    index === 0 ? {...item, category: 'made_up_category'} : item)})
  const {workflow, stages, matchInputs} = createRecoveryWorkflow(firstOutput)
  const result = await workflow.matchResume(jobInput, extraction)

  expect(stages).toEqual(['p02', 'p03'])
  expect(matchInputs).toHaveLength(1)
  const input = matchInputs[0]!
  expect(input.jobExtractionMode).toBe('source_recovery')
  expect(input.canonicalJobDocument?.blocks.map(block => block.text)).toEqual(FIXTURE_JD.split('\n'))
  expect(result.jobRequirementBundle.requirementAtoms).toContainEqual(expect.objectContaining({
    verbatimText: '要求熟练使用SQL', category: 'skill',
  }))
  expect(result.matchScore.score).toEqual(expect.any(Number))
  expect(result.matchScore.metadata?.status).toBe('evaluated')
  expect(toMatchAnalysis({...result, resumeEvidenceBundle: extraction.resumeEvidenceBundle}).match_score).toBe(result.matchScore.score)

  const generated = await singleStep.createWorkflow().generateResume(result).catch((cause: unknown) => {
    throw new Error(`Generation failed after ${singleStep.versions.join(', ')}`, {cause})
  })
  expect(generated.state).toBe('succeeded')
  expect(generated.matchScore.score).toBe(result.matchScore.score)
})

test('a malformed P02 response falls back to the JD without inventing required qualifications', async () => {
  const extraction = await createSingleStepFixture().createWorkflow().extractResume({resumeMarkdown: FIXTURE_RESUME})
  const {workflow, stages, matchInputs} = createRecoveryWorkflow('{"category":"博士学历是硬性条件",')
  const jobDescription = `${FIXTURE_JD}\n拥有相关竞赛获奖经历者优先。`
  const result = await workflow.matchResume({...jobInput, jobDescription}, extraction)

  expect(stages).toEqual(['p02', 'p03'])
  const input = matchInputs[0]!
  expect(input.jobExtractionMode).toBe('source_recovery')
  expect(input.canonicalJobDocument?.blocks.map(block => block.text)).toEqual(jobDescription.split('\n'))
  expect(input.targets.length).toBeGreaterThan(0)
  expect(JSON.stringify(input)).not.toContain('博士学历')
  const requirements = result.jobRequirementBundle.requirementAtoms
  expect(requirements.filter(item => item.verbatimText.includes('竞赛获奖'))).toEqual([
    expect.objectContaining({importance: 'nice_to_have', semantics: expect.objectContaining({condition: 'preferred'})}),
  ])
  for (const requirement of requirements) {
    expect(input.canonicalJobDocument?.blocks.find(block => block.sourceBlockId === requirement.sourceBlockId)?.text)
      .toContain(requirement.verbatimText)
  }
  expect(result.matchScore.score).toEqual(expect.any(Number))
  expect(result.matchScore.metadata?.status).toBe('evaluated')
})

test('a well-formed P02 response cannot promote a requirement with a false source quote', async () => {
  const extraction = await createSingleStepFixture().createWorkflow().extractResume({resumeMarkdown: FIXTURE_RESUME})
  const candidate = createTargetingFixture().candidate
  const unrelated = {...candidate.requirementCandidates[1]!, verbatimText: '博士学历是硬性条件',
    normalizedRequirement: '博士学历是硬性条件', category: 'education'}
  const firstOutput = JSON.stringify({...candidate, requirementCandidates: [candidate.requirementCandidates[0], unrelated]})
  const {workflow, stages, matchInputs} = createRecoveryWorkflow(firstOutput)
  const result = await workflow.matchResume(jobInput, extraction)

  expect(stages).toEqual(['p02', 'p03'])
  expect(matchInputs[0]?.jobExtractionMode).toBe('source_recovery')
  expect(JSON.stringify(matchInputs[0])).not.toContain('博士学历')
  expect(JSON.stringify(result.jobRequirementBundle)).not.toContain('博士学历')
  expect(result.jobRequirementBundle.requirementAtoms.some(item => item.verbatimText.includes('SQL'))).toBe(true)
})

test.each([
  ['empty', ' \n\t '],
  ['punctuation only', '！？。----'],
])('a JD with %s is rejected without a model call', async (_name, jobDescription) => {
  const extraction = await createSingleStepFixture().createWorkflow().extractResume({resumeMarkdown: FIXTURE_RESUME})
  const {workflow, stages} = createRecoveryWorkflow('{}')

  await expect(workflow.matchResume({...jobInput, jobDescription}, extraction))
    .rejects.toMatchObject({code: 'V5_JOB_SOURCE_UNREADABLE'})
  expect(stages).toEqual([])
})
