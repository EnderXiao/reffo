import {expect, test} from 'bun:test'
import {createV5ResultFixture} from './fixtures'
import {createTargetingFixture} from './targeting-fixtures'
import {buildWritingPlan} from '@/v5/writing/plan'
import {buildEntryWritingPlan, compileEntryWriting, ENTRY_WRITING_POLICY, type WrittenEntry} from '@/v5/writing/entries'
import {bindDetailFollowUpFocus, bindDetailTaskFocus, buildDetailSeeds, inspectDetailLedger, removeUnrelatedResearchGaps, safeRecoveredEntry, targetedGapHint} from '@/v5/writing/detail-ledger'
import {writeValidatedEntries} from '@/v5/writing/entry-correction'
import {normalizeOptionalGapPunctuation, projectFactSegments, segmentEvidenceIds} from '@/v5/writing/entry-skeleton'
import {collectGaps, prepareResumeExport} from '@/shared/resume-completion'

const ABSENCE_REASONS = [
  '来源只记录共创与问卷的数量和交付需求数，未记录任何具体观察或结论，无法在不推断的前提下补出研究发现。',
  '来源记录竞品分析周期、访谈参与和共创组织，但未记录任何具体研究结论，补写会变成推断。',
  '来源只记录研究规模与形成的材料类型，未记录任何具体使用发现，无法在不推断的前提下补出结论。',
  '来源记录跟岗、问卷与需求条数，但未记录任何具体研究观察或结论，补写会变成推断。',
] as const

function fixture(reason: string = ABSENCE_REASONS[0]) {
  const r = createV5ResultFixture(), t = createTargetingFixture()
  const source = r.resumeEvidenceBundle.evidenceAtoms.find(atom => atom.claimType === 'deliverable')!
  source.verbatimText = '参与线下门店访谈与问卷研究，回收367份问卷，形成产品研究报告。'
  source.normalizedClaim = source.verbatimText; source.numericAtoms = []
  const input = {resume: r.resumeEvidenceBundle, job: r.jobRequirementBundle, match: r.matchAnalysis, plan: r.resumePlan, policy: r.generationPolicy,
    targeting: {profile: t.candidate.jobSuccessProfile, targets: t.targets, fit: t.fit}, editorialPolicy: 'document-editorial-v1' as const}
  const plan = buildEntryWritingPlan({...input, base: buildWritingPlan(input)})
  const entry = plan.entries.find(entry => entry.slot.kind === 'business_bullet')!
  entry.taskIds = ['task:research']
  entry.targetTaskFocus = [{id: 'task:research', text: '拆解用户行为并制定产品方案', priority: 'core', relation: 'direct', evidenceIds: [source.evidenceId]}]
  entry.targetInquiryFocus = []
  entry.detailSeeds = buildDetailSeeds(entry, input.resume.evidenceAtoms)
  const seed = entry.detailSeeds.find(seed => seed.detailKind === 'research_finding')!
  const written = safeRecoveredEntry(entry)
  written.detailAssessments = [{detailId: seed.detailId, element: 'result', detailKind: 'research_finding', subject: seed.subject,
    anchorEvidenceIds: seed.anchorEvidenceIds, targetTaskIds: ['task:research'], sourceState: 'missing', answerEvidenceIds: [],
    expressionState: 'not_used', decision: 'omit', reason, benefit: '体现用户研究如何支持方案判断。'}]
  return {input, plan, entry, seed, written, source}
}

test.each([...ABSENCE_REASONS])('absence of a research answer is not by itself a valid reason to omit a relevant short blank: %s', reason => {
  const f = fixture(reason)
  expect(inspectDetailLedger(f).map(issue => issue.code)).toEqual(['WRITER_GAP_OMISSION_INVALID'])
})

test('a research omission cannot evade the relevance check by leaving targetTaskIds empty', () => {
  const f = fixture()
  f.written.detailAssessments![0].targetTaskIds = []
  expect(inspectDetailLedger(f).some(issue => issue.code === 'WRITER_GAP_OMISSION_INVALID')).toBe(true)
})

test.each(['incomplete_context', 'no_related_task', 'known_answer', 'no_actual_practice'] as const)('the omission check does not impose blanks for %s', condition => {
  const f = fixture()
  if (condition === 'incomplete_context') f.entry.gapContextComplete = false
  if (condition === 'no_related_task') {
    f.written.detailAssessments![0].targetTaskIds = []
    f.entry.targetTaskFocus![0].evidenceIds = ['unrelated-source']
  }
  if (condition === 'known_answer') {f.written.detailAssessments![0].sourceState = 'known'; f.written.detailAssessments![0].answerEvidenceIds = [f.source.evidenceId]}
  if (condition === 'no_actual_practice') f.entry.facts.forEach(fact => {fact.text = '形成方案材料。'})
  expect(inspectDetailLedger(f).some(issue => issue.code === 'WRITER_GAP_OMISSION_INVALID')).toBe(false)
})

test('a grounded low-relevance reason can still omit the candidate', () => {
  const f = fixture('来源未记录研究结论，但这项线下门店设施访谈与目标岗位推荐算法建模任务无关，补充设施偏好无法说明模型实践。')
  expect(inspectDetailLedger(f)).toEqual([])
})

test('a linked research fact does not make a finding blank mandatory for a collaboration-only target', () => {
  const f = fixture()
  f.entry.targetTaskFocus![0]!.text = '协同内外部多种角色推动项目，体现项目推动力与主动性'
  expect(buildDetailSeeds(f.entry, f.input.resume.evidenceAtoms).some(seed => seed.detailKind === 'research_finding')).toBe(false)
  expect(inspectDetailLedger(f).some(issue => issue.code === 'WRITER_GAP_OMISSION_INVALID')).toBe(false)
})

test('removes a model research blank linked only to a collaboration target while retaining supported facts', () => {
  const f = fixture()
  f.entry.targetTaskFocus![0]!.text = '协同内外部多种角色推动项目，体现项目推动力与主动性'
  const written = withFindingBlank(f)
  const originalFactText = written.paragraphs[0]!.segments!.filter(segment => segment.kind === 'fact')
    .map(segment => segment.kind === 'fact' ? segment.text : '').join('')
  const filtered = removeUnrelatedResearchGaps(f.entry, written)

  expect(filtered.paragraphs[0]!.segments!.some(segment => segment.kind === 'optional_gap_clause')).toBe(false)
  expect(filtered.paragraphs[0]!.text).toBe(originalFactText)
  expect(filtered.paragraphs[0]!.evidenceIds).toEqual([f.source.evidenceId])
  expect(filtered.detailAssessments![0]).toMatchObject({decision: 'omit', expressionState: 'not_used', targetTaskIds: [], targetFollowUpIds: []})
})

test('the same missing research detail gets role-specific guidance only when its source is linked to that task', () => {
  const product = fixture(), finance = fixture()
  finance.entry.targetTaskFocus = [{id: 'task:research', text: '核验企业财务数据并识别经营风险', priority: 'core', relation: 'direct', evidenceIds: [finance.source.evidenceId]}]
  const detail = product.written.detailAssessments![0]
  const productHint = targetedGapHint(product.entry, detail, null, detail.anchorEvidenceIds)
  const financeHint = targetedGapHint(finance.entry, detail, null, detail.anchorEvidenceIds)
  expect(productHint).toContain('拆解用户行为并制定产品方案')
  expect(financeHint).toContain('核验企业财务数据并识别经营风险')
  expect(productHint).not.toBe(financeHint)
  finance.entry.targetTaskFocus[0].evidenceIds = ['unrelated-source']
  expect(targetedGapHint(finance.entry, detail, null, detail.anchorEvidenceIds)).toBeUndefined()
})

test('partial job-task links personalize the research question without presenting the practice as proof', () => {
  const f = fixture()
  f.entry.taskIds = []
  f.entry.targetTaskFocus = [{id: 'task:research', text: '持续优化产品用户体验', priority: 'core', relation: 'partial',
    evidenceIds: [f.source.evidenceId]}]
  f.entry.targetInquiryFocus = [{id: 'task:research', kind: 'task', text: '持续优化产品用户体验', priority: 'core', relation: 'partial',
    evidenceIds: [f.source.evidenceId]}]
  const detail = {...f.written.detailAssessments![0], decision: 'supplement' as const}
  const bound = bindDetailFollowUpFocus(f.entry, bindDetailTaskFocus(f.entry, detail))
  const hint = targetedGapHint(f.entry, bound, null, detail.anchorEvidenceIds)
  expect(bound.targetTaskIds).toEqual([])
  expect(bound.targetFollowUpIds).toEqual(['task:research'])
  expect(hint).toContain('持续优化产品用户体验')
  expect(hint).toContain('实际联系及覆盖范围')
  expect(hint).not.toContain('支撑“持续优化产品用户体验”')
})

test('entry-scoped inquiry targets produce a verifiable, role-specific hint without claiming match proof', () => {
  const f = fixture()
  f.entry.targetTaskFocus = []
  f.entry.taskIds = []
  f.entry.targetInquiryFocus = [{id: 'req:store-research', kind: 'requirement',
    text: '深入调研运营指导、督导、区域负责人和店长', priority: 'core', relation: 'partial',
    evidenceIds: [f.source.evidenceId]}]
  const detail = {...f.written.detailAssessments![0], targetFollowUpIds: ['req:store-research']}
  const hint = targetedGapHint(f.entry, detail, null, detail.anchorEvidenceIds)
  expect(hint).toContain('实际研究发现')
  expect(hint).toContain('深入调研运营指导、督导、区域负责人和店长')
  expect(hint).toContain('实际联系及覆盖范围')
  expect(hint).not.toContain('证明')
})

test('gap hint uses the linked unproven aspect when it gives a more specific question focus', () => {
  const f = fixture()
  f.entry.targetTaskFocus![0]!.unprovenAspect = '把用户研究发现转化为产品需求和方案判断'
  const hint = targetedGapHint(f.entry, f.written.detailAssessments![0]!, null, f.seed.anchorEvidenceIds)
  expect(hint).toContain('把用户研究发现转化为产品需求和方案判断')
  expect(hint).not.toContain('拆解用户行为并制定产品方案')
})

test('research hints name the anchored source practice so different experiences ask distinct questions', () => {
  const coCreation = fixture(), serviceFlow = fixture()
  coCreation.entry.facts.find(fact => fact.evidenceId === coCreation.source.evidenceId)!.text =
    '参与上海、宁波两地200+用户共创，并完成300+份补给站问卷分析。'
  serviceFlow.entry.facts.find(fact => fact.evidenceId === serviceFlow.source.evidenceId)!.text =
    '一线跟岗一周，结合问卷识别服务SOP提醒节点，制定MVP并撰写PRD。'
  const first = targetedGapHint(coCreation.entry, coCreation.written.detailAssessments![0]!, null, coCreation.seed.anchorEvidenceIds)!
  const second = targetedGapHint(serviceFlow.entry, serviceFlow.written.detailAssessments![0]!, null, serviceFlow.seed.anchorEvidenceIds)!

  expect(first).toContain('上海、宁波两地200+用户共创')
  expect(second).toContain('问卷识别服务SOP提醒节点')
  expect(first).not.toBe(second)
})

test('research hints normalize source punctuation before entering the linked completion document', () => {
  const f = fixture()
  const sourceText = '参与线下门店访谈；回收367份问卷。输出研究报告。'
  f.source.verbatimText = sourceText
  f.source.normalizedClaim = sourceText
  f.entry.facts.find(fact => fact.evidenceId === f.source.evidenceId)!.text = sourceText
  const candidate = withFindingBlank(f)
  const output = {contractVersion: ENTRY_WRITING_POLICY, entries: f.plan.entries.map(entry =>
    entry.entryId === f.entry.entryId ? candidate : safeRecoveredEntry(entry))} as const

  const compiled = compileEntryWriting({output, entryPlan: f.plan, resume: f.input.resume, policy: f.input.policy})
  const hint = collectGaps(compiled.completionDocument).find(gap => gap.template === 'research_finding')?.hint

  expect(hint).toContain('参与线下门店访谈，回收367份问卷')
  expect(hint?.replace(/。$/u, '')).not.toMatch(/[;；。！？!?<>【】\r\n]/u)
  expect(compiled.completionDocument.schemaVersion).toBe('resume-completion-v4')
})

test('research source context does not cut a target question inside an enumerated list', () => {
  const f = fixture()
  f.entry.facts.find(fact => fact.evidenceId === f.source.evidenceId)!.text =
    '参与B/C端服务产品及员工服务保障工具建设，交付8项产品需求，2项在离职前上线，参与上海、宁波两地200+用户共创，并完成300+份补给站问卷分析。'
  const detail = f.written.detailAssessments![0]!
  const hint = targetedGapHint(f.entry, detail, null, f.seed.anchorEvidenceIds)!

  expect(hint).toContain('交付8项产品需求，2项在离职前上线')
  expect(hint).not.toContain('参与上海、')
  expect(hint).not.toMatch(/、[”"]?中的/u)
})

test('research finding blanks bind to the linked research task when the same fact also matches collaboration', () => {
  const f = fixture()
  f.entry.targetTaskFocus = [
    {id: 'task:collaboration', text: '协同内外部多种角色推动项目', priority: 'core', relation: 'direct', evidenceIds: [f.source.evidenceId]},
    {id: 'task:research', text: '拆解用户行为并制定产品方案', priority: 'core', relation: 'direct', evidenceIds: [f.source.evidenceId]},
  ]
  const detail = {...f.written.detailAssessments![0]!, decision: 'supplement' as const, targetTaskIds: ['task:collaboration']}
  const bound = bindDetailTaskFocus(f.entry, detail)
  const hint = targetedGapHint(f.entry, bound, null, detail.anchorEvidenceIds)

  expect(bound.targetTaskIds).toEqual(['task:research'])
  expect(hint).toContain('拆解用户行为并制定产品方案')
  expect(hint).not.toContain('协同内外部多种角色推动项目')
})

test('a detail cannot claim a target task that is linked to another source fact', () => {
  const f = fixture()
  f.written.detailAssessments![0].decision = 'supplement'
  f.entry.targetTaskFocus![0].evidenceIds = ['unrelated-source']
  expect(inspectDetailLedger(f).some(issue => issue.subcode === 'TASK_EVIDENCE_LINK_INVALID')).toBe(true)
})

test('a role-linked supplement must name at least one task matched to its anchor facts', () => {
  const f = fixture()
  f.written.detailAssessments![0].decision = 'supplement'
  f.written.detailAssessments![0].targetTaskIds = []
  expect(inspectDetailLedger(f).some(issue => issue.subcode === 'TASK_LINK_REQUIRED')).toBe(true)
  const bound = bindDetailTaskFocus(f.entry, f.written.detailAssessments![0])
  expect(bound.targetTaskIds).toEqual(['task:research'])
  expect(inspectDetailLedger({...f, written: {...f.written, detailAssessments: [bound]}})
    .some(issue => issue.subcode === 'TASK_LINK_REQUIRED')).toBe(false)
})

test('non-supplement assessments discard task references that do not match their evidence anchor', () => {
  const f = fixture()
  const detail = {...f.written.detailAssessments![0], decision: 'keep' as const,
    targetTaskIds: ['unrelated-task'], targetFollowUpIds: ['unrelated-requirement']}
  const normalized = bindDetailFollowUpFocus(f.entry, bindDetailTaskFocus(f.entry, detail))
  expect(normalized.targetTaskIds).toEqual([])
  expect(normalized.targetFollowUpIds).toEqual([])
})

test('a missing source answer cannot be relabeled as needing new research without source support', () => {
  const f = fixture('门店访谈与问卷未记录研究发现，必须重新调研才能补充，不应虚构。')
  expect(inspectDetailLedger(f).some(issue => issue.code === 'WRITER_GAP_OMISSION_INVALID')).toBe(true)
  f.entry.gapContextFacts.push({evidenceId: 'lost-notes', scopeId: f.entry.scopeId!, text: '门店访谈记录已经遗失，无法访问原始材料。'})
  expect(inspectDetailLedger(f)).toEqual([])
})

function withFindingBlank(f: ReturnType<typeof fixture>): WrittenEntry {
  const written = structuredClone(f.written)
  const detail = written.detailAssessments![0]
  Object.assign(detail, {decision: 'supplement', expressionState: 'underspecified', reason: '有实际研究且关联目标任务，用户补一项发现即可解释方案判断。'})
  const paragraph = written.paragraphs.find(paragraph => paragraph.evidenceIds.some(id => detail.anchorEvidenceIds.includes(id)))!
  const segments = normalizeOptionalGapPunctuation([...paragraph.segments!, {kind: 'optional_gap_clause', detailId: detail.detailId,
    template: 'research_finding', hint: '补一项影响方案选择的用户发现，体现岗位要求的研究与产品判断能力。'}])
  Object.assign(paragraph, {segments, text: projectFactSegments(segments), evidenceIds: segmentEvidenceIds(segments)})
  return written
}

test('bounded correction turns the mistaken omission into a useful cloze without inventing a result', async () => {
  const f = fixture()
  const baseEntries = f.plan.entries.map(entry => entry.entryId === f.entry.entryId ? f.written : safeRecoveredEntry(entry))
  const calls: string[][] = []
  const result = await writeValidatedEntries({plan: f.plan, write: async payload => {
    calls.push(payload.requiredEntryIds)
    if (payload.correction) {
      expect(payload.correction.issues.some(issue => issue.code === 'WRITER_GAP_OMISSION_INVALID')).toBe(true)
      return {contractVersion: ENTRY_WRITING_POLICY, entries: [withFindingBlank(f)]}
    }
    return {contractVersion: ENTRY_WRITING_POLICY, entries: baseEntries}
  }, validate: output => compileEntryWriting({output, entryPlan: f.plan, resume: f.input.resume, policy: f.input.policy})})
  expect(calls).toHaveLength(2)
  expect(calls[1]).toEqual([f.entry.entryId])
  const gaps = collectGaps(result.result.completionDocument)
  expect(gaps).toHaveLength(1)
  expect(gaps[0].template).toBe('research_finding')
  expect(gaps[0].hint).toContain('研究发现')
  expect(gaps[0].hint).toContain('拆解用户行为并制定产品方案')
  expect(result.result.artifact.markdown).toContain('367份')
  expect(result.result.artifact.markdown).not.toContain('待完善')
  const exported = prepareResumeExport(result.result.completionDocument)
  expect(exported.ok).toBe(true)
  if (exported.ok) expect(exported.markdown).toBe(result.result.artifact.markdown)
})

test('exhausted omission assessment adds the justified finding blank while retaining existing blanks and exact facts', () => {
  const f = fixture()
  const paragraph = f.written.paragraphs[0]
  paragraph.segments = normalizeOptionalGapPunctuation([...paragraph.segments!, {kind: 'optional_gap_clause', detailId: 'role-detail',
    template: 'role_detail', hint: '补上你负责的具体环节，让招聘者看清个人贡献。'}])
  const original = structuredClone(f.written)
  const recovered = safeRecoveredEntry(f.entry, {written: f.written, issues: inspectDetailLedger(f)})
  expect(recovered.paragraphs[0].text).toBe(original.paragraphs[0].text)
  const segments = recovered.paragraphs[0].segments!
  expect(segments.filter(segment => segment.kind === 'optional_gap_clause').map(segment => segment.detailId)).toEqual(['role-detail', f.seed.detailId])
  expect(recovered.detailAssessments![0].decision).toBe('supplement')
  expect(recovered.detailAssessments![0].sourceState).toBe('missing')
  const findingGap = segments.find(segment => segment.kind === 'optional_gap_clause' && segment.template === 'research_finding')
  expect(findingGap?.kind).toBe('optional_gap_clause')
  if (findingGap?.kind === 'optional_gap_clause') expect(findingGap.hint).toContain('拆解用户行为并制定产品方案')
  expect(inspectDetailLedger({entry: f.entry, written: recovered})).toEqual([])
})

test('entry compiler removes a research blank when its linked target only asks for collaboration', () => {
  const f = fixture()
  f.entry.targetTaskFocus![0]!.text = '协同内外部多种角色推动项目，体现项目推动力与主动性'
  const candidate = withFindingBlank(f)
  const output = {contractVersion: ENTRY_WRITING_POLICY, entries: f.plan.entries.map(entry =>
    entry.entryId === f.entry.entryId ? candidate : safeRecoveredEntry(entry))} as const
  const compiled = compileEntryWriting({output, entryPlan: f.plan, resume: f.input.resume, policy: f.input.policy})

  expect(collectGaps(compiled.completionDocument).some(gap => gap.template === 'research_finding')).toBe(false)
  expect(compiled.artifact.markdown).toContain('367份')
  expect(compiled.artifact.markdown).not.toContain('实际研究发现')
})
