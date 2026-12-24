import type {EvidenceAtom, GeneratedResumeArtifact, ResumeEvidenceBundle} from '@/v5/types'
import {findInterviewResultContinuations} from '@/v5/interview-results'

/** A claim may contain a visible fact followed by an unfinished cloze. */
export function deliveredArtifactClaimText(claim: GeneratedResumeArtifact['claims'][number]) {
  return claim.outputText.replace(/【待完善[^】]*】/gu, '').trim()
}

export function isDeliveredArtifactClaim(claim: GeneratedResumeArtifact['claims'][number]) {
  const visibleText = deliveredArtifactClaimText(claim)
  return !/^identity(?:[.\[]|$)/iu.test(claim.outputPath) && /[\p{L}\p{N}]/u.test(visibleText)
}

/** Evidence the candidate can actually see in the delivered resume body. */
export function deliveredEvidenceIds(artifact: GeneratedResumeArtifact, resume?: Pick<ResumeEvidenceBundle, 'evidenceAtoms'>): Set<string> {
  const delivered = new Set(artifact.claims.filter(isDeliveredArtifactClaim).flatMap(claim => claim.evidenceIds))
  if (!resume) return delivered
  const atoms = new Map(resume.evidenceAtoms.map(atom => [atom.evidenceId, atom]))
  const explicitSuccessor = new Map<string, string>()
  for (const atom of resume.evidenceAtoms) if (atom.sourceContinuation?.previousEvidenceId) {
    explicitSuccessor.set(atom.sourceContinuation.previousEvidenceId, atom.evidenceId)
  }
  const continuations = findInterviewResultContinuations(resume.evidenceAtoms)
  const predecessor = new Map(continuations.map(link => [link.tailEvidenceId, link.previousEvidenceId]))
  const successor = new Map(continuations.map(link => [link.previousEvidenceId, link.tailEvidenceId]))
  let changed = true
  while (changed) {
    changed = false
    for (const id of [...delivered]) {
      const atom: EvidenceAtom | undefined = atoms.get(id)
      const linkedIds = [atom?.sourceContinuation?.previousEvidenceId, explicitSuccessor.get(id), predecessor.get(id), successor.get(id)]
      for (const linkedId of linkedIds) if (linkedId && atoms.has(linkedId) && !delivered.has(linkedId)) {
        delivered.add(linkedId)
        changed = true
      }
    }
  }
  return delivered
}
