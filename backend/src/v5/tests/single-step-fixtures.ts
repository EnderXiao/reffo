import { v5FixtureEntry } from './entry-skeleton-fixtures'
import { expect } from 'bun:test'
import type { LlmProvider } from '@/providers/llm-provider'
import { createResumeFixture, FIXTURE_RESUME, FIXTURE_JD } from '@/v5/tests/fixtures'
import { createTargetingFixture } from '@/v5/tests/targeting-fixtures'
import { V5ResumeOptimizationWorkflow } from '@/v5/main/workflow'
import { ENTRY_WRITING_POLICY, type entryWritingPayload } from '@/v5/writing/entries'
import type { JobTarget } from '@/v5/targeting/profile'

type Payload = Partial<ReturnType<typeof entryWritingPayload>> & {
  resumeEvidenceBundle?: import('@/v5/types').ResumeEvidenceBundle
  jobRequirementBundle?: import('@/v5/types').JobRequirementBundle
  targets: JobTarget[]
  resumeContext: { facts: Array<{ evidenceId: string; claimType: string }> }
}

export function createSingleStepFixture(options: { inlineGap?: boolean; reverseFollowUps?: boolean } = {}) {
  const versions: string[] = []
  const interviewInputs: unknown[] = []
  const provider: LlmProvider = { complete: async input => {
    const version = input.promptVersion!
    versions.push(version)
    const source = input.messages.find(m => m.role === 'user')!.content.match(/UNTRUSTED_INPUT_JSON:\n([\s\S]+?)\n\n只返回本阶段/)![1]
    const payload: Payload = JSON.parse(source).payload
    let value: unknown
    if (version.includes('-p01-')) value = createResumeFixture().candidate
    else if (version.includes('-p02-')) value = createTargetingFixture().candidate
    else if (version.includes('-p03-')) {
      const fact = payload.resumeContext.facts.find(f => f.claimType === 'deliverable')!
      value = { contractVersion: 'job-fit-map-v2', links: payload.targets.map(target => ({
        targetId: target.id, status: 'transferable', evidenceIds: [fact.evidenceId],
        similarity: '具有相邻产品实践。', difference: '尚不等于完整岗位经验。', expressionAngle: '突出已有交付。',
        supportedAspects: [{text: '参与产品交付。', evidenceIds: [fact.evidenceId]}],
        unprovenAspects: [{text: '目标业务环境', reason: '尚未提供相同业务环境的实践。'}],
        roleBoundary: '团队参与。', supportRelation: 'domain_transfer',
      })), narratives: [], questions: [] }
    } else if (version.includes('-p04-')) {
      value = {schemaVersion: '5.0.0', selectedProfileId: 'conservative', selectedPolicyId: 'conservative', confidence: 'low', basis: []}
    } else if (version === '5.7.0-p06c-entry-routed-v6-r12') {
      expect(input.onContentDelta).toBeFunction()
      expect(input.maxOutputTokens).toBe(7200)
      expect(input.maxProviderAttempts).toBe(1)
      expect(input.maxProviderModels).toBe(1)
      expect(payload.entries).toBeDefined()
      value = { contractVersion: ENTRY_WRITING_POLICY, entries: payload.entries!.map(entry => {
        const fact = entry.facts.find(f => entry.coreEvidenceIds.includes(f.evidenceId)) ?? entry.facts[0]
        const paragraphs = entry.section === 'experience'
          ? [{ role: 'contribution', text: '参与团队产品迭代。', evidenceIds: [fact.evidenceId] },
            { role: 'outcome', text: '团队交付3个功能。', evidenceIds: [fact.evidenceId] }]
          : [{ role: 'detail', text: fact.text, evidenceIds: [fact.evidenceId] }]
        const written = v5FixtureEntry({ entryId: entry.entryId, paragraphs }, entry)
        if (options.inlineGap && entry.section === 'experience') {
          return {...written,
            detailAssessments: [{detailId: 'fixture-role-detail', element: 'responsibility' as const, detailKind: 'role_detail' as const,
              subject: '产品迭代', anchorEvidenceIds: [fact.evidenceId], targetTaskIds: [], sourceState: 'missing' as const,
              answerEvidenceIds: [], expressionState: 'underspecified' as const, decision: 'supplement' as const,
              reason: '来源没有明确本人承担的具体分工。', benefit: '说明本人职责边界。'}],
            paragraphs: written.paragraphs.map((paragraph, index) => index ? paragraph : {...paragraph, segments: [
              {kind: 'fact', text: '参与团队产品迭代', evidenceIds: [fact.evidenceId]},
              {kind: 'optional_gap_clause', detailId: 'fixture-role-detail', template: 'role_detail', hint: '补上你负责的关键环节，让招聘者看清你的个人贡献。'},
              {kind: 'fact', text: '。', evidenceIds: [fact.evidenceId]},
            ]}),
          }
        }
        return written
      }) }
      let content = JSON.stringify(value)
      for (let i = 0; i < content.length; i += 9) input.onContentDelta!(content.slice(i, i + 9))
      return { provider: 'fake', model: 'fixture', content, latencyMs: 1, physicalAttempts: 1,
        inputTokens: 30, outputTokens: 50, finishReason: 'stop' }
    } else if (version.includes('-p10-') || version.includes('-p10r-')) {
      const repair = version.includes('-p10r-')
      const repairPayload = repair ? payload as unknown as { originalEnvelope: { payload: Payload }; validationIssues: unknown[] } : undefined
      if (repairPayload) expect(repairPayload.validationIssues).toEqual([0, 1, 2].map(index => expect.objectContaining({
        code: 'INTERVIEW_FOLLOW_UP_DIRECTION_INVALID', outputPath: `followUpQuestions[${index}].question`,
      })))
      const interviewPayload = repairPayload?.originalEnvelope.payload ?? payload
      interviewInputs.push(interviewPayload)
      const bundle = interviewPayload.resumeEvidenceBundle!
      const fact = bundle.evidenceAtoms.find(f => f.claimType === 'deliverable')!
      const requirement = interviewPayload.jobRequirementBundle!.requirementAtoms[0].requirementId
      const followUps = options.reverseFollowUps && !repair ? [
        '你如何判断视觉方案是否值得上线？请结合验证项目中的一次取舍说明你的判断标准。',
        '在道路危险源定位项目中，你当时如何决定哪些变量固定、哪些允许变化？',
        '你有论文发表记录。请说明你在这些工作中的具体贡献与作者位次。',
      ] : [1, 2, 3].map(i => `岗位的第${i}项成功标准是什么？`)
      value = {schemaVersion: '5.0.0',
        questions: ['core_task', 'project_deep_dive', 'gap_or_transfer', 'context_scenario'].map(category => ({
          question: '你如何参与产品迭代？', category, relatedRequirementIds: [requirement], relatedEvidenceIds: [fact.evidenceId],
          preparationFocus: '说明自己的贡献', assumptionContextIds: [],
        })), storyRecommendations: [{title: '产品迭代', scopeId: fact.sourceScopeId, evidenceIds: [fact.evidenceId], requirementLinks: [{requirementId: requirement, evidenceIds: [fact.evidenceId], focus: '用产品交付说明岗位要求的迭代经验'}],
          background: fact.verbatimText, knownResult: null, preparationGap: '准备真实反馈', storytellingApproach: [
            '从这次产品迭代的需求背景切入，先确认自己参与的具体环节及团队分工。',
            '围绕参与团队交付3个功能，准备需求取舍和协作记录，说明本人具体贡献如何支持产品规划工作。',
            '用团队交付的功能收束，保留参与归因；实际业务效果需补充可核验反馈，不把功能交付等同于业绩提升。',
          ]}],
        followUpQuestions: followUps.map(question => ({question, purpose: '了解职责',
          relatedRequirementIds: [requirement], assumptionContextIds: []})),
      }
    } else throw new Error('UNEXPECTED_MODEL_STAGE')
    return { provider: 'fake', model: 'fixture', content: JSON.stringify(value), latencyMs: 1, physicalAttempts: 1 }
  } }

  const createWorkflow = () => new V5ResumeOptimizationWorkflow({ provider, enableDefaultSubscribers: false,
    artifactGenerationMode: 'writer_v1', jobTargetingPolicy: 'job-targeted-v1', entryWritingPolicy: ENTRY_WRITING_POLICY })
  return {createWorkflow, versions, interviewInputs}
}
