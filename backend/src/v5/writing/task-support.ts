import type { ResumeEvidenceBundle } from '@/v5/types'
import type { JobFitMap } from '@/v5/targeting/contracts'
import type { JobTarget } from '@/v5/targeting/profile'
import { targetingSelectionBasis } from '@/v5/targeting/fit'

export const TASK_SUPPORT_POLICY = 'independent-task-evidence-v1' as const

export type TaskEvidenceRelation = 'direct' | 'transferable' | 'partial'
const taskEvidenceRelationRank: Record<TaskEvidenceRelation, number> = {direct: 0, transferable: 1, partial: 2}

/** Evidence links used only to focus follow-up questions, never to claim task support. */
export function buildTaskFocusEvidenceLinks(input: { fit: JobFitMap; targets: JobTarget[]; resume: ResumeEvidenceBundle }) {
  const targets = new Map(input.targets.map(target => [target.id, target]))
  const atoms = new Map(input.resume.evidenceAtoms.map(atom => [atom.evidenceId, atom]))
  const links = new Map<string, Map<string, TaskEvidenceRelation>>()
  for (const link of input.fit.links) {
    const target = targets.get(link.targetId)
    if (!target || target.kind !== 'task' || target.basis === 'unknown') continue
    const relation: TaskEvidenceRelation | null = link.status === 'direct' ? 'direct'
      : link.status === 'transferable' ? 'transferable'
        : link.status === 'weak_signal' ? 'partial' : null
    if (!relation) continue
    for (const evidenceId of link.evidenceIds) {
      const atom = atoms.get(evidenceId)
      if (!atom || !targetingSelectionBasis(link, atom)) continue
      const byTarget = links.get(evidenceId) ?? new Map<string, TaskEvidenceRelation>()
      const previous = byTarget.get(target.id)
      if (!previous || taskEvidenceRelationRank[relation] < taskEvidenceRelationRank[previous]) byTarget.set(target.id, relation)
      links.set(evidenceId, byTarget)
    }
  }
  return links
}

/** Job targets connected to evidence inside one experience, for scoped follow-up only. */
export function buildEntryInquiryFocus(input: {fit: JobFitMap; targets: JobTarget[]; resume: ResumeEvidenceBundle;
  scopeId: string | null; allowedEvidenceIds: readonly string[]}) {
  if (!input.scopeId) return []
  const targets = new Map(input.targets.map(target => [target.id, target]))
  const atoms = new Map(input.resume.evidenceAtoms.map(atom => [atom.evidenceId, atom]))
  const allowed = new Set(input.allowedEvidenceIds)
  const relation: Record<string, TaskEvidenceRelation> = {direct: 'direct', transferable: 'transferable', weak_signal: 'partial'}
  const focus = new Map<string, {id: string; kind: JobTarget['kind']; text: string; priority: JobTarget['priority'];
    relation: TaskEvidenceRelation; evidenceIds: Set<string>; unprovenAspect?: string}>()
  for (const link of input.fit.links) {
    const target = targets.get(link.targetId)
    const linkedRelation = relation[link.status]
    if (!target || !['task', 'condition', 'requirement'].includes(target.kind)
      || target.basis === 'unknown' || !['core', 'supporting'].includes(target.priority) || !linkedRelation) continue
    for (const evidenceId of link.evidenceIds) {
      const atom = atoms.get(evidenceId)
      if (!atom || atom.sourceScopeId !== input.scopeId || !allowed.has(evidenceId)
        || !targetingSelectionBasis(link, atom)) continue
      const item = focus.get(target.id) ?? {id: target.id, kind: target.kind, text: target.text, priority: target.priority,
        relation: linkedRelation, evidenceIds: new Set<string>()}
      if (taskEvidenceRelationRank[linkedRelation] < taskEvidenceRelationRank[item.relation]) item.relation = linkedRelation
      const unprovenAspect = link.unprovenAspects?.[0]?.text.trim().slice(0, 120)
      if (!item.unprovenAspect && unprovenAspect) item.unprovenAspect = unprovenAspect
      item.evidenceIds.add(evidenceId)
      focus.set(target.id, item)
    }
  }
  const priority = {core: 0, supporting: 1, optional: 2, unclear: 3}
  return [...focus.values()].sort((a, b) => priority[a.priority] - priority[b.priority]
    || a.id.localeCompare(b.id)).map(item => ({...item, relation: item.relation as TaskEvidenceRelation,
      evidenceIds: [...item.evidenceIds]}))
}

/** Ranking/grouping context only. Never serialize these sets as supported task IDs. */
export function buildTaskRelevanceLinks(input: { fit: JobFitMap; targets: JobTarget[]; resume: ResumeEvidenceBundle }) {
  const targets = new Map(input.targets.map(target => [target.id, target]))
  const atoms = new Map(input.resume.evidenceAtoms.map(atom => [atom.evidenceId, atom]))
  const links = new Map<string, Set<string>>()
  for (const link of input.fit.links) {
    const target = targets.get(link.targetId)
    if (!target || target.basis === 'unknown') continue
    for (const id of link.evidenceIds) {
      const atom = atoms.get(id)
      if (!atom || !targetingSelectionBasis(link, atom)) continue
      links.set(id, new Set([...(links.get(id) ?? []), ...target.taskIds]))
    }
  }
  return links
}

/** An association helps selection; it does not inherit proof of every related task. */
export function writingLinkRelation(link: JobFitMap['links'][number], target?: JobTarget) {
  if (!target || target.basis === 'unknown' || !['direct', 'transferable', 'weak_signal'].includes(link.status)) return 'unproven'
  if (target.kind !== 'task') return 'related_context'
  if (link.status === 'weak_signal') return 'partial_task_evidence'
  return link.status === 'direct' ? 'direct_task_evidence' : 'transferable_task_evidence'
}

/** Only independent direct/transferable task links populate unqualified task IDs.
 * Partial and related practice retain their selection scores and scoped Writer intents.
 */
export function buildTaskEvidenceLinks(input: { fit: JobFitMap; targets: JobTarget[]; resume: ResumeEvidenceBundle }) {
  const targets = new Map(input.targets.map(target => [target.id, target]))
  const atoms = new Map(input.resume.evidenceAtoms.map(atom => [atom.evidenceId, atom]))
  const links = new Map<string, Set<string>>()
  for (const link of input.fit.links) {
    const target = targets.get(link.targetId)
    const relation = writingLinkRelation(link, target)
    if (relation !== 'direct_task_evidence' && relation !== 'transferable_task_evidence') continue
    for (const id of link.evidenceIds) {
      const atom = atoms.get(id)
      if (!atom || targetingSelectionBasis(link, atom) !== 'supported') continue
      const tasks = links.get(id) ?? new Set<string>()
      tasks.add(target!.id)
      links.set(id, tasks)
    }
  }
  return links
}
