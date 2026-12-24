import {isJobRequirementText} from '@/shared/job-analysis'
import {hasExplicitContraryEvidence, type RequirementJudgmentBundle} from './targeting/judgments'
import type {CanonicalSourceDocument, JobRequirementBundle, MatchScoreBreakdown, RequirementAtom, ResumeEvidenceBundle, SourceBlock} from './types'

type Status = RequirementJudgmentBundle['items'][number]['status']
type Item = {status: Status; gate: boolean; summary: boolean}
const preferredHeading = /^(?:加分项|优先项|优先条件|优先资格|preferred qualifications?|nice[- ]to[- ]haves?|bonus(?: points)?)$/iu
const standardHeading = /^(?:(?:岗位|任职|职位|工作|基本|招聘)(?:要求|职责|资格|描述|详情|内容)|必备条件|要求|职责|requirements?|responsibilities|qualifications?|required qualifications?|benefits)$/iu
const preference = /(?:者优先|经验优先|背景优先|资格优先|学历优先|优先(?:考虑|录用)|更佳|为佳|加分项|\bpreferred|\ba plus|\bnice[- ]to[- ]have)[。.!！\s]*$|^(?:优先考虑|加分项[：:]|preferred\s*[:：])/iu

function sourceSections(document: CanonicalSourceDocument) {
  const sections = new Map<string, {block: SourceBlock; optional: boolean}>()
  let optional = false
  for (const block of document.blocks) {
    if (block.inputRiskFlags.length) continue
    const heading = block.text.replace(/^[#*\s]+|[：:*\s]+$/gu, '')
    if (preferredHeading.test(heading)) optional = true
    else if (standardHeading.test(heading) || /^#{1,6}\s/u.test(block.text)) optional = false
    sections.set(block.sourceBlockId, {block, optional})
  }
  return sections
}

// A preference can qualify a whole bullet, or just one clause of a mixed requirement.
function mainClauses(text: string) {
  const line = text.replace(/^\s*(?:[-*•]|\d+[.、)）])\s*/u, '').trim()
  const colon = line.search(/[：:]/u)
  if (colon > 0 && preference.test(line.slice(0, colon))) return []
  const clauses = line.split(/[，,；;。]/u).map(value => value.trim()).filter(Boolean)
  return clauses.filter(value => !preference.test(value) && !/(?:有|具备|熟悉|掌握|持有).+优先[。.!！\s]*$/u.test(value))
}

function isHardQualification(text: string) {
  const qualification = /学历|学位|本科|硕士|专科|博士|执照|资格证|证书|许可证|持证|工作语言|语言资格|英语|法语|\d+\s*年|\b(?:degree|licen[cs]e|certification|years?|fluency)\b/iu
  const binding = /必须|须持|须具备|要求|至少|不少于|及以上|年以上|本科以上|硕士以上|博士以上|作为工作语言|\b(?:mandatory|required|must|minimum|at least)\b/iu
  return qualification.test(text) && binding.test(text) && !/无需|不要求|不必|不限|非必需|not required/iu.test(text)
}

// Require the same named credential and an explicit current expiry in the linked evidence.
function expiredCredential(requirement: string, facts: string[]) {
  const credential = /(?:持有|须持有?|有效)(?:的)?(?:有效的?)?([\p{L}\d]{1,20}?(?:执照|许可证|资格证书|资格证))/u.exec(requirement)?.[1]
  if (!credential) return false
  const name = credential
  const declarations = facts.flatMap(text => text.split(/[，,；;。]/u))
  return declarations.some(text => text.includes(name + '已过期') || text.includes(name + '已失效'))
    && !facts.some(text => /续期|换发|重新取得|重新获得/u.test(text) || text.includes(name + '有效'))
}

function resolveGroup(items: Item[], alternative: boolean): Item {
  const body = items.filter(item => !item.summary)
  const selected = alternative || !body.length ? items : body
  const statuses = new Set(selected.map(item => item.status))
  const priority: Status[] = alternative
    ? ['direct', 'transferable_or_partial', 'unproven', 'not_met']
    : ['unproven', 'not_met', 'transferable_or_partial', 'direct']
  const contradictory = !alternative && statuses.has('direct') && statuses.has('not_met')
  return {
    status: contradictory ? 'unproven' : priority.find(value => statuses.has(value))!,
    gate: alternative ? selected.every(item => item.gate) : selected.some(item => item.gate),
    summary: !body.length,
  }
}

export function calculateMaterialMatchScore(input: {
  document: CanonicalSourceDocument
  resume: ResumeEvidenceBundle
  job: JobRequirementBundle
  judgments: RequirementJudgmentBundle
}): MatchScoreBreakdown {
  const {resume, job} = input
  const sections = sourceSections(input.document)
  const judgments = new Map(input.judgments.items.map(item => [item.requirementId, item]))
  const evidence = new Map(resume.evidenceAtoms.filter(atom => atom.status !== 'excluded' &&
    !atom.riskFlags.some(flag => ['conflicting', 'sensitive_pii', 'future_or_planned', 'prompt_injection_like_text'].includes(flag)))
    .map(atom => [atom.evidenceId, atom]))
  const groups = new Map<string, Item[]>()
  function scoreItem(atom: RequirementAtom): Item | undefined {
    const section = sections.get(atom.sourceBlockId)
    const quote = atom.verbatimText
    if (!isJobRequirementText(quote, job.basicInfo)) return
    const start = section ? atom.sourceSpan.start - section.block.canonicalStart : -1
    const anchored = section && start >= 0 && section.block.text.slice(start, atom.sourceSpan.end - section.block.canonicalStart) === quote
    if (!anchored) return {status: 'unproven', gate: false, summary: false}
    if (section.optional) return
    // A model may quote the experience and omit the adjacent “者优先” from the same source clause.
    const suffix = section.block.text.slice(start + quote.length)
    if (/^\s*(?:者?优先(?:考虑|录用)?|preferred)\s*(?:$|[。，,；;])/iu.test(suffix)) return
    const clauses = mainClauses(quote)
    if (!clauses.length) return
    const judgment = judgments.get(atom.requirementId)
    const atoms = (judgment?.evidenceIds ?? []).flatMap(id => evidence.get(id) ?? [])
    let status = judgment && !judgment.conflict && atoms.length ? judgment.status : 'unproven'
    const mixed = clauses.length < quote.split(/[，,；;。]/u).filter(value => value.trim()).length
    // Direct covers the whole sentence. A partial judgment may support only its optional clause.
    if (mixed && status !== 'direct') status = 'unproven'
    const gate = clauses.some(isHardQualification)
    const expired = !mixed && gate && judgment && !judgment.conflict &&
      expiredCredential(quote, atoms.map(item => item.verbatimText))
    if (expired) status = 'not_met'
    else if (status === 'not_met' && !hasExplicitContraryEvidence(quote, atoms)) status = 'unproven'
    return {status, gate,
      summary: /^(?:\d+\s*[-–—~至到]\s*\d+\s*年|本科|硕士|博士|大专)$/u.test(quote.trim())}
  }
  for (const atom of job.requirementAtoms) {
    const item = scoreItem(atom)
    if (!item) continue
    const key = atom.logicGroupId && (atom.logicOperator === 'or' || atom.logicOperator === 'one_of')
      ? 'or:' + atom.logicGroupId : atom.semantics?.scoringGroupId ?? atom.requirementId
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  const counts = {direct: 0, transferable_or_partial: 0, not_met: 0, unproven: 0}
  let ceiling = 100
  for (const [key, items] of groups) {
    const {status, gate} = resolveGroup(items, key.startsWith('or:'))
    counts[status]++
    if (gate && status !== 'direct') ceiling = Math.min(ceiling, status === 'not_met' ? 59 : 89)
  }
  const known = groups.size - counts.unproven
  const status = !groups.size ? 'insufficient_job' : !evidence.size ? 'insufficient_resume'
    : known < 2 || known * 3 < groups.size ? 'insufficient_evidence' : 'evaluated'
  const rawScore = status === 'evaluated'
    ? Math.round((100 * counts.direct + 75 * counts.transferable_or_partial) / (known + counts.unproven / 4)) : null
  const uncertain = counts.unproven > 0 || job.extractionCoverage.highImportanceUnmappedCount > 0 ||
    resume.extractionCoverage.highImportanceUnmappedCount > 0 || Boolean(resume.sourceStructure?.issues.length)
  return {formulaVersion: 'match-score-v4', label: 'based_on_current_material',
    score: rawScore === null ? null : Math.min(rawScore, ceiling),
    confidence: rawScore === null || uncertain ? 'low' : known < 3 ? 'medium' : 'high', components: [],
    metadata: {status, calibrationStatus: 'rules_based', scoreBasis: 'current_material_requirement_coverage',
      evaluatedGroupCount: known, unprovenGroupCount: counts.unproven, counts, candidateScore: rawScore,
      capReason: ceiling === 59 ? 'unmet_qualification' : ceiling === 89 ? 'unverified_qualification' : null}}
}
