import {admittedJobRequirementSpans, isJobRequirementText} from '@/shared/job-analysis'
import {jobExtractionCandidateSchema} from '@/v5/schemas'
import {deriveRequirementSemantics} from '@/v5/targeting/requirement-semantics'
import type {TargetedJobExtraction} from '@/v5/targeting/contracts'
import {V5_SCHEMA_VERSION, type CanonicalSourceDocument, type SourceBlock} from '@/v5/types'

type Candidate = TargetedJobExtraction['requirementCandidates'][number]
type Condition = TargetedJobExtraction['jobSuccessProfile']['requirements'][number]['condition']

export const ADVISORY_JOB_SOURCE_ID_PREFIX = 'source-'

const candidateSchema = jobExtractionCandidateSchema.shape.requirementCandidates.element
const heading = /^(?:(?:职位|岗位|工作|招聘|任职|基本|优先)(?:描述|详情|职责|要求|资格|条件|介绍|信息|内容|待遇|福利)|加分项|优先项)/u
const section = /^(?:(?:职位|岗位|工作|招聘|任职|基本|优先)(?:描述|详情|职责|要求|资格|条件|介绍|信息|内容|待遇|福利)|加分项|优先项|职责|要求|Responsibilities|Requirements|Qualifications|Preferred qualifications|Nice.to.haves?|About (?:the role|us)|Benefits)\s*[:：]?$/iu
const metadata = /^(?:职位\s*(?:ID|编号)|发布日期|发布时间|工作地点|所在城市|薪资|薪酬|工资|职位类型|岗位类别|Location|Job\s*ID|Salary)\s*[:：]|^(?:面议|薪资面议|投递|立即投递|申请职位|Apply(?: now)?)$/iu
const preference = /优先(?!级)|最好|加分|最佳|更佳|\b(?:preferred|nice.to.have|a plus|ideally)\b/iu
const listPrefix = /^(?:[-*•]\s+|\d{1,3}[.．、)）]\s*)/u
const credibleTitle = /(?:实习生|工程师|分析师|设计师|经理|专员|顾问|研究员|开发|运营|助理|负责人|主管|总监|engineer|designer|analyst|manager|developer|intern|specialist|assistant)(?:\b|(?=[\s（(\-–—]|$))/iu

function sourceText(block: SourceBlock) {
  return block.text.replace(/^(?:#{1,6}\s+|[|｜│]\s*)/u, '').replace(listPrefix, '').replace(/^\*\*(.+)\*\*$/u, '$1').trim()
}

function isReadableBlock(block: SourceBlock) {
  const value = sourceText(block)
  return !block.inputRiskFlags.length && /\p{L}/u.test(value)
    && !section.test(value) && !metadata.test(value) && !/^https?:\/\/\S+$/iu.test(value)
    && !/^!\[[^\]]*\]\([^)]*\)$/u.test(value)
    && !(/[|｜]/u.test(value) && /职位\s*(?:ID|编号)\s*[:：]/iu.test(value))
}

export function hasReadableJobSource(document: CanonicalSourceDocument) {
  return document.blocks.some(isReadableBlock)
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function exactSpan(source: string, quote: string, raw: unknown) {
  const {start, end} = record(raw)
  if (typeof start === 'number' && Number.isInteger(start) && start >= 0
    && typeof end === 'number' && end === start + quote.length && source.slice(start, end) === quote) return {start, end}
  const first = source.indexOf(quote)
  return first >= 0 && first === source.lastIndexOf(quote) ? {start: first, end: first + quote.length} : null
}

function sourceClauses(block: SourceBlock) {
  // Keep commas and conjunctions with their clauses. A preference or alternative can qualify either side.
  const boundary = /[。；;！？!?]+|\s+(?=\d{1,3}[、．)）]|\d{1,3}\.\s)/gu
  const ranges: Array<{start: number; end: number}> = []
  let cursor = 0
  for (const separator of block.text.matchAll(boundary)) {
    const end = separator[0].trim() ? separator.index + separator[0].length : separator.index
    ranges.push({start: cursor, end})
    cursor = separator.index + separator[0].length
  }
  ranges.push({start: cursor, end: block.text.length})
  return ranges.flatMap(({start, end}) => {
    const text = block.text.slice(start, end).trim().replace(/^#{1,6}\s+/u, '').replace(listPrefix, '').trim()
    if (!/\p{L}/u.test(text)) return []
    const offset = block.text.indexOf(text, start)
    return [{text, start: offset, end: offset + text.length}]
  })
}

function coversSourceClause(source: string, clause: {start: number; end: number}, spans: Array<{start: number; end: number}>) {
  let cursor = clause.start
  for (const span of spans.sort((left, right) => left.start - right.start)) {
    if (/[\p{L}\p{N}]/u.test(source.slice(cursor, span.start))) return false
    cursor = Math.max(cursor, span.end)
  }
  return !/[\p{L}\p{N}]/u.test(source.slice(cursor, clause.end))
}

export function recoverJobExtractionFromSource(document: CanonicalSourceDocument, parsed?: unknown): TargetedJobExtraction {
  const input = record(parsed)
  const originalBasicInfo = record(input.basicInfo)
  const basicSourceIds = new Set(Array.isArray(input.basicInfoSourceBlockIds) ? input.basicInfoSourceBlockIds : [])
  const readable = document.blocks.filter(isReadableBlock)
  const titleBlock = readable[0]
  const firstLine = titleBlock ? sourceText(titleBlock) : ''
  const inferredTitle = firstLine.length <= 90 && !heading.test(firstLine) && !/[。；;，,！？!?|｜]/u.test(firstLine)
    && !/^(?:负责|参与|协助|开展|完成|具备|熟悉|掌握|精通|至少|required|must|experience in)/iu.test(firstLine)
    && credibleTitle.test(firstLine) ? firstLine : null
  const basicInfo = {title: inferredTitle, company: null, location: null} as TargetedJobExtraction['basicInfo']
  const mappedBasicInfo = new Set<string>(inferredTitle && titleBlock ? [titleBlock.sourceBlockId] : [])
  for (const key of ['title', 'company', 'location'] as const) {
    const value = originalBasicInfo[key]
    if (typeof value !== 'string' || !value.trim()) continue
    const source = document.blocks.find(block => !block.inputRiskFlags.length && block.text.includes(value) && basicSourceIds.has(block.sourceBlockId))
    if (!source) continue
    basicInfo[key] = value
    mappedBasicInfo.add(source.sourceBlockId)
  }

  const requirementCandidates: Candidate[] = []
  const conditions: TargetedJobExtraction['jobSuccessProfile']['requirements'] = []
  const seenQuotes = new Set<string>()
  let preferredSection = false
  const candidatesByBlock = new Map<string, Array<Record<string, unknown>>>()
  for (const value of Array.isArray(input.requirementCandidates) ? input.requirementCandidates : []) {
    const candidate = record(value)
    if (typeof candidate.sourceBlockId !== 'string') continue
    const sameBlock = candidatesByBlock.get(candidate.sourceBlockId) ?? []
    sameBlock.push(candidate)
    candidatesByBlock.set(candidate.sourceBlockId, sameBlock)
  }
  for (const block of document.blocks) {
    const text = sourceText(block)
    if (section.test(text)) {
      if (!block.inputRiskFlags.length) preferredSection = preference.test(text)
      continue
    }
    if (!isReadableBlock(block) || text === basicInfo.title || text === basicInfo.company || text === basicInfo.location) continue
    const clauses = sourceClauses(block).flatMap(clause => admittedJobRequirementSpans(clause.text, basicInfo).map(part => ({
      text: part.text, start: clause.start + part.start, end: clause.start + part.end, category: part.category})))
    for (const clause of clauses) {
      const grounded = (candidatesByBlock.get(block.sourceBlockId) ?? []).flatMap(raw => {
        const quote = raw.verbatimText
        if (typeof quote !== 'string' || !quote.trim() || !isJobRequirementText(quote, basicInfo)) return []
        const span = exactSpan(block.text, quote, raw.blockRelativeSpan)
        if (!span || span.start < clause.start || span.end > clause.end) return []
        const category = candidateSchema.shape.category.safeParse(raw.category)
        const importance = candidateSchema.shape.importance.safeParse(raw.importance)
        const explicitness = candidateSchema.shape.explicitness.safeParse(raw.explicitness)
        const completeClause = coversSourceClause(block.text, clause, [span])
        const advisory = !category.success || !importance.success || explicitness.data !== 'explicit'
          || !completeClause || preference.test(clause.text) || preferredSection
        return [{quote, span, category: clause.category ?? category.data ?? 'other', importance: importance.data ?? 'nice_to_have', advisory}]
      })
      if (!coversSourceClause(block.text, clause, grounded.map(item => item.span))) {
        grounded.push({quote: clause.text, span: {start: clause.start, end: clause.end},
          category: clause.category ?? 'other', importance: 'nice_to_have', advisory: true})
      }
      for (const item of grounded) {
        const identity = item.quote.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
        if (seenQuotes.has(identity)) continue
        seenQuotes.add(identity)
        const candidate: Candidate = {
          requirementLocalId: `${item.advisory ? ADVISORY_JOB_SOURCE_ID_PREFIX : 'verified-'}${block.sourceBlockId}-${item.span.start}-${item.span.end}`,
          sourceBlockId: block.sourceBlockId, blockRelativeSpan: item.span, verbatimText: item.quote,
          normalizedRequirement: item.quote, category: item.category,
          importance: item.advisory ? 'nice_to_have' : item.importance,
          logicGroupLocalId: null, logicOperator: null, explicitness: 'explicit',
        }
        requirementCandidates.push(candidate)
        if (item.quote.length > 240) continue
        const semantics = deriveRequirementSemantics(document, candidate)
        const condition: Condition = preference.test(item.quote) || preferredSection || semantics.condition === 'preferred' ? 'preferred'
          : !item.advisory && semantics.condition === 'required' ? 'necessary' : 'unclear'
        conditions.push({requirementLocalId: candidate.requirementLocalId, condition, sourceQuote: item.quote})
      }
    }
  }

  const mapped = new Set([...mappedBasicInfo, ...requirementCandidates.map(item => item.sourceBlockId)])
  const unmappedFragments = document.blocks.filter(block => !mapped.has(block.sourceBlockId)).map(block => ({
    sourceBlockId: block.sourceBlockId, text: block.text, reason: '未采用为岗位匹配线索', importance: 'low' as const,
  }))
  return {
    schemaVersion: V5_SCHEMA_VERSION, basicInfo, basicInfoSourceBlockIds: [...mappedBasicInfo],
    requirementCandidates, explicitCompanySignals: [], explicitLocationSignals: [], sourcedContextCandidates: [],
    uncertainties: [{statement: '岗位分析使用原文进行匹配，未确认的岗位条件待判断。', sourceBlockIds: []}],
    unmappedFragments, coverageClaim: {mappedSourceBlockIds: [...mapped], unmappedSourceBlockIds: unmappedFragments.map(item => item.sourceBlockId)},
    jobSuccessProfile: {contractVersion: 'job-success-profile-v1', context: [], tasks: [], outcomes: [],
      successConditions: [], attributes: [], requirements: conditions, conflicts: [], unknowns: ['部分岗位条件待根据原文判断。']},
  }
}
