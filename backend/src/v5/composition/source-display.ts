import type { EvidenceAtom, ResumeEvidenceBundle } from '@/v5/types'

/** A dangling numeric comparison is not a complete result, even with valid quotes. */
export function hasIncompleteMetricValue(value: string) {
  const text = value.trim().replace(/[。.!！?？]+$/u, '').trimEnd()
  return /\d/u.test(text) && /(?:提升至|提高至|增长至|降低至|减少至|下降至|增至|降至|达到|\b(?:to|from))$/iu.test(text)
}

/** Presentation-only edits. Never drop attribution, uncertainty, numbers or negation. */
export function sourceBusinessDisplayText(value: string) {
  return value.trim()
    .replace(/^(?:#{1,6}|[-*+•])\s+/, '')
    .replace(/^(?:关键动作|主要工作|工作内容|主要职责|结果\s*\/\s*边界|项目成果|工作成果)\s*[:：]?\s*/u, '')
    // This is an editing instruction, not a claim about the candidate. The
    // preceding "未真实开发上线" (when present) remains verbatim.
    .replace(/[，,；;]\s*不写商业收益或规模化结果[。.]?$/u, '。')
    // Source page navigation has no candidate fact; keep every preceding result.
    .replace(/(?:^|(?<=[。.!！]))\s*(?:[\p{Script=Han}、\s]{0,40}(?:成果|详情|内容|资料))?(?:详见|见)(?:第[一二三四五六七八九十0-9]+页|下页|附页)[。.]?/gu, '')
    .trim()
}

const EDITORIAL_RULES = [
  ['EDITORIAL_INSTRUCTION', /投递(?:版|前)|(?:不可|不得|不要)写成|不写商业收益|根据JD|适合用于|适合强调|(?:^|(?<=[。.!！?？；;（(【]))[ \t]*编辑(?:提示|备注)[：:]/giu],
  ['EDITORIAL_QUALIFICATION', /需(?:本人)?确认|待(?:本人)?确认/gu],
  ['EDITORIAL_VERIFICATION', /^\s*(?:PRD|材料|原文|研究事实).{0,8}(?:已交叉验证|已确认|已核验)|经本人确认|已交叉验证/giu],
  ['EDITORIAL_RATING', /证据等级|材料自述等级|^\s*CASE BANK\b|(?:^|(?<=[。！？!?；;\n]))[ \t]*(?:(?:#{1,6}|[-*+•])[ \t]+)?(?<bareGrade>[ABC])[ \t]*[|｜丨]/giu],
  ['EDITORIAL_INTERNAL_FIELD', /source_supported|source_qualified/gu],
] as const

export type EditorialRuleId = typeof EDITORIAL_RULES[number][0]
export interface EditorialTextMatch { ruleId: EditorialRuleId; start: number; end: number }

// A bare C at the start of a technical list is the language when the next
// pipe-delimited item is also a recognizable technology.
const LANGUAGE_LIST_ITEM = /^[ \t]*(?:C\+\+|C#|Objective-C|Python|Java(?:Script)?|TypeScript|JS|TS|SQL|Golang|Go|Rust|Ruby|PHP|Swift|Kotlin|Scala|Perl|Lua|Dart|MATLAB|Fortran|COBOL|R|Assembly|Bash|Shell|HTML|CSS)[ \t]*(?=[|｜丨，,。.!！?？；;\r\n]|$)/iu

function normalizedClause(text: string) {
  return text.trim().replace(/^工作范围[：:]\s*/u, '').replace(/[\s“”‘’「」『』"']/gu, '')
}

function isOperationalStatus(clause: string, offset: number, token: string) {
  if (token !== '待确认' && token !== '需确认') return false
  const before = normalizedClause(clause.slice(0, offset))
  const after = normalizedClause(clause.slice(offset + token.length))
  // Require an action on a named business object and an explicit status name.
  // A qualified metric or a project waiting for approval is a different claim.
  if (!/^状态/u.test(after) || !/(?:设计|梳理|定义|配置|开发|实现|搭建|维护|优化|新增)[\p{Script=Han}A-Za-z0-9]{2,28}$/u.test(before)) return false
  if (/(?:收益|成果|实际效果|数值|数据|口径|阶段|上线情况)(?:的)?$/u.test(before)) return false
  const quotedLabel = /[“‘「『"']\s*$/u.test(clause.slice(0, offset))
    && /^\s*[”’」』"']/u.test(clause.slice(offset + token.length))
  return quotedLabel || /(?:订单|工单|交易|审批|退款|申请|预约|任务|支付|配送|合同|账单|表单)(?:的)?$/u.test(before)
}

const clauseBoundary = /[，,；;。！？!?\n]/u
function surroundingClause(text: string, start: number) {
  const before = text.slice(0, start).split(clauseBoundary).at(-1) ?? ''
  const after = text.slice(start).split(clauseBoundary, 1)[0]
  return {text: before + after, offset: before.length}
}

/** Only for classifiers operating on the original source; never render this view. */
export function sourceUncertaintyView(text: string) {
  return text.replace(/待确认|需确认/gu, (token, start: number) => {
    const clause = surroundingClause(text, start)
    return isOperationalStatus(clause.text, clause.offset, token) ? ' '.repeat(token.length) : token
  })
}

/** Locations are UTF-16 offsets in this attempt's candidate, never durable source excerpts. */
export function inspectEditorialText(text: string, sourceTexts: readonly string[] = []): EditorialTextMatch[] {
  const matches: EditorialTextMatch[] = []
  for (const [ruleId, pattern] of EDITORIAL_RULES) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index!, token = match[0]
      if (ruleId === 'EDITORIAL_RATING' && match.groups?.bareGrade?.toUpperCase() === 'C'
        && LANGUAGE_LIST_ITEM.test(text.slice(start + token.length))) continue
      if (ruleId === 'EDITORIAL_QUALIFICATION') {
        const clause = surroundingClause(text, start)
        const candidate = normalizedClause(clause.text)
        if (isOperationalStatus(clause.text, clause.offset, token) && sourceTexts.some(source =>
          source.split(clauseBoundary).some(part => normalizedClause(part) === candidate))) continue
      }
      matches.push({ruleId, start, end: start + token.length})
    }
  }
  return matches.sort((left, right) => left.start - right.start)
}

export function hasEditorialSourceText(value: string) {
  return inspectEditorialText(value, [value]).length > 0
}

/** Only an isolated, content-free formatting instruction may be removed locally. */
export function cleanEditorialFormatting(text: string): string {
  if (!/投递前|编辑(?:提示|备注)[：:]/u.test(text)) return text
  const closers = new Map(Object.entries({'（': '）', '(': ')', '【': '】', '「': '」', '『': '』', '“': '”', '‘': '’', '"': '"', "'": "'"}))
  const stack: string[] = []
  const clauses: string[] = []
  let start = 0
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (stack.at(-1) === char) stack.pop()
    else if (closers.has(char)) stack.push(closers.get(char)!)
    else if (!stack.length && /[。.!！?？；;]/u.test(char)) {
      clauses.push(text.slice(start, index + 1))
      start = index + 1
    }
  }
  if (stack.length) return text
  clauses.push(text.slice(start))
  const kept = clauses.filter(clause => {
    const content = clause.replace(/[。.!！?？；;]\s*$/u, '').trim()
    const wrapped = content.match(/^(?:（([^（）]+)）|\(([^()]+)\)|【([^【】]+)】)$/u)
    const instruction = (wrapped?.[1] ?? wrapped?.[2] ?? wrapped?.[3] ?? content).trim()
    return !/^(?:编辑(?:提示|备注)[：:]\s*(?:投递前)?|投递前)(?:请先|请)?(?:核对|核实|检查)(?:表述|措辞|排版|格式)[。！!]?$/u.test(instruction)
  })
  if (kept.length === clauses.length) return text
  const cleaned = kept.join('')
  if (!/[\p{L}\p{N}]/u.test(cleaned)) return text
  return /[；;]\s*$/u.test(text) ? cleaned : cleaned.replace(/[；;]\s*$/u, '。')
}

export function isBusinessMetadata(atom: EvidenceAtom, resume: ResumeEvidenceBundle, hasSourceAnchoredAction = false) {
  const raw = atom.verbatimText.trim()
  const text = sourceBusinessDisplayText(raw)
  if (/^#{1,6}\s/u.test(raw) || !text) return true
  if (/^(?:硕士毕业论文|博士(?:毕业)?论文)\s*[|｜丨]/u.test(text)) return true
  const compact = (value: string) => value.replace(/[\s。.;；|｜丨]+/gu, '').toLowerCase()
  const scope = resume.timeline.find(item => item.scopeId === atom.sourceScopeId)
  if (scope?.title && compact(scope.title) === compact(text)) return true
  if (!hasSourceAnchoredAction && atom.claimType === 'responsibility' && !/[。；;：:]/u.test(text)
    && !/(?:主导|负责|推动|参与|完成|交付|建立|形成|实现|支持|承担|设计了|管理了)/u.test(text)) return true
  // A role followed by areas of responsibility is metadata, not an action.
  if (/^(?:(?:高级|中级|初级|资深)\s*)?(?:产品经理|产品助理|项目经理|创新策略设计师|设计师|工程师)\s*[；;|｜丨]/u.test(text)) return true
  return /^(?:用户研究|版本管理|产品战略|课程与能力|能力概述|职业概述)\s*[:：、,，]/u.test(text)
    && !/(?:主导|负责|推动|参与|完成|交付|建立|形成|实现)/u.test(text)
}
