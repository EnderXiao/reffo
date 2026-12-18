import {inspectEditorialText} from '@/v5/composition/source-display'
import type {ValidationIssue, WritingIssueOrigin} from '@/v5/types'
import type {WrittenEntry} from './entries'

export function resolveIssueOrigin(issue: ValidationIssue, origins: ReadonlyMap<string, WritingIssueOrigin>): WritingIssueOrigin {
  if (issue.writingOrigin) return issue.writingOrigin
  const origin = (issue.claimId ? origins.get(issue.claimId) : undefined)
    ?? origins.get(issue.outputPath ?? '') ?? {kind: 'document' as const}
  return origin.kind === 'model' && issue.paragraphIndex !== undefined
    ? {...origin, paragraphIndices: [issue.paragraphIndex]} : origin
}

/** Rendered paragraphs can cover several draft units. A matching fact is a tighter correction address. */
export function locateWritingIssue(issue: ValidationIssue, stage: NonNullable<ValidationIssue['writingValidationStage']>,
  origins: ReadonlyMap<string, WritingIssueOrigin>, entries: ReadonlyMap<string, WrittenEntry>,
  evidenceTexts: ReadonlyMap<string, string>): ValidationIssue {
  const origin = resolveIssueOrigin(issue, origins)
  const located = {...issue, writingOrigin: origin, writingValidationStage: issue.writingValidationStage ?? stage}
  if (origin.kind !== 'model' || issue.code !== 'WRITER_EDITORIAL_LEAK' || !issue.subcode) return located
  const paragraphs = entries.get(origin.entryId)?.paragraphs
  if (!paragraphs) return located
  const hits = (text: string, ids: string[]) => inspectEditorialText(text, ids.flatMap(id =>
    evidenceTexts.has(id) ? [evidenceTexts.get(id)!] : [])).some(match => match.ruleId === issue.subcode)
  const matches = origin.paragraphIndices.flatMap(index => {
    const paragraph = paragraphs[index]
    if (!paragraph || !hits(paragraph.text, paragraph.evidenceIds)) return []
    const segments = (paragraph.segments ?? []).flatMap((segment, i) =>
      segment.kind === 'fact' && hits(segment.text, segment.evidenceIds) ? [i] : [])
    return [{index, segments}]
  })
  if (!matches.length) return origin.paragraphIndices.length > 1
    ? {...located, writingOrigin: {kind: 'ambiguous'}} : located
  const precise = matches.length === 1 ? matches[0] : undefined
  return {...located, writingOrigin: {...origin, paragraphIndices: matches.map(match => match.index)},
    paragraphIndex: precise?.index, segmentIndex: precise?.segments.length === 1 ? precise.segments[0] : undefined}
}
