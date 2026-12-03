import {canonicalizeSourceDocument} from '@/v5/canonical-source'
import {admittedJobRequirementSpans} from '@/shared/job-analysis'
import {normalizeRequirementAnalysis, type RequirementAnalysis} from './requirements'

const explicitDuty = /(?:负责|参与|协助|配合|推进|推动|开展|执行|完成|协调|对接|主导|制定|搭建|建立|跟进)\s*\S{2}/u
const duty = /(?:负责|参与|协助|配合|推进|推动|开展|执行|完成|协调|对接|主导|制定|搭建|建立|跟进)\s*\S{2}|(?:^|[，,：:\s])(?:设计|开发|维护|分析|研究|交付|优化|管理)\s*\S{2}|\b(?:responsible for|work with|collaborate|develop|design|deliver|manage|coordinate)\s+\S{2}/iu
const qualification = /^(?:具备|具有|拥有|熟悉|掌握|精通|了解|要求|有\d|至少|本科|硕士|博士|大专)/u
const qualificationContext = /(?:经验|经历|能力|学历|学位).{0,8}(?:优先|加分|最佳)|(?:years? of experience|preferred|proficiency)/iu
const unsupportedScope = [/必须|must|required/iu, /独立|independent/iu, /主导|lead/iu, /精通|expert/iu,
  /英语|英文|english/iu, /海外|离岸|美国|overseas|offshore/iu, /金融|financial/iu]
const preference = /优先(?!级)|加分|更佳|最好|\b(?:preferred|a plus|nice.to.have)\b/iu
const alternative = /或|任一|其中之一|任选|\b(?:or|either)\b/iu
const title = /^[^，,。；;：:\n]{0,40}(?:工程师|分析师|设计师|研究员|经理|专员|顾问|助理|主管|总监|负责人|培训生|实习生)(?:[（(][^）)]{0,20}[）)])?$/u

function isDuty(text: string) {
  return duty.test(text) && !(title.test(text) && !explicitDuty.test(text))
    && !qualification.test(text) && !(qualificationContext.test(text) && !explicitDuty.test(text))
    && !/^(?:不负责|不参与|不涉及|不承担|无需)/u.test(text)
}

function combinesAlternatives(text: string, source: string) {
  if (!alternative.test(source) || alternative.test(text)) return false
  if (/同时|两者|二者|全部|都(?:能|要|需|须|具备)|\b(?:both|all)\b/iu.test(text)) return true
  const choices = [...source.matchAll(/([\p{L}\p{N}]{2,})或(?:者)?([\p{L}\p{N}]{2,})/gu)]
    .map(match => [match[1]!.slice(-2), match[2]!.slice(0, 2)])
  choices.push(...[...source.matchAll(/\b([\w-]+)\s+or\s+([\w-]+)\b/giu)].map(match => [match[1]!, match[2]!]))
  const lower = text.toLowerCase()
  return choices.some(parts => parts.every(part => lower.includes(part.toLowerCase())))
}

/** One JD-only projection for fresh results, cached artifacts and history reads. */
export function resolveRequirementAnalysis(value: unknown, sourceText: string | null | undefined): RequirementAnalysis {
  const jdText = typeof sourceText === 'string' ? sourceText : ''
  const analysis = normalizeRequirementAnalysis(value, jdText) ?? {
    version: 'job-requirement-analysis-v1', portrait: null, tasks: [], outcomes: [],
    successConditions: [], attributes: [], externalRequirements: [], unknowns: [], conflicts: [],
  }
  const portrait = analysis.portrait
  const source = portrait?.sourceQuotes.join('\n') ?? ''
  if (portrait && portrait.sourceQuotes.some(isDuty)
    && !unsupportedScope.some(pattern => pattern.test(portrait.text) && !pattern.test(source))
    && !(preference.test(source) && !preference.test(portrait.text))
    && !combinesAlternatives(portrait.text, source)) {
    return {...analysis, portraitStatus: analysis.portraitStatus === 'recovered' ? 'recovered' : 'provided'}
  }

  const selected: string[] = []
  const seen = new Set<string>()
  const document = canonicalizeSourceDocument(jdText, 'jd:portrait').canonicalDocument
  for (const block of document.blocks) {
    if (block.inputRiskFlags.length) continue
    for (const part of admittedJobRequirementSpans(block.text)) {
      // A complete clause keeps its alternatives, preferences and responsibility boundaries.
      for (const match of part.text.matchAll(/[^。；;！？!?]+[。；;！？!?]*/gu)) {
        const quote = match[0].trim().replace(/^(?:#{1,6}\s+|[-*•]\s+|\d{1,3}[.．、)）]\s*)/u, '').trim()
        const text = quote.replace(/[。；;！？!?]+$/u, '').trim()
        const key = text.normalize('NFKC').replace(/[\s\p{P}]/gu, '').toLowerCase()
        if (!isDuty(text)
          || text.length > 180 || seen.has(key)
          || selected.some(item => item.includes(text) || text.includes(item))
          || selected.join('').length + quote.length > 240) continue
        seen.add(key)
        selected.push(quote)
        if (selected.length === 2) break
      }
      if (selected.length === 2) break
    }
    if (selected.length === 2) break
  }
  if (!selected.length) return {...analysis, portrait: null,
    portraitStatus: jdText.trim() ? 'insufficient_job' : 'legacy_basis_missing'}
  const text = selected.map(quote => quote.replace(/[。；;！？!?]+$/u, '')).join('”、“')
  return {...analysis, portraitStatus: 'recovered', portrait: {
    id: 'job:portrait:source', text: `适合能够承担“${text}”等岗位工作的人。`,
    basis: 'inferred', strength: 'unspecified', sourceQuotes: selected,
    rationale: '根据岗位原文中的主要工作任务概括。',
  }}
}
