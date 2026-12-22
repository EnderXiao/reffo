import { createDigest } from '@/harness/run-context'
import type { EvidenceAtom } from '@/v5/types'
import type { EntryBrief, WrittenEntry } from './entries'
import type { DetailAssessment, EntryCoverage, EntrySegment } from './entry-skeleton'
import type { ValidationIssue } from '@/v5/types'
import { writingIssue } from './facts'
import {resumeDetailRequirements} from './information-routing'
import {recoverSkillParagraphs} from './skill-recovery'
import {SupportedWritingError} from './compiler'
import {normalizeOptionalGapPunctuation, projectFactSegments, segmentEvidenceIds} from './entry-skeleton'

export interface DetailSeed {
  detailId: string
  subjectKind: 'experience_detail' | 'claim_qualification'
  subject: string
  detailKind: DetailAssessment['detailKind']
  element: DetailAssessment['element']
  anchorEvidenceIds: string[]
  contextCompleteness: 'complete' | 'incomplete'
  rationale: string
  requiredDisposition: true
}
const digest = (value: unknown) => createDigest(JSON.stringify(value)).slice(0, 16)

const OPTIONAL_GAP_RECOVERY_CODES = new Set([
  'WRITER_DETAIL_INVALID', 'WRITER_GAP_ACTION_MISSING', 'WRITER_GAP_BOUNDARY_INVALID',
  'WRITER_GAP_DECISION_INVALID', 'WRITER_KNOWN_ELEMENT_BLANKED', 'WRITER_METRIC_GAP_INVALID',
])
const SOURCE_FACT_RECOVERY_CODES = new Set([
  'WRITER_NUMBER_CHANGED', 'WRITER_BOUNDARY_LOST', 'WRITER_NEGATION_LOST', 'WRITER_OWNERSHIP_UPGRADE',
  'WRITER_COLLABORATOR_ADDED', 'WRITER_UNSUPPORTED_TOOL', 'WRITER_PROFICIENCY_UPGRADE',
])

function recoverInvalidOptionalGapsAndSourceFacts(entry: EntryBrief, rejected: {
  written: WrittenEntry; issues: ValidationIssue[]; sourceParagraphIndices?: readonly number[]
}): WrittenEntry | undefined {
  if (entry.slot.kind !== 'business_bullet') return undefined
  const written = rejected.written
  const invalidGapIds = new Set(rejected.issues.flatMap(issue => issue.detailId && OPTIONAL_GAP_RECOVERY_CODES.has(issue.code)
    ? [issue.detailId] : []))
  // A model can report a supplement decision without rendering its optional
  // gap. This is a structural mismatch, but the safe result is to omit that
  // isolated decision and retain the admitted source facts.
  const renderedDetailIds = new Set(written.paragraphs.flatMap(paragraph => (paragraph.segments ?? []).flatMap(segment => {
    if (segment.kind === 'optional_gap_clause') return segment.detailId ? [segment.detailId] : []
    if (segment.kind === 'dependent_claim') return segment.parts.flatMap(part =>
      part.kind === 'required_detail_gap' ? [part.detailId] : [])
    return []
  })))
  const orphanSupplementIds = new Set(rejected.issues.some(issue => issue.subcode === 'DECISION_GAP_MISMATCH')
    ? (written.detailAssessments ?? []).filter(detail => detail.decision === 'supplement'
      && !renderedDetailIds.has(detail.detailId)).map(detail => detail.detailId)
    : [])
  const sourceIssues = rejected.issues.filter(issue => SOURCE_FACT_RECOVERY_CODES.has(issue.code))
  const affectedEvidenceByParagraph = new Map<number, Set<string>>()
  for (const issue of sourceIssues) {
    const indices = issue.paragraphIndex !== undefined ? [issue.paragraphIndex] : rejected.sourceParagraphIndices ?? []
    for (const index of indices) {
      const paragraph = written.paragraphs[index]
      if (!paragraph) continue
      const evidenceIds = issue.evidenceIds.length ? issue.evidenceIds : paragraph.evidenceIds
      const affected = affectedEvidenceByParagraph.get(index) ?? new Set<string>()
      evidenceIds.forEach(id => affected.add(id))
      affectedEvidenceByParagraph.set(index, affected)
    }
  }
  if (!invalidGapIds.size && !orphanSupplementIds.size && !affectedEvidenceByParagraph.size) return undefined

  const availableFacts = entry.facts.filter(fact => !entry.sourceUncertainties?.some(signal => signal.evidenceId === fact.evidenceId)
    || entry.informationRouting?.some(assertion => assertion.evidenceId === fact.evidenceId && assertion.resumeText))
  const removedDetailIds = new Set<string>(orphanSupplementIds)
  const changedUnits = new Set<string>()
  const paragraphs: WrittenEntry['paragraphs'] = []
  let changed = orphanSupplementIds.size > 0

  for (const [paragraphIndex, paragraph] of written.paragraphs.entries()) {
    const affectedEvidence = affectedEvidenceByParagraph.get(paragraphIndex)
    // A fact rewrite failure does not invalidate a separately valid blank,
    // even when both cite the same admitted source atom. Revalidation below
    // will still catch a blank whose own structure is unsafe.
    const badGapIds = new Set(invalidGapIds)
    const hasBadGap = paragraph.segments?.some(segment => segment.kind === 'optional_gap_clause'
      && segment.detailId && badGapIds.has(segment.detailId)) ?? false
    const restoreSource = Boolean(affectedEvidence?.size)
    if (!hasBadGap && !restoreSource) {
      paragraphs.push(paragraph)
      continue
    }
    if (restoreSource && paragraph.segments?.some(segment => segment.kind === 'dependent_claim')) {
      // Dependent results need their own all-fields check. Quarantine a separately
      // identified optional gap, but leave the dependent claim for semantic repair.
      if (!hasBadGap) {
        paragraphs.push(paragraph)
        continue
      }
    }
    if (restoreSource && !paragraph.segments) {
      const sourceFacts = availableFacts.filter(fact => paragraph.evidenceIds.includes(fact.evidenceId)
        && affectedEvidence?.has(fact.evidenceId))
      if (!sourceFacts.length) {
        paragraphs.push(paragraph)
        continue
      }
      changed = true
      if (paragraph.unitId) changedUnits.add(paragraph.unitId)
      paragraphs.push({...paragraph, text: sourceFacts.map(fact => fact.text).join('；'),
        evidenceIds: sourceFacts.map(fact => fact.evidenceId)})
      continue
    }
    if (!paragraph.segments) {
      paragraphs.push(paragraph)
      continue
    }
    const restoredIds = new Set<string>()
    const segments: EntrySegment[] = paragraph.segments.flatMap((segment): EntrySegment[] => {
      if (segment.kind === 'optional_gap_clause') {
        if (segment.detailId && badGapIds.has(segment.detailId)) {
          removedDetailIds.add(segment.detailId)
          changed = true
          return []
        }
        return [segment]
      }
      if (segment.kind === 'dependent_claim') return [segment]
      if (!restoreSource || !segment.evidenceIds.some(id => affectedEvidence?.has(id))) return [segment]
      const factIds = segment.evidenceIds.filter(id => affectedEvidence?.has(id))
      const replacements = availableFacts.filter(fact => factIds.includes(fact.evidenceId) && !restoredIds.has(fact.evidenceId))
      for (const fact of replacements) {
        restoredIds.add(fact.evidenceId)
      }
      if (replacements.length) changed = true
      return replacements.map(fact => ({kind: 'fact' as const, text: fact.text, evidenceIds: [fact.evidenceId]}))
    })

    const hasFact = segments.some(segment => segment.kind === 'fact' && segment.text.trim())
    if (!hasFact) {
      for (const segment of segments) if (segment.kind === 'optional_gap_clause' && segment.detailId) {
        removedDetailIds.add(segment.detailId)
      }
      changed = true
      if (paragraph.unitId) changedUnits.add(paragraph.unitId)
      continue
    }
    const normalized = normalizeOptionalGapPunctuation(segments)
    const next = {...paragraph, segments: normalized, text: projectFactSegments(normalized), evidenceIds: segmentEvidenceIds(normalized)}
    if (createDigest(next) !== createDigest(paragraph)) {
      changed = true
      if (paragraph.unitId) changedUnits.add(paragraph.unitId)
    }
    paragraphs.push(next)
  }
  if (!changed) return undefined

  const seeds = new Map((entry.detailSeeds ?? []).map(seed => [seed.detailId, seed]))
  const byId = new Map((written.detailAssessments ?? []).map(detail => [detail.detailId, detail]))
  for (const detailId of removedDetailIds) {
    const seed = seeds.get(detailId)
    if (!seed) {
      byId.delete(detailId)
      continue
    }
    byId.set(detailId, {detailId, element: seed.element, detailKind: seed.detailKind, subject: seed.subject,
      anchorEvidenceIds: seed.anchorEvidenceIds, targetTaskIds: [], targetFollowUpIds: [], sourceState: 'context_incomplete',
      answerEvidenceIds: [], expressionState: 'not_used', decision: 'omit',
      reason: '该可选填写项未通过结构或来源校验，已删除空位并保留可核对的源事实。',
      benefit: seed.rationale.slice(0, 120)})
  }
  return {...written, paragraphs, detailAssessments: [...byId.values()],
    actionReceipts: written.actionReceipts?.filter(receipt => !receipt.unitIds.some(id => changedUnits.has(id)))
      .map(receipt => ({...receipt, detailIds: receipt.detailIds.filter(id => !removedDetailIds.has(id))}))}
}

function detailHasLinkedTask(entry: EntryBrief, detail: Pick<DetailAssessment, 'targetTaskIds' | 'anchorEvidenceIds'>) {
  if (!detail.targetTaskIds.length) return false
  if (!entry.targetTaskFocus) return detail.targetTaskIds.every(id => entry.taskIds.includes(id))
  return detail.targetTaskIds.every(id => entry.targetTaskFocus!.some(task => task.id === id
    && task.relation !== 'partial'
    && task.evidenceIds.some(evidenceId => detail.anchorEvidenceIds.includes(evidenceId))))
}

function linkedTasksForDetail(entry: EntryBrief, detail: Pick<DetailAssessment, 'anchorEvidenceIds'>) {
  return entry.targetTaskFocus?.filter(task => task.evidenceIds.some(evidenceId => detail.anchorEvidenceIds.includes(evidenceId))) ?? []
}

function linkedInquiryTargetsForDetail(entry: EntryBrief, detail: Pick<DetailAssessment, 'anchorEvidenceIds'>) {
  const anchors = new Set(detail.anchorEvidenceIds)
  return (entry.targetInquiryFocus ?? []).filter(target => target.evidenceIds.some(id => anchors.has(id)))
}

const RESEARCH_RELEVANCE_PATTERN = /研究|调研|访谈|问卷|竞品分析|用户洞察|市场洞察|客户洞察|需求洞察|体验评估|用户体验|体验优化|用户反馈|客户反馈|市场反馈|数据分析|指标监控|行为分析|用户行为|客户行为|消费者行为|用户需求|客户需求|用户痛点|客户痛点|市场趋势|竞争格局|财务数据|经营风险|问题分析|根因分析|(?:用户|客户|市场|需求|经营|行为|数据|体验)分析/u
const isResearchRelevantTarget = (target: {text: string; unprovenAspect?: string}) =>
  RESEARCH_RELEVANCE_PATTERN.test(`${target.text} ${target.unprovenAspect ?? ''}`)

export function hasResearchRelevantFocus(entry: EntryBrief, evidenceIds: readonly string[], targetIds?: readonly string[]) {
  const anchors = new Set(evidenceIds)
  return [...(entry.targetTaskFocus ?? []), ...(entry.targetInquiryFocus ?? [])].some(target =>
    ['core', 'supporting'].includes(target.priority) && (!targetIds || targetIds.includes(target.id)) && isResearchRelevantTarget(target)
      && target.evidenceIds.some(id => anchors.has(id)))
}

export function bindDetailTaskFocus<T extends Pick<DetailAssessment, 'targetTaskIds' | 'anchorEvidenceIds' | 'decision'>
  & Partial<Pick<DetailAssessment, 'detailKind'>>>(
  entry: EntryBrief, detail: T,
): T {
  const linkedTasks = linkedTasksForDetail(entry, detail).filter(task => task.relation !== 'partial'
    && (detail.detailKind !== 'research_finding' || isResearchRelevantTarget(task)))
  const retainedIds = detail.targetTaskIds.filter(id => linkedTasks.some(task => task.id === id))
  if (detail.decision !== 'supplement') return {...detail, targetTaskIds: retainedIds}
  if (retainedIds.length) return {...detail, targetTaskIds: retainedIds}
  const relation = {direct: 0, transferable: 1, partial: 2}
  const priority = {core: 0, supporting: 1, optional: 2, unclear: 3}
  const task = [...linkedTasks].sort((a, b) => priority[a.priority] - priority[b.priority]
    || relation[a.relation] - relation[b.relation] || a.id.localeCompare(b.id))[0]
  return {...detail, targetTaskIds: task ? [task.id] : []}
}

export function bindDetailFollowUpFocus<T extends Pick<DetailAssessment, 'targetFollowUpIds' | 'anchorEvidenceIds' | 'decision'>
  & Partial<Pick<DetailAssessment, 'detailKind'>>>(
  entry: EntryBrief, detail: T,
): T {
  const linkedTargets = linkedInquiryTargetsForDetail(entry, detail).filter(target => (target.kind !== 'task' || target.relation === 'partial')
    && (detail.detailKind !== 'research_finding' || isResearchRelevantTarget(target)))
  const retainedIds = (detail.targetFollowUpIds ?? []).filter(id => linkedTargets.some(target => target.id === id))
  if (detail.decision !== 'supplement') return {...detail, targetFollowUpIds: retainedIds}
  if (retainedIds.length) return {...detail, targetFollowUpIds: retainedIds}
  const priority = {core: 0, supporting: 1, optional: 2, unclear: 3}
  const target = [...linkedTargets].sort((a, b) => priority[a.priority] - priority[b.priority]
    || a.id.localeCompare(b.id))[0]
  return {...detail, targetFollowUpIds: target ? [target.id] : []}
}

export function isMatchExpansionDetail(entry: EntryBrief, detail: DetailAssessment) {
  return detail.decision === 'supplement' && detail.sourceState === 'not_established'
    && !(entry.detailSeeds ?? []).some(seed => seed.detailId === detail.detailId)
}

function hasLinkedMatchExpansionTarget(entry: EntryBrief, detail: DetailAssessment) {
  const supportedTask = linkedTasksForDetail(entry, detail).some(task => task.relation !== 'partial'
    && detail.targetTaskIds.includes(task.id))
  const inquiry = linkedInquiryTargetsForDetail(entry, detail).some(target => (target.kind !== 'task' || target.relation === 'partial')
    && (detail.targetFollowUpIds ?? []).includes(target.id))
  return supportedTask || inquiry
}

/** An absent answer is the purpose of a blank, not evidence that a blank has no value. */
function unjustifiedResearchOmission(entry: EntryBrief, seed: DetailSeed, detail: DetailAssessment, details: DetailAssessment[]) {
  if (seed.detailKind !== 'research_finding' || seed.contextCompleteness !== 'complete' || !entry.gapContextComplete
    || detail.sourceState !== 'missing' || detail.decision !== 'omit' || detail.answerEvidenceIds.length
    || !hasResearchRelevantFocus(entry, seed.anchorEvidenceIds)
    || !linkedTasksForDetail(entry, detail).length && !linkedInquiryTargetsForDetail(entry, detail).length
    && !(detail.targetFollowUpIds ?? []).some(id => entry.targetInquiryFocus?.some(target => target.id === id))) return false
  const practice = entry.facts.filter(fact => seed.anchorEvidenceIds.includes(fact.evidenceId))
  if (!practice.some(fact => /问卷|访谈|调研|用户研究|行为分析|共创/u.test(fact.text))) return false
  const reason = detail.reason
  const absenceOnly = /未(?:记录|说明|提供|明确)|没有.{0,8}(?:发现|观察|结论)|缺少.{0,8}(?:发现|观察|结论)|无法.{0,20}(?:推断|推测|补出|代写)|补写.{0,10}推断|不虚构|避免.{0,12}(?:虚构|推断|编造)/u.test(reason)
  if (!absenceOnly) return false
  // A duplicate can be checked against another actual finding disposition.
  if (/重复|已由|已经.{0,8}(?:呈现|覆盖)|前文/u.test(reason) && details.some(other => other.detailId !== detail.detailId
    && other.detailKind === 'research_finding' && ['keep', 'use_source', 'supplement'].includes(other.decision)
    && other.anchorEvidenceIds.some(id => seed.anchorEvidenceIds.includes(id)))) return false
  // These are editorial reasons independent of whether the answer exists. A
  // concrete explanation must name a real source practice or target task; a
  // bare "low_value / 不相关 / 需重新研究" cannot hide the original failure.
  const independentReason = /与.{1,40}(?:岗位|任务|目标).{0,20}(?:关联弱|关联较弱|无关|不相关)|(?:岗位|任务|目标).{1,40}(?:无关|不相关|不需要)|(?:必须|只能|需要|需).{0,12}(?:重新研究|重做调研|重新调研|重新访谈|重新采集)|没有.{0,8}(?:实际|真实)(?:开展|实施|完成)(?:研究|调研|访谈)/u.test(reason)
  const grounded = practice.some(fact => {
    const phrases = new Set((fact.text.match(/[\p{Script=Han}]{2,}/gu) ?? []).flatMap(run => Array.from({length: run.length - 1}, (_, i) => run.slice(i, i + 2)))
      .filter(phrase => !/^(?:参与|组织|形成|研究|调研|报告|完成|输出|提供|进行)$/u.test(phrase)))
    return [...phrases].filter(phrase => reason.includes(phrase)).length >= 2
  })
    || detail.targetTaskIds.some(id => reason.includes(id))
  const claimsNewStudy = /(?:必须|只能|需要|需).{0,12}(?:重新研究|重做调研|重新调研|重新访谈|重新采集)/u.test(reason)
  const sourceRequiresNewStudy = entry.gapContextFacts.some(fact => /尚未开展|尚未进行|未实施|待开展|计划访谈|记录.{0,5}(?:遗失|丢失|不可追溯)|无法访问.{0,8}(?:记录|材料)|需重新/u.test(fact.text))
  if (claimsNewStudy && !sourceRequiresNewStudy) return true
  return !(independentReason && grounded)
}

function recoveredResearchHint(entry: EntryBrief, detail: Pick<DetailAssessment, 'targetTaskIds' | 'anchorEvidenceIds'>) {
  const linked = bindDetailFollowUpFocus(entry, bindDetailTaskFocus(entry,
    {...detail, detailKind: 'research_finding' as const, decision: 'supplement' as const, targetFollowUpIds: []}))
  return targetedGapHint(entry, linked, null, detail.anchorEvidenceIds)
    ?? '补一项影响方案判断的实际研究发现，体现与目标岗位相关的研究判断能力。'
}

const GAP_HINT_ACTIONS: Record<DetailAssessment['detailKind'], string> = {
  role_detail: '补充本人在这项实践中的具体职责', project_name: '补充真实项目或模块名称',
  problem: '补充这项实践实际解决的问题', research_problem: '补充这项研究实际关注的问题',
  method: '补充这项实践实际采用的方法', design_deliverable: '补充实际交付的设计产物',
  metric_detail: '补充已有对比中唯一缺失的指标信息', implementation_stage: '补充这项工作的实际实施阶段',
  metric_definition: '补充该指标实际采用的判断标准', metric_period: '补充该结果实际统计的时间范围',
  metric_population: '补充该结果实际统计的对象范围', human_intervention: '补充仍需人工处理的实际环节',
  research_finding: '补充一项实际研究发现', research_sample: '补充实际调研对象或岗位范围',
}

function researchSourceContext(entry: EntryBrief, anchorEvidenceIds: readonly string[]) {
  const anchors = new Set(anchorEvidenceIds)
  const source = entry.facts.find(fact => anchors.has(fact.evidenceId))?.text.trim()
  if (!source) return undefined
  const clauses = source.split(/(?<=[，；。！？!?;])/u)
  let context = ''
  for (const clause of clauses) {
    if (context.length + clause.length > 56) break
    context += clause
  }
  return (context || source.slice(0, 56)).replace(/[；;。！？!?]+/gu, '，')
    .replace(/[\r\n\u2028\u2029<>`【】]/gu, ' ').replace(/\s+/gu, ' ')
    .replace(/，+/gu, '，').replace(/^，|，$/gu, '').trim().slice(0, 56)
}

/** Replace generic gap copy only when the assessment names a task linked to this entry. */
export function targetedGapHint(entry: EntryBrief, detail: Pick<DetailAssessment, 'detailKind' | 'targetTaskIds' | 'targetFollowUpIds'>,
  metric?: {missing: 'value' | 'unit' | 'month'} | null, anchorEvidenceIds: readonly string[] = []) {
  const priorityRank = {core: 0, supporting: 1, optional: 2, unclear: 3}
  const relationRank = {direct: 0, transferable: 1, partial: 2}
  const task = entry.targetTaskFocus?.filter(item => detail.targetTaskIds.includes(item.id)
    && (detail.detailKind !== 'research_finding' || isResearchRelevantTarget(item))
    && (!anchorEvidenceIds.length || item.evidenceIds.some(id => anchorEvidenceIds.includes(id))))
    .sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority]
      || relationRank[a.relation] - relationRank[b.relation]
      || a.id.localeCompare(b.id))[0]
  const inquiry = entry.targetInquiryFocus?.filter(item => (detail.targetFollowUpIds ?? []).includes(item.id)
    && (detail.detailKind !== 'research_finding' || isResearchRelevantTarget(item))
    && (!anchorEvidenceIds.length || item.evidenceIds.some(id => anchorEvidenceIds.includes(id))))
    .sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority] || a.id.localeCompare(b.id))[0]
  const focusItem = task ?? inquiry
  const focus = (focusItem?.unprovenAspect || focusItem?.text)?.replace(/[\r\n<>`【】“”‘’「」]/gu, ' ')
    .replace(/[。！？!?；;].*$/u, '').replace(/\s+/gu, ' ').trim().slice(0, 48)
  if (!focusItem || !focus) return undefined
  const action = detail.detailKind === 'metric_detail' && metric
    ? `补上这项对比中缺失的${({value: '数值', unit: '单位', month: '月份'} as const)[metric.missing]}`
    : GAP_HINT_ACTIONS[detail.detailKind]
  const sourceContext = detail.detailKind === 'research_finding' ? researchSourceContext(entry, anchorEvidenceIds) : undefined
  if (sourceContext) {
    const context = `「${sourceContext}」中的实际研究发现`
    if (task?.relation === 'partial') return `补充${context}，说明这项经历与“${focus}”任务的联系及可复用部分。`
    if (task?.relation === 'transferable') return `补充${context}，说明它如何迁移到“${focus}”任务。`
    if (!task && inquiry) return `补充${context}，说明它与“${focus}”要求的实际联系及覆盖范围，便于判断该经历与岗位的相关性。`
    return `补充${context}，说明它如何回应“${focus}”岗位要求。`
  }
  const lead = action
  const relation = task?.relation
  if (relation === 'partial') return `${lead}，说明这项经历与“${focus}”任务的联系及可复用部分。`
  if (relation === 'transferable') return `${lead}，说明这项经验如何迁移到“${focus}”任务。`
  if (!task && inquiry) return `${lead}，补充它与“${focus}”要求的实际联系及覆盖范围，便于判断该经历与岗位的相关性。`
  return `${lead}，说明这项信息与“${focus}”岗位要求的实际联系。`
}

/** Remove model-created research blanks that only borrow a non-research task link. */
export function removeUnrelatedResearchGaps(entry: EntryBrief, written: WrittenEntry): WrittenEntry {
  const gapIds = new Set((written.detailAssessments ?? []).filter(detail => detail.detailKind === 'research_finding'
    && detail.decision === 'supplement'
    && !hasResearchRelevantFocus(entry, detail.anchorEvidenceIds, [...detail.targetTaskIds, ...(detail.targetFollowUpIds ?? [])])
    && written.paragraphs.some(paragraph => paragraph.segments?.some(segment => segment.kind === 'optional_gap_clause'
      && segment.template === 'research_finding' && segment.detailId === detail.detailId)))
    .map(detail => detail.detailId))
  if (!gapIds.size) return written
  const paragraphs = written.paragraphs.map(paragraph => {
    if (!paragraph.segments?.some(segment => segment.kind === 'optional_gap_clause' && segment.detailId && gapIds.has(segment.detailId))) return paragraph
    const segments = normalizeOptionalGapPunctuation(paragraph.segments.filter(segment =>
      segment.kind !== 'optional_gap_clause' || !segment.detailId || !gapIds.has(segment.detailId)))
    return {...paragraph, segments, text: projectFactSegments(segments), evidenceIds: segmentEvidenceIds(segments)}
  })
  return {...written, paragraphs,
    detailAssessments: written.detailAssessments?.map(detail => gapIds.has(detail.detailId) ? {...detail,
      targetTaskIds: [], targetFollowUpIds: [], expressionState: 'not_used' as const, decision: 'omit' as const,
      reason: '当前岗位重点未涉及研究发现，保留已有研究实践，不追问与岗位无关的发现。'} : detail),
    actionReceipts: written.actionReceipts?.map(receipt => ({...receipt,
      detailIds: receipt.detailIds.filter(id => !gapIds.has(id))})),
  }
}

/** This only catches an answer explicitly declaring its own dimension undocumented. */
function explicitlyUndocumentedAnswer(item: EntryCoverage[number]) {
  const labels = item.element === 'responsibility' ? '本人(?:具体)?职责|个人职责|承担环节|责任范围'
    : item.element === 'project' ? '项目名称|项目背景|业务对象'
      : item.element === 'problem' ? '业务痛点|业务问题|具体问题|痛点'
        : item.element === 'solution' ? '解决方案|具体方案|实际行动|实施方式'
          : item.resultKind === 'deliverable' ? '交付物|研究产出|实际产出|交付成果'
            : item.resultKind === 'adoption' ? '采纳情况|实际采用情况|实际使用情况|落地情况'
              : '业务结果|业务成果|业务收益|业务增量|实际效果|结果|收益'
  return new RegExp(`(?:^|[，,；;。])\\s*(?:具体)?(?:${labels})(?:的)?(?:来源|材料|信息|证据|细节)?(?:尚|仍)?(?:未记录|未说明|未提供|未明确)(?=[，,；;。]|$)`, 'u').test(item.answer ?? '')
    || new RegExp(`(?:^|[，,；;。])\\s*(?:来源|源材料|当前材料|材料)(?:中)?(?:尚|仍)?(?:未记录|未说明|未提供|未明确)(?:具体的?)?(?:${labels})(?=[，,；;。]|$)`, 'u').test(item.answer ?? '')
}

function contradictoryCoverage(item: EntryCoverage[number]) {
  return item.status === 'known' && (explicitlyUndocumentedAnswer(item)
    || item.element === 'result' && ['unknown', 'not_applicable'].includes(item.resultKind ?? ''))
}

export function repairCoverageLedger(entry: EntryBrief, written: WrittenEntry): WrittenEntry {
  const allowed = new Set([...entry.facts.map(fact => fact.evidenceId),
    ...entry.gapContextFacts.filter(fact => fact.scopeId === entry.scopeId).map(fact => fact.evidenceId)])
  const project = new Set(entry.projectIdentity?.evidenceIds)
  const coverage = written.coverage?.map(item => {
    const ids = [...new Set(item.evidenceIds)]
    if (item.status === 'not_applicable') return item.evidenceIds.length
      ? {...item, evidenceIds: [], answer: '此要素不适用于本条。'} : item
    const rejected = ids.some(id => !allowed.has(id) && (item.element !== 'project' || !project.has(id)))
    if (rejected || (item.status === 'known' && !ids.length)) {
      // A coverage note never certifies the body. Discard its unverified
      // answer and keep the independently validated paragraphs intact.
      return {...item, status: 'ambiguous' as const, evidenceIds: [],
        answer: '该要素的覆盖说明缺少可核对的本条来源。',
        ...(item.element === 'result' ? {resultKind: 'unknown' as const} : {})}
    }
    return {...item, evidenceIds: ids, ...(contradictoryCoverage(item) ? {status: 'ambiguous' as const} : {})}
  })
  return {...written, coverage}
}

/** Only deterministic source signals become seeds; missing background is not automatically a gap. */
export function buildDetailSeeds(entry: EntryBrief, atoms: readonly EvidenceAtom[]): DetailSeed[] {
  if (entry.slot.kind !== 'business_bullet' || !entry.scopeId) return []
  const seeds: DetailSeed[] = []
  for (const signal of entry.sourceUncertainties ?? []) for (const {detailKind: kind, subject} of resumeDetailRequirements(signal)) {
    seeds.push({detailId: `detail:${digest([entry.scopeId, signal.evidenceId, kind, subject])}`, subjectKind: 'claim_qualification',
      subject, detailKind: kind,
      element: 'result', anchorEvidenceIds: [signal.evidenceId],
      contextCompleteness: entry.gapContextComplete ? 'complete' : 'incomplete', rationale: '仅补充影响理解的实施状态，保留本人参与及实际交付边界。', requiredDisposition: true})
  }
  const practice = atoms.filter(atom => atom.sourceScopeId === entry.scopeId && entry.facts.some(fact => fact.evidenceId === atom.evidenceId)
    && ['action', 'deliverable', 'responsibility', 'other'].includes(atom.claimType))
  const researchPractice = entry.facts.map(fact => ({fact, atom: atoms.find(atom => atom.evidenceId === fact.evidenceId)}))
    .filter(({fact, atom}) => /用户研究|用户调研|门店调研|问卷|访谈|行为分析|用户共创/u.test(`${fact.text} ${atom?.verbatimText ?? ''}`))
    .flatMap(({atom}) => atom ? [atom] : [])
  const relatedEvidenceIds = new Set([
    ...(entry.targetTaskFocus ?? []).filter(target => ['core', 'supporting'].includes(target.priority)
      && isResearchRelevantTarget(target)).flatMap(target => target.evidenceIds),
    ...(entry.targetInquiryFocus ?? []).filter(target => ['core', 'supporting'].includes(target.priority)
      && isResearchRelevantTarget(target)).flatMap(target => target.evidenceIds),
  ])
  const researchAnchors = (entry.section === 'research' ? practice : researchPractice)
    .filter(atom => relatedEvidenceIds.has(atom.evidenceId))
  if (researchAnchors.length) seeds.push({detailId: `detail:${digest([entry.scopeId, 'research_finding'])}`,
    subjectKind: 'experience_detail', subject: entry.projectIdentity?.text ?? '本项研究', detailKind: 'research_finding', element: 'result',
    anchorEvidenceIds: researchAnchors.map(atom => atom.evidenceId), contextCompleteness: entry.gapContextComplete ? 'complete' : 'incomplete',
    rationale: '检查已有研究材料是否包含一项具体发现；有答案直接使用，无答案且有价值才留短空，不能推断采纳或收益。', requiredDisposition: true})
  return seeds
}

export function inspectDetailLedger(input: {entry: EntryBrief; written: WrittenEntry}): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const report = (code: string, text: string, subcode?: string, detailId?: string) =>
    issues.push({...writingIssue(code, input.entry.slot.outputPath, [], text), ...(subcode ? {subcode} : {}), ...(detailId ? {detailId} : {})})
  const details = input.written.detailAssessments ?? []
  const seen = new Set<string>()
  for (const seed of input.entry.detailSeeds ?? []) {
    const matches = details.filter(item => item.detailId === seed.detailId)
    if (matches.length !== 1) report('WRITER_DETAIL_SEED_UNRESOLVED', `服务端候选 ${seed.detailId} 必须逐项且恰好处置一次，不能返回空清单。`)
    else if (matches[0].detailKind !== seed.detailKind || matches[0].element !== seed.element
      || !matches[0].anchorEvidenceIds.some(id => seed.anchorEvidenceIds.includes(id))
      || seed.subjectKind === 'claim_qualification' && matches[0].subject !== seed.subject) report('WRITER_DETAIL_SEED_UNRESOLVED', '候选处置必须保留缺失维度、独立指标对象和原实践锚点，不能合并多个指标口径。')
    else if (unjustifiedResearchOmission(input.entry, seed, matches[0], details)) report('WRITER_GAP_OMISSION_INVALID',
      `候选 ${seed.detailId} 有真实研究实践、完整上下文及相关目标任务，但仅以“未记录答案/无法代写会推断”为由省略。缺少答案正是留空适用情形：保留已知研究动作，用 research_finding 留一项具体发现的短空并给出单句岗位价值提示；不代填发现、不假设采纳或收益。确有重复、低相关性或须重新研究时，应给出独立、具体且有来源依据的原因。`)
  }
  for (const detail of details) {
    if (input.entry.targetTaskFocus && detail.targetTaskIds.length && !detailHasLinkedTask(input.entry, detail)) {
      report('WRITER_DETAIL_INVALID', '补充项关联的岗位任务必须与该细节锚定的简历事实存在已验证的匹配关系。', 'TASK_EVIDENCE_LINK_INVALID', detail.detailId)
    }
    const linkedTasks = linkedTasksForDetail(input.entry, detail)
    const linkedSupportedTasks = linkedTasks.filter(task => task.relation !== 'partial')
    const linkedInquiry = linkedInquiryTargetsForDetail(input.entry, detail)
    const hasLinkedTarget = detail.targetTaskIds.some(id => linkedSupportedTasks.some(task => task.id === id))
      || (detail.targetFollowUpIds ?? []).some(id => linkedInquiry.some(target => target.id === id
        && (target.kind !== 'task' || target.relation === 'partial')))
    if (detail.decision === 'supplement' && (linkedTasks.length || linkedInquiry.length) && !hasLinkedTarget) {
      report('WRITER_DETAIL_INVALID', '该补充项锚定的简历事实与岗位任务存在已验证或部分相关的联系；补充决策必须关联对应任务，提示语才能说明这项信息如何帮助判断经历与岗位的关系。', 'TASK_LINK_REQUIRED', detail.detailId)
    }
    if (isMatchExpansionDetail(input.entry, detail)
      && (detail.answerEvidenceIds.length || !hasLinkedMatchExpansionTarget(input.entry, detail))) {
      report('WRITER_DETAIL_INVALID', '岗位匹配扩展必须询问尚未由来源证明的方面，并绑定与当前锚点直接关联的岗位目标。',
        'MATCH_FOCUS_REQUIRED', detail.detailId)
    }
    const key = JSON.stringify([detail.subject, detail.detailKind, [...detail.anchorEvidenceIds].sort()])
    if (seen.has(key)) report('WRITER_DETAIL_INVALID', '同一个事实和缺失维度不能重复建立填写项。')
    seen.add(key)
  }
  for (const item of input.written.coverage ?? []) {
    if (!item.answer?.trim() || !item.resultKind && item.element === 'result') report('WRITER_COVERAGE_ANSWER_MISSING', '五要素必须给出具体语义回答或明确为何未知；结果区分交付物、采纳与业务成果。')
    if (contradictoryCoverage(item)) {
      report('WRITER_COVERAGE_INVALID', `五要素${item.element}自报未记录这一维度或结果类型未知，不能同时标为known；请保留实际已有回答，并将未明方面标为missing或ambiguous，不强造填写格。`,
        'COVERAGE_STATUS_CONTRADICTION')
    }
  }
  return issues
}

export function stableDetailIds(entry: EntryBrief, details: DetailAssessment[]): Map<string, string> {
  const seeds = new Set(entry.detailSeeds?.map(seed => seed.detailId))
  return new Map(details.map(detail => [detail.detailId, seeds.has(detail.detailId) ? detail.detailId
    : `detail:${digest([entry.scopeId, detail.detailKind, detail.subject, [...detail.anchorEvidenceIds].sort()])}`]))
}

/** Move only the existing optional clause, with its original template, hint and metric metadata. */
export function relocateMisplacedGap(entry: EntryBrief, written: WrittenEntry, issue: ValidationIssue): WrittenEntry {
  if (issue.code !== 'WRITER_DETAIL_INVALID' || issue.subcode !== 'ANCHOR_NOT_RENDERED_IN_PARAGRAPH'
    || issue.paragraphIndex === undefined || issue.segmentIndex === undefined || !issue.detailId
    || entry.slot.kind !== 'business_bullet' || !entry.scopeId || !entry.gapContextComplete) return written
  const source = written.paragraphs[issue.paragraphIndex]
  const gap = source?.segments?.[issue.segmentIndex]
  const detail = written.detailAssessments?.find(item => item.detailId === issue.detailId)
  if (gap?.kind !== 'optional_gap_clause' || gap.detailId !== issue.detailId || detail?.decision !== 'supplement'
    || detail.detailKind !== gap.template || !['missing', 'ambiguous'].includes(detail.sourceState)
    || detail.answerEvidenceIds.length || !detail.anchorEvidenceIds.length) return written
  const admitted = new Set(entry.facts.filter(fact => fact.scopeId === entry.scopeId).map(fact => fact.evidenceId))
  if (!detail.anchorEvidenceIds.every(id => admitted.has(id))) return written
  // A punctuation segment can share its preceding fact's citations. Only a
  // substantive fact carrying every anchor identifies a place to insert the gap.
  const targets = written.paragraphs.filter(paragraph => detail.anchorEvidenceIds.every(id => paragraph.evidenceIds.includes(id)))
  if (targets.length !== 1 || targets[0] === source) return written
  const target = targets[0]
  if (written.actionReceipts?.some(receipt => receipt.detailIds.includes(detail.detailId)
    && (!target.unitId || !receipt.unitIds.includes(target.unitId)))) return written
  const anchors = (target.segments ?? []).flatMap((segment, index) => segment.kind === 'fact'
    && /[\p{L}\p{N}]/u.test(segment.text) && detail.anchorEvidenceIds.every(id => segment.evidenceIds.includes(id)) ? [index] : [])
  if (anchors.length !== 1) return written
  const paragraphs = written.paragraphs.map((paragraph, index) => {
    if (paragraph !== target && index !== issue.paragraphIndex) return paragraph
    const segments = [...paragraph.segments!]
    if (paragraph === target) segments.splice(anchors[0] + 1, 0, gap)
    else segments.splice(issue.segmentIndex!, 1)
    return {...paragraph, segments: normalizeOptionalGapPunctuation(segments)}
  })
  return {...written, paragraphs}
}

/** Last-resort, per-entry source projection after bounded correction. No unresolved result is promoted. */
export function safeRecoveredEntry(entry: EntryBrief, rejected?: {written: WrittenEntry; issues: ValidationIssue[]; otherEntries?: WrittenEntry[]; renderedSkills?: Array<{text: string; evidenceIds: string[]}>; sourceParagraphIndices?: readonly number[]}): WrittenEntry {
  if (rejected) {
    const recovered = recoverInvalidOptionalGapsAndSourceFacts(entry, rejected)
    if (recovered) return recovered
  }
  if (rejected?.issues.some(issue => issue.code === 'WRITER_DETAIL_INVALID'
    && ['ANCHOR_NOT_RENDERED_IN_PARAGRAPH', 'DECISION_GAP_MISMATCH'].includes(issue.subcode ?? ''))) {
    // Replacing paragraphs with source facts cannot restore a missing or unanchored clause.
    throw new SupportedWritingError(rejected.issues)
  }
  if (rejected?.issues.length && rejected.issues.every(issue => issue.code === 'WRITER_GAP_OMISSION_INVALID')) {
    const invalidDetails = new Set((entry.detailSeeds ?? []).filter(seed => {
      const detail = rejected.written.detailAssessments?.find(detail => detail.detailId === seed.detailId)
      return detail && unjustifiedResearchOmission(entry, seed, detail, rejected.written.detailAssessments ?? [])
    }).map(seed => seed.detailId))
    const written = structuredClone(rejected.written)
    for (const detailId of invalidDetails) {
      const detail = written.detailAssessments!.find(item => item.detailId === detailId)!
      detail.targetTaskIds = bindDetailTaskFocus(entry, {...detail, decision: 'supplement'}).targetTaskIds
      detail.targetFollowUpIds = bindDetailFollowUpFocus(entry, {...detail, decision: 'supplement'}).targetFollowUpIds ?? []
      const paragraph = written.paragraphs.find(item => item.evidenceIds.some(id => detail.anchorEvidenceIds.includes(id)))
      if (!paragraph?.segments) throw new SupportedWritingError(rejected.issues)
      const segments = [...paragraph.segments]
      const gap = {kind: 'optional_gap_clause' as const, template: 'research_finding' as const, detailId,
        hint: recoveredResearchHint(entry, detail)}
      const last = segments.at(-1)
      if (last?.kind === 'fact' && /^[。；;！!？?]$/u.test(last.text.trim())) segments.splice(segments.length - 1, 0, gap)
      else segments.push(gap)
      const normalized = normalizeOptionalGapPunctuation(segments)
      if (projectFactSegments(normalized) !== paragraph.text) throw new SupportedWritingError(rejected.issues)
      Object.assign(paragraph, {segments: normalized, text: projectFactSegments(normalized), evidenceIds: segmentEvidenceIds(normalized)})
      Object.assign(detail, {decision: 'supplement', expressionState: 'underspecified',
        reason: '已有真实研究实践且对应目标任务，缺少答案不构成省略理由；以短空承接具体研究发现，不代填结果。'})
    }
    return written
  }
  const facts = entry.facts.filter(fact => !entry.sourceUncertainties?.some(signal => signal.evidenceId === fact.evidenceId)
    || entry.informationRouting?.some(assertion => assertion.evidenceId === fact.evidenceId && assertion.resumeText))
  const core = facts.filter(fact => entry.coreEvidenceIds.includes(fact.evidenceId))
  const duplicateSkill = entry.section === 'skills' && rejected?.issues.some(issue => ['WRITER_SKILL_CASE_REPEATED', 'WRITER_SKILL_DIMENSIONS_REPEATED'].includes(issue.code))
  const retained = core.length ? core : facts.slice(0, 1)
  if (!retained.length) throw new SupportedWritingError([writingIssue('WRITER_RECOVERY_NO_SAFE_FACT', entry.slot.outputPath, [],
    '局部恢复没有可准入的来源事实，不能通过清空条目交付。')])
  if (rejected?.issues.length && entry.slot.kind === 'business_bullet'
    && rejected.issues.every(issue => issue.code === 'WRITER_EVIDENCE_INVALID'
      && issue.paragraphIndex !== undefined && issue.segmentIndex !== undefined)) {
    const allowed = new Set(facts.map(fact => fact.evidenceId))
    const contextOnly = new Set(entry.gapContextFacts.filter(fact => fact.scopeId === entry.scopeId
      && !allowed.has(fact.evidenceId)).map(fact => fact.evidenceId))
    const invalid = rejected.issues.flatMap(issue => issue.evidenceIds.filter(id => !allowed.has(id)))
    if (!invalid.length || invalid.some(id => !contextOnly.has(id))) throw new SupportedWritingError(rejected.issues)
    const paragraphs = rejected.written.paragraphs.flatMap((paragraph, paragraphIndex) => {
      const affected = rejected.issues.filter(issue => issue.paragraphIndex === paragraphIndex)
      if (!affected.length) return [paragraph]
      if (!paragraph.segments) throw new SupportedWritingError(rejected.issues)
      const failed = new Set(affected.map(issue => issue.segmentIndex))
      const safeFactRemains = paragraph.segments.some((segment, index) => !failed.has(index)
        && segment.kind === 'fact' && segment.text.trim() && segment.evidenceIds.every(id => allowed.has(id)))
      const gapAnchors = new Set(paragraph.segments.flatMap(segment => segment.kind === 'optional_gap_clause'
        ? rejected.written.detailAssessments?.find(detail => detail.detailId === segment.detailId)?.anchorEvidenceIds ?? [] : []))
      const restored = new Set<string>()
      const segments = paragraph.segments.flatMap((segment, segmentIndex) => {
        if (!failed.has(segmentIndex)) return [segment]
        if (segment.kind !== 'fact') throw new SupportedWritingError(rejected.issues)
        const cited = facts.filter(fact => segment.evidenceIds.includes(fact.evidenceId))
        // A preserved blank needs its own admitted practice anchor. Copy that
        // source verbatim only when removing the bad claim leaves no safe fact.
        const sources = cited.length || safeFactRemains ? cited : facts.filter(fact => gapAnchors.has(fact.evidenceId))
        return sources.filter(fact => !restored.has(fact.evidenceId)).map(fact => {
          restored.add(fact.evidenceId)
          return {kind: 'fact' as const, text: fact.text, evidenceIds: [fact.evidenceId]}
        })
      })
      if (!segments.some(segment => segment.kind === 'fact' && segment.text.trim())) {
        if (segments.some(segment => segment.kind !== 'fact')) throw new SupportedWritingError(rejected.issues)
        return []
      }
      const normalized = normalizeOptionalGapPunctuation(segments)
      return [{...paragraph, segments: normalized, text: projectFactSegments(normalized), evidenceIds: segmentEvidenceIds(normalized)}]
    })
    if (paragraphs.length) {
      const units = new Set(paragraphs.map(paragraph => paragraph.unitId))
      return {...rejected.written, paragraphs,
        actionReceipts: rejected.written.actionReceipts?.filter(receipt => receipt.unitIds.every(id => units.has(id)))}
    }
  }
  const coverage: EntryCoverage = ['responsibility', 'project', 'problem', 'solution', 'result'].map(value => {
    const element = value as import('@/shared/resume-completion').FiveElement
    if (entry.slot.kind !== 'business_bullet') return {element, status: 'not_applicable', evidenceIds: [],
      answer: '本条按来源保留技能或教育等事实，不强套项目经历五要素。', resultKind: 'not_applicable'}
    if (element === 'project' && entry.projectIdentity?.text && entry.projectIdentity.evidenceIds.length) return {
      element, status: 'known', evidenceIds: entry.projectIdentity.evidenceIds, answer: entry.projectIdentity.text, resultKind: 'not_applicable'}
    const support = retained.filter(fact => element === 'responsibility' ? fact.claimType === 'responsibility'
      : element === 'problem' ? fact.contextRole === 'problem'
      : element === 'solution' ? ['action', 'deliverable'].includes(fact.claimType)
      : element === 'result' ? ['result', 'deliverable'].includes(fact.claimType) : false)
    if (support.length) return {element, status: 'known', evidenceIds: support.map(fact => fact.evidenceId),
      answer: support.map(fact => fact.text).join('；').slice(0, 600),
      resultKind: element === 'result' ? support.some(fact => fact.claimType === 'result') ? 'business_outcome' : 'deliverable' : 'not_applicable'}
    return {element, status: 'ambiguous', evidenceIds: [], answer: '本条仅恢复已核对来源，其他方面尚未重新评估；不据此判断事实缺失或建立填写格。',
      resultKind: element === 'result' ? 'unknown' : 'not_applicable'}
  })
  const fallback: WrittenEntry = {entryId: entry.entryId, coverage,
    detailAssessments: (entry.detailSeeds ?? []).map(seed => ({detailId: seed.detailId, element: seed.element, detailKind: seed.detailKind,
      subject: seed.subject, anchorEvidenceIds: seed.anchorEvidenceIds, targetTaskIds: [], sourceState: 'context_incomplete', answerEvidenceIds: [],
      expressionState: 'not_used', decision: 'omit', reason: '本条局部修复耗尽，暂时保留安全来源表达；该候选未通过核对，未伪装为已完成。', benefit: seed.rationale.slice(0, 120)})),
    uncertaintyResolutions: (entry.sourceUncertainties ?? []).map(signal => ({uncertaintyId: signal.uncertaintyId,
      action: 'use_safe_facts', claimId: null, reason: 'safe_alternative', explanation: '本条恢复为安全行动，待补证结果未进入正文。'})),
    actionReceipts: [], paragraphs: duplicateSkill ? recoverSkillParagraphs(entry, facts, rejected!) : retained.map((fact, index) => ({unitId: `${entry.entryId}:recovery:${index}`, role: 'detail', text: fact.text, evidenceIds: [fact.evidenceId],
      segments: [{kind: 'fact', text: fact.text, evidenceIds: [fact.evidenceId]}]}))}
  // An error with a reliable paragraph location must not erase separately valid
  // sentences or their clozes. Any changed unit is still fully revalidated.
  const located = rejected?.sourceParagraphIndices ?? rejected?.issues.map(issue => issue.paragraphIndex).filter((index): index is number => index !== undefined)
  if (rejected && located?.length && (rejected.sourceParagraphIndices !== undefined || rejected.issues.every(issue => issue.paragraphIndex !== undefined))
    && entry.slot.kind === 'business_bullet') {
    const failed = new Set(located)
    const paragraphs = rejected.written.paragraphs.flatMap((paragraph, index) => {
      if (!failed.has(index)) return [paragraph]
      // A known valuable blank cannot disappear merely because its containing
      // sentence failed another gate. Leave it blocked for a semantic repair.
      if (paragraph.segments?.some(segment => segment.kind !== 'fact')) throw new SupportedWritingError(rejected.issues)
      const sources = facts.filter(fact => paragraph.evidenceIds.includes(fact.evidenceId))
      if (!sources.length) return []
      return sources.map((fact, factIndex) => ({unitId: `${entry.entryId}:recovery:${index}:${factIndex}`, role: paragraph.role,
        text: fact.text, evidenceIds: [fact.evidenceId], segments: [{kind: 'fact' as const, text: fact.text, evidenceIds: [fact.evidenceId]}]}))
    })
    if (paragraphs.length) {
      const retainedUnits = new Set(paragraphs.map(paragraph => paragraph.unitId))
      const details = rejected.written.detailAssessments ?? []
      return {...rejected.written, paragraphs,
        // Keep detail truth and valid blanks; unresolved affected decisions are
        // rejected again rather than silently reclassified as absent context.
        detailAssessments: details,
        actionReceipts: rejected.written.actionReceipts?.filter(receipt => receipt.unitIds.every(id => retainedUnits.has(id))),
      }
    }
  }
  if (rejected && entry.slot.kind === 'business_bullet'
    && rejected.written.paragraphs.some(paragraph => paragraph.segments?.some(segment => segment.kind !== 'fact'))
    && rejected.issues.some(issue => issue.code !== 'WRITER_EVIDENCE_INVALID')) throw new SupportedWritingError(rejected.issues)
  // A future/context-only paragraph must not erase a separately valid research
  // paragraph. Keep the latter only after bounded repairs, then revalidate the
  // entire entry and document through the unchanged fact and gap gates.
  if (!rejected?.issues.length || rejected.issues.some(issue => issue.code !== 'WRITER_EVIDENCE_INVALID')) return fallback
  const allowed = new Set(facts.map(fact => fact.evidenceId))
  const contextOnly = new Set(entry.gapContextFacts.filter(fact => fact.scopeId === entry.scopeId && !allowed.has(fact.evidenceId)).map(fact => fact.evidenceId))
  const invalid = rejected.written.paragraphs.flatMap(paragraph => paragraph.evidenceIds).filter(id => !allowed.has(id))
  if (!invalid.length || invalid.some(id => !contextOnly.has(id))) return fallback
  const paragraphs = rejected.written.paragraphs.filter(paragraph => paragraph.evidenceIds.length
    && paragraph.evidenceIds.every(id => allowed.has(id)))
  if (!paragraphs.length || paragraphs.length === rejected.written.paragraphs.length) return fallback
  const usedIds = new Set(paragraphs.flatMap(paragraph => paragraph.evidenceIds))
  const gapIds = new Set(paragraphs.flatMap(paragraph => paragraph.segments?.flatMap(segment => segment.kind === 'optional_gap_clause'
    ? segment.detailId ? [segment.detailId] : [] : segment.kind === 'dependent_claim' ? segment.requiredDetailIds : []) ?? []))
  const claims = new Set(paragraphs.flatMap(paragraph => paragraph.segments?.flatMap(segment => segment.kind === 'dependent_claim' ? [segment.claimId] : []) ?? []))
  const units = new Set(paragraphs.map(paragraph => paragraph.unitId))
  return {...fallback, paragraphs: [...paragraphs, ...fallback.paragraphs.filter(paragraph => paragraph.evidenceIds.some(id => !usedIds.has(id)))],
    detailAssessments: (rejected.written.detailAssessments ?? []).map(detail => gapIds.has(detail.detailId) ? detail
      : {...detail, decision: 'omit' as const, reason: '关联段落未通过来源准入，已省略；该细节不冒称已使用或已补齐。'}),
    uncertaintyResolutions: (rejected.written.uncertaintyResolutions ?? []).map(resolution => resolution.claimId && claims.has(resolution.claimId)
      ? resolution : {...resolution, action: 'use_safe_facts' as const, claimId: null, reason: 'safe_alternative' as const,
        explanation: '不安全上下文段落已省略，保留独立通过核对的实际行动。'}),
    actionReceipts: rejected.written.actionReceipts?.filter(receipt => receipt.unitIds.every(id => units.has(id))),
  }
}
