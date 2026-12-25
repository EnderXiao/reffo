import { createHash } from 'node:crypto'
import type { EvidenceAtom, ResumeEvidenceBundle, V5ResumePlan } from '@/v5/types'
import type { JobFitMap } from '@/v5/targeting/contracts'
import type { JobTarget } from '@/v5/targeting/profile'
import { targetingSelectionBasis } from '@/v5/targeting/fit'
import { buildWritingFact } from '@/v5/writing/facts'
import { editorialTerms, termOverlap } from '@/v5/writing/editorial'

export const WRITING_FOCUS_VERSION = 'writing-focus-v2' as const
export const SUPPORTED_WRITING_FOCUS_VERSIONS = ['writing-focus-v1', WRITING_FOCUS_VERSION] as const
export interface WritingFocus {
  focusId: string
  targetId: string
  targetKind: 'task' | 'condition' | 'attribute'
  title: string
  priority: JobTarget['priority']
  selectionBasis: 'supported' | 'partial_practice'
  evidenceIds: string[]
  requirementIds: string[]
  taskIds: string[]
  coverageKey: string
  limitation: string
}
export interface ScopeSelectionDecision {
  scopeId: string
  disposition: 'selected' | 'omitted'
  reason: 'core_focus_protection' | 'incremental_coverage' | 'concrete_practice' | 'project_budget'
  focusIds: string[]
  alternativeScopeIds: string[]
}
export type WritingFocusCoverage = { numerator: number; denominator: number }

/** Projects that uniquely support uncovered core focuses receive first-pass slots. */
export function coreFocusProtectedProjectScopes(input: {
  scopes: ReadonlyMap<string, EvidenceAtom[]>
  focus: WritingFocus[]
  coveredEvidenceIds?: Iterable<string>
}): Set<string> {
  const coveredEvidence = new Set(input.coveredEvidenceIds ?? [])
  const coveredFocus = new Set(input.focus.filter(focus => focus.evidenceIds.some(id => coveredEvidence.has(id)))
    .map(focus => focus.coverageKey))
  const protectedScopes = new Set<string>()
  for (const focus of input.focus.filter(item => item.priority === 'core' && !coveredFocus.has(item.coverageKey))) {
    const candidates = [...input.scopes].filter(([, atoms]) => atoms.some(atom => focus.evidenceIds.includes(atom.evidenceId)
      && sourcePracticeFacets(atom).length > 0))
    if (candidates.length === 1) protectedScopes.add(candidates[0]![0])
  }
  return protectedScopes
}

const priority = { core: 30, supporting: 12, optional: 4, unclear: 0 }
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)
const unique = (values: string[]) => [...new Set(values)].sort()
const GENERIC_CJK_FOCUS_TERMS = new Set(['产品', '项目', '业务', '团队', '用户', '能力', '工作', '需求', '负责', '完成', '支持', '推动', '设计'])

function cjkFocusTerms(text: string) {
  const terms = new Set<string>()
  for (const run of text.normalize('NFKC').match(/\p{Script=Han}+/gu) ?? []) {
    for (const size of [2, 3]) for (let index = 0; index <= run.length - size; index += 1) {
      const term = run.slice(index, index + size)
      if (!GENERIC_CJK_FOCUS_TERMS.has(term)) terms.add(term)
    }
  }
  return terms
}

function evidenceFocusOverlap(focus: WritingFocus, atom: EvidenceAtom) {
  const targetTerms = editorialTerms(focus.title), targetPhrases = cjkFocusTerms(focus.title)
  const sourceTerms = editorialTerms(atom.verbatimText), sourcePhrases = cjkFocusTerms(atom.verbatimText)
  const wordOverlap = termOverlap(targetTerms, sourceTerms)
  const phraseOverlap = termOverlap(targetPhrases, sourcePhrases)
  return Math.min(8, wordOverlap + Math.min(4, phraseOverlap) * 0.5)
}

function focusBaseWeight(focus: WritingFocus) {
  return priority[focus.priority] * (focus.selectionBasis === 'partial_practice' ? 0.75 : 1)
}

function evidenceFocusWeight(focus: WritingFocus, atom: EvidenceAtom) {
  return focusBaseWeight(focus) * (1 + evidenceFocusOverlap(focus, atom) / 4)
}

function focusWeight(focus: WritingFocus, atoms: readonly EvidenceAtom[]) {
  const overlap = Math.max(0, ...atoms
    .filter(atom => focus.evidenceIds.includes(atom.evidenceId))
    .map(atom => evidenceFocusOverlap(focus, atom)))
  return focusBaseWeight(focus) * (1 + overlap / 4)
}

/** Allocate body facts by marginal JD value while respecting the project cap.
 * A matching focus receives one strong selection credit. Further facts still
 * compete on their actual relevance and source quality. */
export function selectWritingEvidence(input: {
  atoms: EvidenceAtom[]
  focus: WritingFocus[]
  projectScopeIds: ReadonlySet<string>
  limit: number
  projectLimit: number
  seedEvidenceIds?: Iterable<string>
  targetingScores?: ReadonlyMap<string, number>
  compareAtoms: (a: EvidenceAtom, b: EvidenceAtom) => number
}): string[] {
  const atoms = [...input.atoms]
  const focusGroups = new Map<string, Map<string, number>>()
  const evidenceById = new Map(atoms.map(atom => [atom.evidenceId, atom]))
  for (const focus of input.focus) {
    const current = focusGroups.get(focus.coverageKey) ?? new Map<string, number>()
    for (const id of focus.evidenceIds) {
      const atom = evidenceById.get(id)
      if (atom) current.set(id, Math.max(current.get(id) ?? 0, evidenceFocusWeight(focus, atom)))
    }
    focusGroups.set(focus.coverageKey, current)
  }

  const selected = new Set(input.seedEvidenceIds ?? [])
  const coveredFocus = new Set<string>()
  const selectedProjectScopes = new Set<string>()
  const selectedScopeCounts = new Map<string, number>()
  const coveredFacets = new Set<string>()
  const scopeCap = Math.max(2, Math.ceil(input.limit / 3))
  for (const id of selected) {
    const atom = atoms.find(item => item.evidenceId === id)
    if (!atom) continue
    selectedScopeCounts.set(atom.sourceScopeId, (selectedScopeCounts.get(atom.sourceScopeId) ?? 0) + 1)
    if (input.projectScopeIds.has(atom.sourceScopeId)) selectedProjectScopes.add(atom.sourceScopeId)
    for (const [key, evidenceWeights] of focusGroups) if (evidenceWeights.has(id)) coveredFocus.add(key)
    for (const facet of sourcePracticeFacets(atom)) coveredFacets.add(facet)
  }

  while (selected.size < input.limit) {
    const candidates = atoms.filter(atom => {
      if (selected.has(atom.evidenceId)) return false
      if (input.projectScopeIds.has(atom.sourceScopeId) && !selectedProjectScopes.has(atom.sourceScopeId)
        && selectedProjectScopes.size >= input.projectLimit) return false
      return true
    })
    if (!candidates.length) break

    const bounded = input.targetingScores ? candidates.filter(atom =>
      (selectedScopeCounts.get(atom.sourceScopeId) ?? 0) < scopeCap) : candidates
    const pool = bounded.length ? bounded : candidates
    const marginalFocus = (atom: EvidenceAtom) => [...focusGroups].reduce((sum, [key, group]) =>
      !coveredFocus.has(key) ? sum + (group.get(atom.evidenceId) ?? 0) : sum, 0)
    const marginalFacets = (atom: EvidenceAtom) => sourcePracticeFacets(atom)
      .filter(facet => !coveredFacets.has(facet)).length
    const score = (atom: EvidenceAtom) => marginalFocus(atom) * 40
      + marginalFacets(atom) * 4
      + (input.targetingScores?.get(atom.evidenceId) ?? 0) * 0.5
      + (selectedScopeCounts.get(atom.sourceScopeId) ? 0 : 2)
      + (['result', 'deliverable'].includes(atom.claimType) ? 3 : 0)
      + (atom.attributionLevel === 'owned' || atom.attributionLevel === 'drove' ? 1 : 0)

    pool.sort((left, right) => score(right) - score(left)
      || input.compareAtoms(left, right)
      || left.sourceScopeId.localeCompare(right.sourceScopeId)
      || left.evidenceId.localeCompare(right.evidenceId))
    const chosen = pool[0]!
    selected.add(chosen.evidenceId)
    selectedScopeCounts.set(chosen.sourceScopeId, (selectedScopeCounts.get(chosen.sourceScopeId) ?? 0) + 1)
    if (input.projectScopeIds.has(chosen.sourceScopeId)) selectedProjectScopes.add(chosen.sourceScopeId)
    for (const [key, evidenceWeights] of focusGroups) if (evidenceWeights.has(chosen.evidenceId)) coveredFocus.add(key)
    for (const facet of sourcePracticeFacets(chosen)) coveredFacets.add(facet)
  }
  return [...selected]
}

/** Internal selection facets describe source practice, never a qualification verdict. */
export function sourcePracticeFacets(atom: EvidenceAtom): string[] {
  if (!isWritingFocusPractice(atom) || atom.riskFlags.includes('future_or_planned')) return []
  const text = atom.verbatimText
  const facets: string[] = []
  if (/用户研究|用户调研|门店调研|访谈|问卷/u.test(text)) facets.push('user_research')
  if (/设计|原型|交互方案/u.test(text)) facets.push('solution_design')
  if (/(?:AI|大模型|人工智能|智能问答|智能辅导)/iu.test(text) && /设计|原型|方案|交互/u.test(text)) facets.push('intelligent_application_design')
  if (/埋点|指标体系|数据分析|数据看板/u.test(text)) facets.push('data_instrumentation')
  if (/行为分析|行为路径分析|用户路径分析/u.test(text)) facets.push('behavior_analysis')
  if (/流程|工作流|权限/u.test(text) && /设计|梳理|重构|优化/u.test(text)) facets.push('workflow_design')
  if (/任务/u.test(text) && /配置|模板|下发|执行|回执|考核|回收|多动作/u.test(text)) facets.push('task_operations')
  if (/目标/u.test(text) && /分配|下发|拆解|多组织|挑战|及时率|达成/u.test(text)) facets.push('goal_management')
  if (/激励|奖罚|提成|营销工资/u.test(text) && /规则|方案|配置|计算|覆盖|查看|反馈/u.test(text)) facets.push('incentive_operations')
  if (/营运|运营|门店|员工/u.test(text) && /流水|坪效|人效|周转率|及时率|完成率|替代率|触达/u.test(text)) facets.push('store_operations_metrics')
  if (/监控|日志|排障|复现/u.test(text) && /上线|发布|修复|定位/u.test(text)) facets.push('release_diagnosis')
  if (/A\s*\/\s*B\s*(?:测试|实验|test)/iu.test(text)) facets.push('experiment_validation')
  if (/定价|价格策略|商业模式|商业化|竞品分析/u.test(text)) facets.push('commercial_planning')
  if (/知识库|知识体系|内容审核|知识沉淀/u.test(text)) facets.push('knowledge_operations')
  return facets
}

export function isWritingFocusPractice(atom: EvidenceAtom): boolean {
  return ['action', 'responsibility', 'deliverable', 'result'].includes(atom.claimType)
    && !atom.riskFlags.includes('self_assessment_only')
    && !(atom.claimType === 'result' && (atom.riskFlags.includes('uncertain') || /待补证|待核实|口径.{0,5}未/u.test(atom.verbatimText)))
    && buildWritingFact(atom) !== null
}

/** A writing focus selects bounded practice; it never changes a qualification verdict. */
export function buildWritingFocus(input: { resume: ResumeEvidenceBundle; targets: JobTarget[]; fit: JobFitMap }): WritingFocus[] {
  const targets = new Map(input.targets.map(target => [target.id, target]))
  const evidence = new Map(input.resume.evidenceAtoms.map(atom => [atom.evidenceId, atom]))
  return input.fit.links.flatMap((link): WritingFocus[] => {
    const target = targets.get(link.targetId)
    if (!target || target.kind === 'requirement' || target.basis === 'unknown') return []
    const evidenceIds = unique(link.evidenceIds.filter(id => {
      const atom = evidence.get(id)
      return atom && isWritingFocusPractice(atom) && targetingSelectionBasis(link, atom)
    }))
    if (!evidenceIds.length) return []
    const taskIds = unique(target.taskIds)
    // Repeated task/condition/attribute labels over the same practice receive one
    // coverage credit. A different evidence set can preserve a specific facet.
    const coverageKey = digest({ family: taskIds.length ? taskIds : [target.id], evidenceIds })
    return [{ focusId: `focus_${digest(target.id)}`, targetId: target.id, targetKind: target.kind,
      title: target.text, priority: target.priority,
      selectionBasis: link.status === 'weak_signal' ? 'partial_practice' : 'supported',
      evidenceIds, requirementIds: unique(target.requirementIds), taskIds, coverageKey,
      limitation: link.difference.trim() || '仅表达已引用实践，不扩展责任或资格。' }]
  }).sort((a, b) => priority[b.priority] - priority[a.priority] || a.targetId.localeCompare(b.targetId))
}

/** Historical plans have no focus measurement, rather than an invented 100%. */
export function measureWritingFocusCoverage(plan: Pick<V5ResumePlan, 'writingFocusVersion' | 'writingFocus' | 'primaryFocusIds'>,
  usedEvidenceIds: Iterable<string>): WritingFocusCoverage | null {
  if (!plan.writingFocusVersion || !SUPPORTED_WRITING_FOCUS_VERSIONS.includes(plan.writingFocusVersion)) return null
  const used = new Set(usedEvidenceIds), primary = new Set(plan.primaryFocusIds ?? [])
  const groups = new Map<string, boolean>()
  for (const focus of plan.writingFocus ?? []) {
    if (!primary.has(focus.focusId)) continue
    groups.set(focus.coverageKey, Boolean(groups.get(focus.coverageKey)) || focus.evidenceIds.some(id => used.has(id)))
  }
  return { numerator: [...groups.values()].filter(Boolean).length, denominator: groups.size }
}

export function selectWritingProjectScopes(input: {
  scopes: ReadonlyMap<string, EvidenceAtom[]>
  focus: WritingFocus[]
  retainedWorkEvidenceIds: Iterable<string>
  retainedWorkAtoms?: Iterable<EvidenceAtom>
  limit: number
  softTarget?: number
  compareAtoms: (a: EvidenceAtom, b: EvidenceAtom) => number
}): { scopeIds: Set<string>; decisions: ScopeSelectionDecision[] } {
  const covered = new Set<string>(), selected = new Set<string>()
  const coveredFacets = new Set([...input.retainedWorkAtoms ?? []].flatMap(sourcePracticeFacets))
  const work = new Set(input.retainedWorkEvidenceIds)
  for (const focus of input.focus) if (focus.evidenceIds.some(id => work.has(id))) covered.add(focus.coverageKey)
  const focusFor = (atoms: EvidenceAtom[]) => input.focus.filter(focus => atoms.some(atom => focus.evidenceIds.includes(atom.evidenceId)))
  const remaining = [...input.scopes].map(([scopeId, atoms]) => ({ scopeId, atoms: [...atoms].sort(input.compareAtoms), focuses: focusFor(atoms) }))
  const decisions: ScopeSelectionDecision[] = []
  const practiceGain = (item: typeof remaining[number]) => {
    if (!item.focuses.length) return 0
    const weight = Math.max(...item.focuses.map(focus => focusWeight(focus, item.atoms)))
    return new Set(item.atoms.flatMap(sourcePracticeFacets).filter(facet => !coveredFacets.has(facet))).size * weight
  }
  const gain = (focuses: WritingFocus[], atoms: readonly EvidenceAtom[]) => {
    const scores = new Map<string, number>()
    for (const focus of focuses) if (!covered.has(focus.coverageKey)) scores.set(focus.coverageKey,
      Math.max(scores.get(focus.coverageKey) ?? 0, focusWeight(focus, atoms)))
    return [...scores.values()].reduce((sum, value) => sum + value, 0)
  }
  // Protect a project when it is the only project scope with evidence for an
  // uncovered core JD focus. This keeps a unique role-relevant case from being
  // displaced by several projects that repeat broader practice.
  const criticalScopes = coreFocusProtectedProjectScopes({scopes: new Map(remaining.map(item => [item.scopeId, item.atoms])),
    focus: input.focus, coveredEvidenceIds: work})
  const recordSelected = (item: typeof remaining[number], reason: ScopeSelectionDecision['reason']) => {
    decisions.push({scopeId: item.scopeId, disposition: 'selected', reason,
      focusIds: item.focuses.map(focus => focus.focusId), alternativeScopeIds: []})
    selected.add(item.scopeId)
    for (const focus of item.focuses) covered.add(focus.coverageKey)
    for (const facet of item.atoms.flatMap(sourcePracticeFacets)) coveredFacets.add(facet)
  }
  const protectedScopes = remaining.filter(item => criticalScopes.has(item.scopeId))
    .sort((a, b) => gain(b.focuses, b.atoms) - gain(a.focuses, a.atoms)
      || input.compareAtoms(a.atoms[0], b.atoms[0]) || a.scopeId.localeCompare(b.scopeId))
  for (const item of protectedScopes.slice(0, input.limit)) {
    remaining.splice(remaining.findIndex(candidate => candidate.scopeId === item.scopeId), 1)
    recordSelected(item, 'core_focus_protection')
  }
  while (remaining.length && selected.size < input.limit) {
    if (input.softTarget !== undefined && selected.size >= input.softTarget) {
      // Additional projects must add a source practice facet; another generic
      // label over an already represented action cannot consume more space.
      const distinct = remaining.filter(item => practiceGain(item) > 0)
      if (!distinct.length) break
      remaining.sort((a, b) => Number(distinct.includes(b)) - Number(distinct.includes(a))
        || gain(b.focuses, b.atoms) - gain(a.focuses, a.atoms)
        || practiceGain(b) - practiceGain(a) || input.compareAtoms(a.atoms[0], b.atoms[0]))
    } else {
      remaining.sort((a, b) => gain(b.focuses, b.atoms) + practiceGain(b) - gain(a.focuses, a.atoms) - practiceGain(a)
        || input.compareAtoms(a.atoms[0], b.atoms[0]) || a.scopeId.localeCompare(b.scopeId))
    }
    const next = remaining.shift()!
    recordSelected(next, gain(next.focuses, next.atoms) + practiceGain(next) > 0 ? 'incremental_coverage' : 'concrete_practice')
  }
  for (const item of remaining) decisions.push({ scopeId: item.scopeId, disposition: 'omitted', reason: 'project_budget',
    focusIds: item.focuses.map(focus => focus.focusId), alternativeScopeIds: decisions.filter(decision => decision.disposition === 'selected'
      && decision.focusIds.some(id => input.focus.some(focus => focus.focusId === id && item.focuses.some(other => other.coverageKey === focus.coverageKey))))
      .map(decision => decision.scopeId) })
  return { scopeIds: selected, decisions }
}
