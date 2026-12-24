import { describe, expect, test } from 'bun:test'
import { buildInterviewContext } from '@/v5/interview-context'
import { compileV5Prompt } from '@/v5/prompt-compiler'
import { createV5ResultFixture } from '@/v5/tests/fixtures'
import { validateInterviewPreparation } from '@/v5/validators'
import type { EvidenceAtom, InterviewPreparation } from '@/v5/types'

describe('P10 evidence context', () => {
  test('provides questions and follow-ups without fabricated stories for materials without interview practice evidence', () => {
    const result = createV5ResultFixture()
    const full = buildInterviewContext(result)
    expect(full.hasStoryEvidence).toBe(true)
    result.resumeEvidenceBundle.evidenceAtoms = result.resumeEvidenceBundle.evidenceAtoms.filter(atom => atom.claimType === 'skill')
    const sparse = buildInterviewContext(result)
    expect(sparse.hasStoryEvidence).toBe(false)
    const value = {schemaVersion: '5.0.0', storyRecommendations: [],
      questions: (['core_task', 'project_deep_dive', 'gap_or_transfer', 'context_scenario'] as const).map(category => ({
        category, question: '能否举出真实例子？', relatedRequirementIds: [], relatedEvidenceIds: [], preparationFocus: '准备本人真实实践', assumptionContextIds: [],
      })),
      followUpQuestions: Array.from({length: 3}, () => ({
        question: '如何评价该岗位的交付？', purpose: '了解验收标准', relatedRequirementIds: [], assumptionContextIds: [],
      })),
    }
    for (const component of ['P10', 'P10R'] as const) {
      const envelopeFor = (context: typeof sparse) => component === 'P10'
        ? {payload: context} : {payload: {originalEnvelope: {payload: context}, currentOutput: sparse}}
      expect(compileV5Prompt({component, envelope: envelopeFor(sparse)}).schema.safeParse(value).success).toBe(true)
      expect(compileV5Prompt({component, envelope: envelopeFor(full)}).schema.safeParse(value).success).toBe(false)
    }
    const checked = validateInterviewPreparation({preparation: value as InterviewPreparation, artifact: result.artifact,
      resume: result.resumeEvidenceBundle, job: result.jobRequirementBundle, match: result.matchAnalysis})
    expect(checked.passed).toBe(true)
  })
  test('explicit story options partition references by their real source scope',()=>{
    const result=createV5ResultFixture(), context=buildInterviewContext(result)
    const atoms=context.resumeEvidenceBundle.evidenceAtoms
    expect(context.resumeEvidenceBundle.storyScopeOptions.length).toBeGreaterThan(0)
    for(const group of context.resumeEvidenceBundle.storyScopeOptions) {
      expect(group.evidenceIds.every(id=>atoms.find(atom=>atom.evidenceId===id)?.sourceScopeId===group.scopeId)).toBe(true)
      expect(group.citationRule).toContain('同公司任职')
    }
    expect(context.resumeEvidenceBundle.storyScopeOptions.flatMap(group=>group.evidenceIds).sort()).toEqual(atoms.map(atom=>atom.evidenceId).sort())
  })
  test('excludes source-only gap evidence from interview facts while preserving the gap as unproven', () => {
    const result = createV5ResultFixture()
    const source = result.resumeEvidenceBundle.evidenceAtoms.find(atom => atom.claimType === 'deliverable')!
    const gapFact: EvidenceAtom = { ...source, evidenceId: 'gap-only', verbatimText: '参与调研；提升比例待确认。',
      qualifiers: ['参与', '待确认'], numericAtoms: [{ raw: '10%', valueText: '10', unit: '%', qualifier: '待确认', period: null, ownerScope: source.sourceScopeId }],
      status: 'source_qualified', riskFlags: ['uncertain', 'team_attribution', 'future_or_planned'] }
    result.resumeEvidenceBundle.evidenceAtoms.push(gapFact)
    result.matchAnalysis.gaps.push({ gapId: 'gap-local', requirementIds: [], evidenceType: 'implicit_evidence', priority: 'high',
      evidenceIds: [gapFact.evidenceId], impact: '目前只能证明参与调研。', safeHandling: '保留参与和指标待确认边界。' })
    const context = buildInterviewContext(result)
    expect(context.resumeEvidenceBundle.evidenceAtoms.some(item => item.evidenceId === gapFact.evidenceId)).toBe(false)
    expect(context.matchAnalysis.gaps.at(-1)?.evidenceIds).toEqual([])
    const ids = new Set(context.resumeEvidenceBundle.evidenceAtoms.map(item => item.evidenceId))
    expect(context.artifact.claims.flatMap(item => item.evidenceIds).every(id => ids.has(id))).toBe(true)
    expect(context.matchAnalysis.gaps.flatMap(item => item.evidenceIds).every(id => ids.has(id))).toBe(true)
    expect(context.artifact).not.toHaveProperty('markdown')
    expect(context.resumeEvidenceBundle).not.toHaveProperty('qualityAssessment')
    expect(context.resumeEvidenceBundle).not.toHaveProperty('identity')
    expect(context.resumeEvidenceBundle.evidenceAtoms.every(atom => !('normalizedClaim' in atom))).toBe(true)
    expect(context.resumeEvidenceBundle.evidenceAtoms.every(atom => !('sourceDocumentHash' in atom))).toBe(true)
    expect(result.artifact).toHaveProperty('markdown')
  })

  test('rejects interview questions and stories that cite source evidence omitted from the delivered resume', () => {
    const result = createV5ResultFixture()
    const template = result.resumeEvidenceBundle.evidenceAtoms.find(atom => atom.claimType === 'deliverable')!
    const omitted: EvidenceAtom = {...template, evidenceId: 'source-only-interview-fact',
      verbatimText: '設計店長AI輔導系統並形成推課方案。', claimType: 'action'}
    result.resumeEvidenceBundle.evidenceAtoms.push(omitted)
    const context = buildInterviewContext(result)
    expect(context.resumeEvidenceBundle.evidenceAtoms.some(atom => atom.evidenceId === omitted.evidenceId)).toBe(false)
    expect(context.artifact.claims.flatMap(claim => claim.evidenceIds)).not.toContain(omitted.evidenceId)
    const preparation: InterviewPreparation = {schemaVersion: '5.0.0', questions: [{
      category: 'project_deep_dive', question: '你在店长AI辅导系统中做了什么？', relatedRequirementIds: [],
      relatedEvidenceIds: [omitted.evidenceId], preparationFocus: '准备真实项目边界。', assumptionContextIds: [],
    }], storyRecommendations: [{title: '店长AI辅导系统', scopeId: omitted.sourceScopeId,
      evidenceIds: [omitted.evidenceId], background: omitted.verbatimText, knownResult: null,
      preparationGap: '核对本人职责。'}], followUpQuestions: []}
    const issues = validateInterviewPreparation({preparation, artifact: result.artifact, resume: result.resumeEvidenceBundle,
      job: result.jobRequirementBundle, match: result.matchAnalysis}).issues
    expect(issues.filter(issue => issue.code === 'INTERVIEW_UNDELIVERED_EVIDENCE')).toHaveLength(2)
  })

  test('does not leak omitted project names through match narratives or partially supported topics', () => {
    const result = createV5ResultFixture()
    const delivered = result.resumeEvidenceBundle.evidenceAtoms.find(atom => atom.claimType === 'deliverable')!
    const omitted: EvidenceAtom = {...delivered, evidenceId: 'omitted-project-fact',
      verbatimText: '参与店长AI辅导系统策略推荐。', claimType: 'action'}
    result.resumeEvidenceBundle.evidenceAtoms.push(omitted)
    result.matchAnalysis.requirementMatches[0]!.rationale = '店长AI辅导系统经历可对应岗位要求。'
    result.matchAnalysis.strengths.push({strengthId: 'omitted-project-strength', requirementIds: [],
      evidenceIds: [delivered.evidenceId, omitted.evidenceId], statement: '店长AI辅导系统策略推荐实践。'})
    result.matchAnalysis.gaps.push({gapId: 'omitted-project-gap', requirementIds: [], evidenceType: 'implicit_evidence',
      priority: 'high', evidenceIds: [omitted.evidenceId], impact: '店长AI辅导系统尚未出现在简历。',
      safeHandling: '建议补充店长AI辅导系统项目。'})
    result.preparationTopics = [{topicId: 'omitted-project-topic', scopeId: omitted.sourceScopeId,
      subject: '店长AI辅导系统策略推荐', dimensions: ['definition'], sourceEvidenceIds: [delivered.evidenceId, omitted.evidenceId],
      sourceSpans: [], requirementIds: [], actionIds: [], sourceAssertionStatus: 'recorded',
      sourceStatement: '店长AI辅导系统中策略推荐的范围', prompt: '介绍店长AI辅导系统。',
      preparationFocus: '准备店长AI辅导系统事实。'}]

    const context = buildInterviewContext(result)
    expect(JSON.stringify(context)).not.toContain('店长AI辅导系统')
    expect(context.preparationTopics).toEqual([])
    expect(context.matchAnalysis.strengths).toHaveLength(2)
    expect(JSON.stringify(context.matchAnalysis.strengths)).not.toContain('店长AI辅导系统')
    expect(context.matchAnalysis.gaps.at(-1)?.evidenceIds).toEqual([])
  })

  test('retains a genuine same-scope story result and its continuation instead of slicing source strings', () => {
    const result = createV5ResultFixture()
    const original = result.resumeEvidenceBundle.evidenceAtoms.find(atom => atom.claimType === 'deliverable')!
    const detail: EvidenceAtom = { ...original, evidenceId: 'story-result', claimType: 'result', verbatimText: '试运行期间流程已经上线，效果尚待复核。',
      qualifiers: ['试运行', '效果尚待复核'], sourceContinuation: { previousEvidenceId: 'story-context', separator: ' ', binding: 'server-proof' } }
    const preceding: EvidenceAtom = { ...original, evidenceId: 'story-context', claimType: 'other', verbatimText: '适用范围仅限试点团队。' }
    result.resumeEvidenceBundle.evidenceAtoms.push(detail, preceding)
    const claim = result.artifact.claims.find(item => !item.outputPath.startsWith('identity'))!
    result.artifact.claims.push({...claim, claimId: 'delivered-story-result', evidenceIds: [detail.evidenceId],
      outputPath: 'project.fixture.bullets[1]', outputText: detail.verbatimText})
    const context = buildInterviewContext(result)
    expect(context.resumeEvidenceBundle.evidenceAtoms.find(atom => atom.evidenceId === detail.evidenceId)?.verbatimText).toBe(detail.verbatimText)
    expect(context.resumeEvidenceBundle.evidenceAtoms.find(atom => atom.evidenceId === detail.evidenceId)?.previousEvidenceId).toBe(preceding.evidenceId)
    expect(context.resumeEvidenceBundle.evidenceAtoms.find(atom => atom.evidenceId === preceding.evidenceId)?.verbatimText).toBe(preceding.verbatimText)
    expect(context.resumeEvidenceBundle.timeline.some(scope => scope.scopeId === detail.sourceScopeId)).toBe(true)
    const compiled = compileV5Prompt({ component: 'P10', envelope: { payload: context } })
    expect(compiled.messages[1]!.content).toContain('"previousEvidenceId":"story-context"')
  })

  test('retains every numeric continuation in a multi-block result and requires the complete cited chain', () => {
    const result = createV5ResultFixture()
    const original = result.resumeEvidenceBundle.evidenceAtoms.find(atom => atom.claimType === 'deliverable')!
    let offset = 100
    const atoms = ['结果：门店由40%提升至', '70%，员工由30%提升至', '60%；另有2025.05基线，必须保留月份口径。'].map((text, index): EvidenceAtom => {
      const start = offset; offset += text.length + 2
      return { ...original, evidenceId: `continuation-${index}`, sourceBlockId: `B${String(index + 1).padStart(4, '0')}`,
        sourceSpan: { start, end: start + text.length }, verbatimText: text, claimType: index === 0 ? 'result' : 'other',
        status: 'source_qualified', riskFlags: ['uncertain'] }
    })
    result.resumeEvidenceBundle.evidenceAtoms = atoms
    result.artifact.claims = [{ ...result.artifact.claims.find(claim => !claim.outputPath.startsWith('identity'))!, evidenceIds: [atoms[0]!.evidenceId] }]
    const context = buildInterviewContext(result)
    expect(context.resumeEvidenceBundle.evidenceAtoms.map(atom => atom.evidenceId)).toEqual(atoms.map(atom => atom.evidenceId))
    expect(context.resumeEvidenceBundle.evidenceAtoms[1]!.resultContinuationOf).toBe(atoms[0]!.evidenceId)
    expect(context.resumeEvidenceBundle.evidenceAtoms[2]!.resultContinuationOf).toBe(atoms[1]!.evidenceId)
    const preparation: InterviewPreparation = { schemaVersion: '5.0.0', questions: [], followUpQuestions: [], storyRecommendations: [{
      title: '真实目标下发案例', scopeId: original.sourceScopeId, evidenceIds: atoms.map(atom => atom.evidenceId),
      background: '核对目标下发及时率。', knownResult: '门店由40%提升至70%，员工由30%提升至60%；另有2025.05基线，必须保留月份口径。', preparationGap: null,
    }] }
    const validate = () => validateInterviewPreparation({ preparation, artifact: result.artifact, resume: result.resumeEvidenceBundle,
      job: result.jobRequirementBundle, match: result.matchAnalysis })
    expect(validate().passed).toBe(true)
    preparation.storyRecommendations[0]!.evidenceIds = [atoms[0]!.evidenceId, atoms[2]!.evidenceId]
    expect(validate().issues.map(issue => issue.code)).toContain('UNSUPPORTED_INTERVIEW_RESULT')
    preparation.storyRecommendations[0]!.evidenceIds = atoms.map(atom => atom.evidenceId)
    atoms[1]!.sourceScopeId = 'different-scope'
    expect(validate().issues.map(issue => issue.code)).toContain('UNSUPPORTED_INTERVIEW_RESULT')
  })

  test('excludes unrelated master-resume bulk while preserving requirements and sourced context IDs', () => {
    const result = createV5ResultFixture()
    const before = buildInterviewContext(result)
    const template = result.resumeEvidenceBundle.evidenceAtoms.find(atom => atom.claimType === 'deliverable')!
    for (let index = 0; index < 100; index += 1) result.resumeEvidenceBundle.evidenceAtoms.push({
      ...template, evidenceId: `unrelated-${index}`, sourceScopeId: `unselected-scope-${index}`,
      verbatimText: '不在成品与匹配引用范围的完整背景素材。'.repeat(500),
    })
    result.jobRequirementBundle.sourcedContext = [{ contextId: 'context-source', claim: '公开说明产品处于试点阶段。',
      sourceTitle: '岗位补充说明', sourceUrl: 'https://example.com/source', publishedOrRetrievedAt: '2026-09-13', confidence: 'medium' }]
    result.matchAnalysis.contextUsed = [{ contextId: 'context-source', effect: '面试时条件式确认阶段。' }]
    const context = buildInterviewContext(result)
    expect(context.resumeEvidenceBundle.evidenceAtoms).toEqual(before.resumeEvidenceBundle.evidenceAtoms)
    expect(context.jobRequirementBundle.requirementAtoms.map(atom => atom.requirementId))
      .toEqual(result.jobRequirementBundle.requirementAtoms.map(atom => atom.requirementId))
    expect(context.jobRequirementBundle.sourcedContext).toEqual(result.jobRequirementBundle.sourcedContext)
    expect(context.matchAnalysis.contextUsed).toEqual([{contextId: 'context-source',
      effect: '仅用于理解目标岗位背景，不代表候选人经历。'}])
    expect(compileV5Prompt({ component: 'P10', envelope: { payload: context } }).estimatedInputTokens).toBeLessThan(8_000)
    expect(compileV5Prompt({ component: 'P10R', envelope: { payload: { originalEnvelope: { payload: context }, currentOutput: {}, validationIssues: [] } } }).estimatedInputTokens)
      .toBeLessThan(8_000)
  })

  test('does not leak identity, excluded or injection-like evidence through claims or matching references', () => {
    const result = createV5ResultFixture()
    const original = result.resumeEvidenceBundle.evidenceAtoms.find(atom => atom.claimType === 'deliverable')!
    const unsafe = [
      { ...original, evidenceId: 'excluded-fact', status: 'excluded' as const },
      { ...original, evidenceId: 'sensitive-fact', riskFlags: ['sensitive_pii' as const] },
      { ...original, evidenceId: 'injected-fact', riskFlags: ['prompt_injection_like_text' as const] },
    ]
    result.resumeEvidenceBundle.evidenceAtoms.push(...unsafe)
    result.matchAnalysis.gaps.push({ gapId: 'unsafe-gap', evidenceType: 'direct_missing', priority: 'high', requirementIds: [],
      evidenceIds: unsafe.map(atom => atom.evidenceId), impact: '缺少安全可引用依据', safeHandling: '保留为待确认问题' })
    const context = buildInterviewContext(result)
    expect(context.resumeEvidenceBundle.evidenceAtoms.some(atom => unsafe.some(item => item.evidenceId === atom.evidenceId))).toBe(false)
    expect(context.matchAnalysis.gaps.at(-1)?.evidenceIds).toEqual([])
    expect(context.matchAnalysis.gaps.at(-1)?.impact).toBe('当前正文对该岗位要求的呈现有限。')
  })

  test('continues validating against complete evidence and blocks invented story results', () => {
    const result = createV5ResultFixture()
    const context = buildInterviewContext(result)
    const fact = context.resumeEvidenceBundle.evidenceAtoms.find(atom => atom.claimType === 'deliverable')!
    const preparation: InterviewPreparation = { schemaVersion: '5.0.0', questions: [], followUpQuestions: [],
      storyRecommendations: [{ title: '真实项目', scopeId: fact.sourceScopeId, evidenceIds: [fact.evidenceId],
        background: fact.verbatimText, knownResult: '交付999个功能。', preparationGap: null }] }
    const validate = () => validateInterviewPreparation({ preparation, artifact: result.artifact, resume: result.resumeEvidenceBundle,
      job: result.jobRequirementBundle, match: result.matchAnalysis })
    expect(validate().issues.map(issue => issue.code)).toContain('UNSUPPORTED_INTERVIEW_RESULT')
    preparation.storyRecommendations[0]!.knownResult = null
    preparation.storyRecommendations[0]!.preparationGap = '准备真实可核验反馈。'
    expect(validate().passed).toBe(true)
  })
})
