import type { EvidenceAtom, V5WorkflowResult } from '@/v5/types'
import { deriveInterviewCaseGroups } from '@/v5/interview-source-structure'
import {filterInterviewPreparationTopics} from '@/v5/preparation-topics'
import { findInterviewResultContinuations, interviewDeliveredArtifactOptions } from '@/v5/interview-results'
import {deliveredArtifactClaimText, deliveredEvidenceIds, isDeliveredArtifactClaim} from '@/v5/interview-evidence'

const STORY_TYPES = new Set(['responsibility', 'action', 'deliverable', 'result'])

/** Select complete evidence units; never truncate source text to fit a budget. */
export function buildInterviewContext(result: Pick<V5WorkflowResult,
  'artifact' | 'resumeEvidenceBundle' | 'jobRequirementBundle' | 'matchAnalysis' | 'interviewSnapshot' | 'preparationTopics'>) {
  const { artifact, resumeEvidenceBundle: resume, jobRequirementBundle: job, matchAnalysis: match } = result
  const eligible = resume.evidenceAtoms.filter(atom => atom.status !== 'excluded'
    && atom.claimType !== 'identity'
    && !atom.riskFlags.some(flag => ['sensitive_pii', 'prompt_injection_like_text'].includes(flag)))
  const byId = new Map(eligible.map(atom => [atom.evidenceId, atom]))
  const claims = artifact.claims.filter(isDeliveredArtifactClaim).map(claim => ({...claim,
    outputText: deliveredArtifactClaimText(claim)}))
  const deliveredIds = deliveredEvidenceIds(artifact, resume)
  const selected = new Set([...deliveredIds].filter(id => byId.has(id)))
  const caseGroups = deriveInterviewCaseGroups(resume).filter(group => selected.has(group.titleEvidenceId)
    && group.evidenceIds.some(id => selected.has(id)))
  const caseByEvidence = new Map(caseGroups.flatMap(group => group.evidenceIds.map(id => [id, group] as const)))
  const resultContinuations = new Map(findInterviewResultContinuations(resume.evidenceAtoms)
    .filter(link => selected.has(link.previousEvidenceId) && selected.has(link.tailEvidenceId))
    .map(link => [link.previousEvidenceId, link.tailEvidenceId]))
  const resultPredecessors = new Map([...resultContinuations].map(([head, tail]) => [tail, head]))
  const evidenceIds = (ids: string[]) => ids.filter(id => selected.has(id))
  const selectedAtoms = eligible.filter(atom => selected.has(atom.evidenceId))
  const scopeIds = new Set(selectedAtoms.map(atom => atom.sourceScopeId))
  const timelineScopeIds = new Set(resume.timeline.map(item => item.scopeId))
  const compactAtom = (atom: EvidenceAtom) => ({
    evidenceId: atom.evidenceId,
    ...(atom.provenance ? {provenance: atom.provenance} : {}),
    sourceScopeId: atom.sourceScopeId,
    verbatimText: atom.verbatimText,
    claimType: atom.claimType,
    status: atom.status,
    attributionLevel: atom.attributionLevel,
    sourceActionVerb: atom.sourceActionVerb,
    qualifiers: atom.qualifiers,
    numericAtoms: atom.numericAtoms,
    riskFlags: atom.riskFlags,
    ...(caseByEvidence.has(atom.evidenceId) ? { caseGroupId: caseByEvidence.get(atom.evidenceId)!.caseGroupId,
      caseTitle: caseByEvidence.get(atom.evidenceId)!.title } : {}),
    ...(resultPredecessors.has(atom.evidenceId) ? { resultContinuationOf: resultPredecessors.get(atom.evidenceId) } : {}),
    ...(atom.sourceContinuation && selected.has(atom.sourceContinuation.previousEvidenceId)
      ? { previousEvidenceId: atom.sourceContinuation.previousEvidenceId } : {}),
  })
  return {
    contextVersion: 'interview-evidence-v3' as const,
    hasStoryEvidence: selectedAtoms.some(atom => timelineScopeIds.has(atom.sourceScopeId)
      && STORY_TYPES.has(atom.claimType) && !atom.riskFlags.some(flag => flag === 'future_or_planned' || flag === 'conflicting')),
    // Topics authorize preparation only; their source statements never enter the fact pool.
    preparationTopics: filterInterviewPreparationTopics(result.preparationTopics ?? [], resume)
      .filter(topic => topic.sourceEvidenceIds.length > 0 && topic.sourceEvidenceIds.every(id => selected.has(id))),
    ...(result.interviewSnapshot ? {currentDocument: result.interviewSnapshot} : {}),
    artifact: {
      schemaVersion: artifact.schemaVersion,
      // claims contain the delivered text and evidence links. Sending Markdown
      // too would repeat the same body and reintroduce contact details.
      claims: claims.map(claim => ({ ...claim, evidenceIds: evidenceIds(claim.evidenceIds) }))
        .filter(claim => claim.evidenceIds.length > 0),
    },
    resumeEvidenceBundle: {
      sourceDocument: { primaryLanguage: resume.sourceDocument.primaryLanguage },
      timeline: resume.timeline.filter(item => scopeIds.has(item.scopeId))
        .map(item => ({ ...item, evidenceIds: evidenceIds(item.evidenceIds) })),
      evidenceAtoms: selectedAtoms.map(compactAtom),
      deliveredArtifactOptions: interviewDeliveredArtifactOptions(selectedAtoms),
      caseGroups: caseGroups.filter(group => group.evidenceIds.some(id => selected.has(id)))
        .map(group => ({ ...group, evidenceIds: evidenceIds(group.evidenceIds) })),
      storyScopeOptions: [...scopeIds].map(scopeId => ({scopeId,
        evidenceIds: selectedAtoms.filter(atom => atom.sourceScopeId === scopeId).map(atom => atom.evidenceId),
        citationRule: '单个故事只能选择本组证据；同公司任职或内部阶段的证据不属于本项目，不能借用责任、动作或结果。'})),
      conflicts: resume.conflicts.filter(item => item.evidenceIds.length > 0 && item.evidenceIds.every(id => selected.has(id)))
        .map(item => ({ ...item, evidenceIds: evidenceIds(item.evidenceIds) })),
    },
    jobRequirementBundle: {
      basicInfo: job.basicInfo,
      requirementAtoms: job.requirementAtoms.map(atom => ({
        requirementId: atom.requirementId,
        verbatimText: atom.verbatimText,
        ...(atom.normalizedRequirement !== atom.verbatimText ? { normalizedRequirement: atom.normalizedRequirement } : {}),
        category: atom.category,
        importance: atom.importance,
        logicGroupId: atom.logicGroupId,
        logicOperator: atom.logicOperator,
        explicitness: atom.explicitness,
      })),
      explicitCompanySignals: job.explicitCompanySignals,
      explicitLocationSignals: job.explicitLocationSignals,
      uncertainties: job.uncertainties,
      sourcedContext: job.sourcedContext,
    },
    matchAnalysis: {
      requirementMatches: match.requirementMatches.map(item => ({ ...item, evidenceIds: evidenceIds(item.evidenceIds),
        rationale: item.evidenceIds.some(id => selected.has(id))
          ? '匹配状态仅基于最终简历正文中已交付的事实。'
          : '最终简历正文没有为此要求提供可引用事实。'})),
      strengths: match.strengths.map(item => ({ ...item, evidenceIds: evidenceIds(item.evidenceIds),
        statement: '最终简历正文中可见的岗位相关事实。' }))
        .filter(item => item.evidenceIds.length > 0),
      gaps: match.gaps.map(item => ({ ...item, evidenceIds: evidenceIds(item.evidenceIds),
        impact: '当前正文对该岗位要求的呈现有限。',
        safeHandling: '只依据最终简历正文已交付事实作答，不补写其他源材料中的经历。'})),
      positioning: { ...match.positioning, statement: '仅围绕最终简历正文中可见的经历和事实作答。',
        primaryEvidenceIds: evidenceIds(match.positioning.primaryEvidenceIds), forbiddenIdentityClaims: [] },
      contextUsed: match.contextUsed.map(item => ({...item, effect: '仅用于理解目标岗位背景，不代表候选人经历。'})),
    },
  }
}

/** Read the server-built context, including on repair, without inspecting the rejected draft. */
export function hasNoInterviewStoryEvidence(value: unknown, depth = 0): boolean {
  if (depth > 6 || !value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (record.contextVersion === 'interview-evidence-v3') return record.hasStoryEvidence === false
  return hasNoInterviewStoryEvidence(record.payload, depth + 1)
    || hasNoInterviewStoryEvidence(record.originalEnvelope, depth + 1)
}
