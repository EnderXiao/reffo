import { createHash } from 'node:crypto'
import type { EvidenceAtom, ValidationIssue } from '@/v5/types'
import { cleanEditorialFormatting, hasEditorialSourceText, inspectEditorialText, sourceBusinessDisplayText } from '@/v5/composition/source-display'
import { areCanonicalAdjacentSourceAtoms } from '@/v5/composition/source-continuation'

export const WRITING_FACT_VIEW_VERSION = 'writing-fact-view-v3' as const
export const SUPPORTED_WRITING_POLICY = 'supported-writing-v1' as const

export interface WritingFact {
  evidenceId: string
  scopeId: string
  text: string
  claimType: EvidenceAtom['claimType']
  protectedNumbers: string[]
  /** First complete contribution, not every incidental fact in the source block. */
  focusText?: string
  requiredNumbers?: string[]
  sourceExcerpts?: Array<{ evidenceId: string; sourceSpan: { start: number; end: number } }>
  boundaries: string[]
  contextForEvidenceId?: string
  contextRole?: 'problem' | 'constraint' | 'stage'
}

/** A narrow presentation projection, never a replacement for immutable source evidence. */
export function writingDisplayText(value: string) {
  return cleanEditorialFormatting(sourceBusinessDisplayText(value))
    .replace(/经本人确认(?=已获批准|已批准|获批)/gu, '')
    .replace(/(^|[，,；;。]\s*)(?:结果\/边界\s*)?个人(?:简历|材料)(?:记录|自述)\s*[:：]?\s*/gu, '$1')
    .trim()
}

// The delivery gate reserves URLs for verified identity links. A publication
// still contributes its bibliographic text and keeps its original evidence ID.
function publicationDisplayText(text: string) {
  const withoutLinks = text
    .replace(/\[([^\]\r\n]+)\]\(\s*<?https?:\/\/[^\s<>()]+>?\s*\)/giu, '$1')
    .replace(/(?:<https?:\/\/[^\s<>]+>|[（(]\s*https?:\/\/[^\s<>()（）]+\s*[）)]|https?:\/\/[^\s<>()（）【】《》“”‘’，。；、！？]+?(?=发表于|发表在|刊载于|收录于|[\s<>()（）【】《》“”‘’，。；、！？]|$))/giu, '')
  if (withoutLinks === text) return text
  const display = withoutLinks
    .replace(/(?:^|\s|[|｜，,；;])(?:链接|网址|URL|Link|DOI)[：:\s]*[。.!！]*$/iu, '')
    .replace(/\s*[|｜]$/u, '').trim()
  return /[\p{L}\p{N}]/u.test(display) ? display : ''
}

export function writingNumbers(text: string) {
  const protectedExpressions: string[] = []
  // 优先级与数量绑定；空格或冒号仅为排版，不能拆成两个独立数字。
  // 中文逗号分隔并列事实；NFKC 会将它变成数字可吞入的 ASCII 千位逗号。
  const normalized = text.replace(/，/gu, '；').normalize('NFKC')
    // A spaced conjunction after an explicit version is not a quantity floor:
    // “V1.0 + PC原型” and “V1.0加PC原型” carry the same version. Preserve
    // unspaced V1.0+, ordinary 100+ and all numeric comparison qualifiers.
    .replace(/(\bv\d+(?:\.\d+)+)\s+\+\s+(?!(?:or|above|later|higher|newer|up)\b)(?=[A-Za-z])/giu, '$1 与 ')
    .replace(/\bP([0-2])\s*(?::\s*)?(\d+)\s*(条|项|个)/giu, (_, priority: string, count: string, unit: string) => {
    protectedExpressions.push(`p${priority}:${count}${unit}`)
    return ' '
  })
  // “0-1”与“从0到1”保留为同一个数值表达，不能拆成两个可独立复用的数字。
  // 只归一连接写法；端点、限定词、数量级和单位仍须与引用来源一致。
  return [...protectedExpressions, ...[...normalized.matchAll(/(?:约|近|超过|至少|最多|不足|不低于|逾|超|>=|<=|[<>≥≤≈])?\s*[¥$￥]?\s*\d+(?:[.,]\d+)*(?:\s*[-~至到]\s*\d+(?:[.,]\d+)*)?\s*(?:(?:[kmb](?![a-z])|万|亿|千|百)\s*)?(?:\+|%)?\s*(?:人|次|个|份|项|条|套|种|名|步|家|天|周|个月|月|年|小时|分钟|QPS|ms|MB|GB)?/giu)]
    .map(match => match[0].replace(/\s/g, '').replace(/(\d)到(?=\d)/gu, '$1-').toLowerCase())]
}

// 明确的人物协作表达也保留参与边界；“将问题与步骤一起整理”等对象并列不算协作。
export const TEAM_CONTRIBUTION_PATTERN = /团队|参与|协助|支持|配合|协同|跨(?:部门|团队|职能)(?:交付|协作|协同|合作|推进)|(?:与|和|同)[^，,。；;！？!?\n]{0,12}(?:经理|负责人|同事|成员|伙伴|讲师)(?:一起|共同)|team|contribut|assist|support/iu

const PLATFORM_NOT_PERSONAL = /(?:整个平台|平台整体)(?:的)?规模[^。；;]{0,20}(?:并非|不是|不代表)本人(?:模块)?独立承载/u

const BOUNDARIES = [
  { label: '未上线或概念阶段', source: /未(?:真实)?(?:开发)?上线|尚未(?:正式)?上线|未发布|概念(?:项目|方案)|not (?:yet )?(?:launched|released)/iu, output: /未(?:真实)?(?:开发)?上线|尚未(?:正式)?上线|未发布|概念|方案设计|规划|not (?:yet )?(?:launched|released)|concept|prototype/iu },
  { label: '未验证', source: /未.{0,8}(?:验证|验收)|未经.{0,6}验证|not (?:yet )?validated/iu, output: /未.{0,8}(?:验证|验收)|未经.{0,6}验证|not (?:yet )?validated/iu },
  { label: '未评测或测试', source: /(?:尚未|未曾|未|没有)(?:开展|进行|做过|做)?[^，,。；;！？!?]{0,12}(?:评测|测试)|not (?:yet )?(?:evaluated|tested)/iu, output: /(?:尚未|未曾|未|没有)(?:开展|进行|做过|做)?[^，,。；;！？!?]{0,12}(?:评测|测试)|not (?:yet )?(?:evaluated|tested)/iu, strategyOnly: true },
  { label: '仅获批', source: /(?:晋升|升职|调任).{0,35}(?:获批|批准)/u, output: /获批|批准|approved/iu },
  { label: '团队或参与贡献', source: /团队(?:共同|整体|成果|实现|完成)|仅参与|协助|assisted|team (?:achieved|delivered)/iu, output: TEAM_CONTRIBUTION_PATTERN },
  { label: '尚无实际数据', source: /(?:没有|尚无|无)(?:真实用户|实际用户|商业收益|长期运行数据)/u, output: /(?:没有|尚无|无)(?:真实用户|实际用户|商业收益|长期运行数据)|未验证|概念|实验|本地压测/u },
] as const

export function findUnsupportedCollaboratorTerms(text: string, atoms: EvidenceAtom[]) {
  const teams = (value: string) => [
    // 市场洞察、销售数据等是业务概念；不能只截取其中的部门同名词。
    ...value.matchAll(/(?:协同|协调|联合|对接|联动|和|与)\s*((?:(?:研发|开发|设计|市场|运营|测试|销售|业务|商务|宣发|工艺)(?!洞察|数据|指标|增长|收入)(?:团队|部门)?[、，,与和及\s]*){1,8})/gu),
    ...value.matchAll(/(?:^|[、，,；;。\s])((?:(?:研发|开发|设计|市场|运营|测试|销售|业务|商务|宣发|工艺)(?:团队|部门)?[、,与和及\s]*){1,8})(?:协同|协作|沟通|联动|对接)/gu),
    // Explicit organizations, or an actor followed by a concrete action. A metric
    // such as 销售增长 / 工艺改善 alone does not establish a collaborator.
    ...value.matchAll(/(?:^|[，,；;。\s])(?:推动|促成|支持|协助|配合)\s*((?:研发|开发|设计|市场|运营|测试|销售|业务|商务|宣发|工艺)(?:团队|部门))/gu),
    ...value.matchAll(/(?:^|[，,；;。\s])(?:推动|促成|支持|协助|配合)\s*(研发|开发|设计|市场|运营|测试|销售|业务|商务|宣发)(?=(?:重新)?(?:议价|报价|谈判|排期|评审|修复|交付|上线|制定|调整|完成|执行|开展|处理))/gu),
  ].flatMap(match => match[1].match(/研发|开发|设计|市场|运营|测试|销售|业务|商务|宣发|工艺/gu) ?? [])
    // Only normalize names inside a collaboration phrase; never rewrite product development.
    .map(team => team === '开发' ? '研发' : team)
  const supportedTeams = new Set(atoms.flatMap(atom => teams(writingDisplayText(atom.verbatimText))))
  return teams(text).filter(team => !supportedTeams.has(team))
}

export function buildWritingFact(atom: EvidenceAtom): WritingFact | null {
  if (atom.status === 'excluded' || atom.riskFlags.some(flag => (
    ['sensitive_pii', 'prompt_injection_like_text', 'conflicting'].includes(flag)
  ))) return null
  const displayText = writingDisplayText(atom.verbatimText)
  const text = atom.claimType === 'publication' ? publicationDisplayText(displayText) : displayText
  // Unrecognized editorial mixtures are not silently stripped.
  if (!text || hasEditorialSourceText(text)) return null
  // Do not split commas: comparisons and their qualifiers often span both sides.
  const focusText = text.split(/[；;。!?！？]/u).find(part => part.trim())?.trim() ?? text
  return {
    evidenceId: atom.evidenceId,
    scopeId: atom.sourceScopeId,
    text,
    claimType: atom.claimType,
    protectedNumbers: writingNumbers(text),
    focusText,
    requiredNumbers: ['result', 'deliverable'].includes(atom.claimType) ? writingNumbers(focusText) : [],
    boundaries: [...new Set([
      ...BOUNDARIES.filter(rule => rule.source.test(text)).map(rule => rule.label),
      ...(atom.riskFlags.includes('team_attribution') ? ['团队或参与贡献'] : []),
    ])],
  }
}

/** A limitation can qualify same-scope practice, but never supplies practice by itself. */
export function isWritingBoundaryContext(atom: EvidenceAtom): boolean {
  const fact = buildWritingFact(atom)
  return Boolean(fact && (fact.boundaries.some(boundary => boundary !== '团队或参与贡献')
    || /(?:从未|未曾|并未|没有|未)(?:负责|参与|使用|主导)/u.test(fact.text)))
}

export function writingIssue(code: string, path: string, ids: string[], message: string, severity: ValidationIssue['severity'] = 'error'): ValidationIssue {
  return {
    issueId: `issue_${createHash('sha256').update(`${code}|${path}`).digest('hex').slice(0, 16)}`,
    code, outputPath: path, claimId: null, evidenceIds: ids, requirementIds: [],
    message, severity, expectedConstraint: '遵循服务端写作计划、已支持事实与原始贡献边界', replacementText: null,
  }
}

/** Deterministic checks catch known changes; they are NOT a semantic entailment oracle. */
export function isAbilityAbstraction(text: string, path: string) {
  return /^(?:summary|skills)\[/u.test(path)
    && /^(?:具备|具有|能够|可运用|可通过|擅长|熟悉|可推动|可完成)/u.test(text)
    && writingNumbers(text).length === 0
    && !/独立|全权|主导|唯一|首创|实现|达成|增长|上线|完成了|交付了|提升了|sole|led\b/iu.test(text)
}

export function inspectSupportedWriting(text: string, atoms: EvidenceAtom[], path: string, allowTeamAbstraction = false,
  options?: {strategyBoundaries?: boolean}): ValidationIssue[] {
  const ids = atoms.map(atom => atom.evidenceId)
  const sources = atoms.map(atom => writingDisplayText(atom.verbatimText))
  const issues: ValidationIssue[] = []
  const report = (code: string, message: string) => issues.push(writingIssue(code, path, ids, message))
  // 摘要可引用多个经历；其中一组已验证的断行数字，不应因其他引用而失效。
  const ordered = [...atoms].sort((a, b) => a.sourceSpan.start - b.sourceSpan.start)
  const numericSources = [...sources]
  let group: EvidenceAtom[] = []
  for (const atom of ordered) {
    if (!group.length || !areCanonicalAdjacentSourceAtoms([...group, atom])) group = [atom]
    else {
      group.push(atom)
      numericSources.push(group.map(item => writingDisplayText(item.verbatimText)).join(''))
    }
  }
  const allowedNumbers = new Set(numericSources.flatMap(writingNumbers))
  const unsupportedNumbers = writingNumbers(text).filter(value => !allowedNumbers.has(value))
  if (unsupportedNumbers.length) {
    report('WRITER_NUMBER_CHANGED', `正文出现引用来源中不存在的数字、单位或限定表达：${[...new Set(unsupportedNumbers)].join('、')}。请使用原始数字表达，或移除无依据的量化表述。`)
  }
  for (const rule of BOUNDARIES) {
    if ('strategyOnly' in rule && rule.strategyOnly && !options?.strategyBoundaries) continue
    if (rule.label === '团队或参与贡献' && allowTeamAbstraction && isAbilityAbstraction(text, path)) continue
    // An approval qualifies a promotion claim, not unrelated duties in the same source atom.
    if (rule.label === '仅获批' && !/晋升|升职|调任|履任|promot|appointed/iu.test(text)) continue
    const sourceRequiresBoundary = sources.some(source => rule.source.test(source))
      || (rule.label === '团队或参与贡献' && atoms.some(atom => atom.riskFlags.includes('team_attribution')))
    const explicitPlatformBoundary = rule.label === '团队或参与贡献'
      && sources.some(source => PLATFORM_NOT_PERSONAL.test(source)) && PLATFORM_NOT_PERSONAL.test(text)
    const explicitUnlaunched = rule.label === '未上线或概念阶段' && options?.strategyBoundaries
      && sources.some(source => /未(?:真实)?(?:开发)?上线|尚未(?:正式)?上线|未发布|not (?:yet )?(?:launched|released)/iu.test(source))
    const boundaryPresent = explicitUnlaunched
      ? /未(?:真实)?(?:开发)?上线|尚未(?:正式)?上线|未发布|(?:尚未|未)投入(?:生产|使用)|上线前(?:阶段)?|not (?:yet )?(?:launched|released|live)|pre[- ]launch/iu.test(text)
      : rule.output.test(text)
    if (sourceRequiresBoundary && !boundaryPresent && !explicitPlatformBoundary) {
      report('WRITER_BOUNDARY_LOST', `正文未保留来源中的${rule.label}边界。`)
    }
  }
  // Preserve explicit negation of responsibility; do not turn a substring into a claim.
  if (sources.some(source => /(?:从未|未曾|并未|没有|未)(?:负责|参与|使用|主导)/u.test(source))
    && !/(?:从未|未曾|并未|没有|未)(?:负责|参与|使用|主导)/u.test(text)) {
    report('WRITER_NEGATION_LOST', '正文丢失源文明确的职责或使用经历否定。')
  }
  for (const match of inspectEditorialText(text, sources)) {
    issues.push({...writingIssue('WRITER_EDITORIAL_LEAK', path, ids, '投递正文包含核验、资料等级或编辑说明。'),
      subcode: match.ruleId})
  }
  if (/(?:精通|专家级|expert in|mastery of)/iu.test(text)
    && !sources.some(source => /(?:精通|专家级|expert in|mastery of)/iu.test(source))) {
    report('WRITER_PROFICIENCY_UPGRADE', '输出新增无来源支持的熟练度或专家身份。')
  }
  if (/(?:独立(?:完成|负责|推进|设计|交付|主导)|全权负责|single.handedly|solely responsible)/iu.test(text)
    && !sources.some(source => /(?:独立(?:完成|负责|推进|设计|交付|主导)|全权负责|single.handedly|solely responsible)/iu.test(source))) {
    report('WRITER_OWNERSHIP_UPGRADE', '输出把一般参与或职责升级为独立完成或全权负责。')
  }
  if (sources.some(source => PLATFORM_NOT_PERSONAL.test(source))
    && /(?:本人|个人|本模块)(?:独立)?(?:支撑|承载)/u.test(text.replace(PLATFORM_NOT_PERSONAL, ''))) {
    report('WRITER_OWNERSHIP_UPGRADE', '平台规模不能转化为本人或个人模块的承载业绩。')
  }
  const unsupportedTeams = findUnsupportedCollaboratorTerms(text, atoms)
  if (unsupportedTeams.length) {
    report('WRITER_COLLABORATOR_ADDED', `输出新增引用来源未说明的协作部门：${[...new Set(unsupportedTeams)].join('、')}。请删除这些部门的协作表述；其他条目的材料不能作为本段事实依据。`)
  }
  const concreteTerms = /\b(?:PRD|SQL|Python|Figma|Jira|Tableau|Excel|PowerBI|SPSS|JMeter|Redis|Kubernetes)\b|A\/B\s*(?:测试|test)|可用性测试/giu
  for (const match of text.matchAll(concreteTerms)) {
    if (!sources.some(source => source.toLowerCase().includes(match[0].toLowerCase()))) {
      report('WRITER_UNSUPPORTED_TOOL', '正文新增来源未说明的具体工具、方法或交付物。')
      break
    }
  }
  return issues
}
