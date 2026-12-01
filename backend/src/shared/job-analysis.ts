// 由 shared/sync-job-analysis.mjs 生成，请修改 shared/job-analysis.ts 后重新同步。
/** Shared admission and presentation rules. Original source text and offsets stay intact. */
export type MatchScoreStatus = 'evaluated' | 'insufficient_job' | 'insufficient_resume' | 'insufficient_evidence' | 'legacy_basis_missing'

const normalize = (text: string) => text.normalize('NFKC').trim().replace(/^(?:#{1,6}\s+|[-*•]\s+|\d{1,3}(?:[、)）]\s*|\.(?!\d)\s*))/u, '').trim()
const candidateCondition = /(?:必须|须|需|要求|能够|可接受|接受|适应|具备|拥有|具有|经验|经历|熟悉|掌握|负责|参与|协助|配合|推进|交付|优化|分析|研究|设计|开发|维护|管理|协调|驻场|出差|到岗|居住|迁居|愿意|意愿|must|required|experience|responsib|proficien|willing|relocat|travel|work\s+(?:in|at|on))/iu
type JobBasicInfo = {title?: string | null; company?: string | null; location?: string | null}
const salary = /^(?:(?:薪资|薪酬|工资)\s*[:：]\s*)?\d+(?:\.\d+)?(?:\s*[～~\-–至到]\s*\d+(?:\.\d+)?)?\s*(?:[kKwW千万]|元)(?:\s*[·/×x]\s*\d+薪|\/月)?$|^\d{1,2}薪$/u

export function summaryJobQualifications(text: string, basicInfo?: JobBasicInfo): Array<{text: string; start: number; end: number; category: 'education' | 'experience'}> {
  if (text.length > 120 || !/[/|｜·]/u.test(text)) return []
  const parts = [...text.matchAll(/[^/|｜·]+/gu)]
  const qualifications: Array<{text: string; start: number; end: number; category: 'education' | 'experience'}> = []
  const isSummary = parts.every(part => {
    const value = part[0].trim()
    const education = /^(?:学历\s*[:：]\s*)?((?:高中|中专|大专|专科|本科|学士|硕士|博士)(?:及以上|以上|及以下|以下)?(?:学历|学位)?)$/u.exec(value)
    const years = /^(?:(?:工作经验|经验|工作年限|年限)\s*[:：]\s*)?(\d+(?:\.\d+)?(?:\s*[-–—~～至到]\s*\d+(?:\.\d+)?)?\s*年(?:及以上|以上|及以下|以下|以内|左右)?(?:工作经验|经验)?)$/u.exec(value)
    const match = education ?? years
    if (match) {
      const quote = match[1]!, start = part.index + part[0].indexOf(quote)
      qualifications.push({text: quote, start, end: start + quote.length, category: education ? 'education' : 'experience'})
      return true
    }
    return salary.test(value) || Object.values(basicInfo ?? {}).some(item => item === value)
  })
  return isSummary ? qualifications : []
}

/** Split only verified metadata summaries or mixed duty/advertisement clauses. */
export function admittedJobRequirementSpans(text: string, basicInfo?: JobBasicInfo): Array<{text: string; start: number; end: number; category?: 'education' | 'experience'}> {
  const summary = summaryJobQualifications(text, basicInfo)
  if (summary.length) return summary
  const parts = [...text.matchAll(/[^；;。！？!?]+[；;。！？!?]*/gu)].map(match => {
    const value = match[0].trim(), start = match.index + match[0].indexOf(value)
    return {text: value, start, end: start + value.length}
  })
  if (parts.length > 1 && parts.some(part => !isJobRequirementText(part.text, basicInfo))) {
    return parts.filter(part => isJobRequirementText(part.text, basicInfo))
  }
  return isJobRequirementText(text, basicInfo) ? [{text, start: 0, end: text.length}] : []
}

export function isJobRequirementText(text: string, basicInfo?: JobBasicInfo): boolean {
  const value = normalize(text).replace(/[。.!！]+$/u, '').trim()
  if (!/\p{L}/u.test(value)) return false
  if (Object.values(basicInfo ?? {}).some(item => item && normalize(item) === value)) return false
  if (summaryJobQualifications(value, basicInfo).length) return false
  if (/^(?:岗位|职位)(?:描述|信息|详情)?附件\s*[:：]|^(?:附件|attachment)\s*[:：]|\.(?:png|jpe?g|pdf|docx?)\s*[（(]\d+/iu.test(value)) return false
  if (!candidateCondition.test(value) && /(?:正在招聘|诚聘|招聘中)$/u.test(value)) return false
  // A product containing a platform name can still be a real responsibility.
  if (!candidateCondition.test(value) && /^(?:BOSS\s*ZHIPIN\b|BOSS直聘|智联招聘$|前程无忧$|猎聘$|拉勾$|LinkedIn$|Indeed$|扫码(?:查看|了解|投递)|找工作[，,、\s]*BOSS|立即(?:投递|沟通)|申请职位|Apply now|https?:\/\/)/iu.test(value)) return false
  if (/^(?:(?:职位|岗位|工作|任职)(?:描述|职责|要求|详情)|Responsibilities|Requirements|Qualifications)[:：]?$/iu.test(value)) return false
  if (/^(?:职位\s*(?:ID|编号)|发布日期|发布时间|薪资|薪酬|工资|福利|Salary|Benefits|Job\s*ID)\s*[:：]/iu.test(value)) return false
  if (!candidateCondition.test(value) && (/^(?:工作地点|工作地|所在城市|地点|Location|公司名称|Company|职位名称|岗位名称)\s*[:：]/iu.test(value)
    || salary.test(value)
    || /^(?:面议|薪资面议|五险一金|双休|年终奖)$/u.test(value))) return false
  if (!candidateCondition.test(value) && /(?:有限公司|有限责任公司|集团|信息科技|信息|科技)$/u.test(value)) return false
  return true
}

export function isLowValueAnalysisText(text: string): boolean {
  const value = normalize(text).replace(/[。.!！]+$/u, '')
  return !value || /^(?:与候选人条件的对应关系|与岗位要求的对应关系|岗位匹配摘要|薪资期望与整体条件匹配|在[^，。]{1,12}工作的意愿或条件|与[^，。]{1,40}的任职或项目关联|当前材料未提供足够的相关证据[，,]尚不能判断是否符合|当前材料尚缺少?相关证据|补充相关经历中的本人职责、交付物和可核验结果[；;]没有实际经历时保留为待补充[，,]不写成已有能力)$/u.test(value)
}

export interface AnalysisGapCandidate {
  id?: string
  weakness: string
  jd_requirement?: string
  evidence?: string
  suggestion?: string
  priority?: 'high' | 'medium' | 'low'
  is_required?: boolean
}

/** Merge repeated judgments about the same requirement, retaining the strongest warning. */
export function selectAnalysisGaps<T extends AnalysisGapCandidate>(items: T[], basicInfo?: {title?: string | null; company?: string | null; location?: string | null}): T[] {
  const priority = {high: 0, medium: 1, low: 2}
  const sorted = [...items].sort((a, b) => Number(b.is_required === true) - Number(a.is_required === true)
    || priority[a.priority ?? 'medium'] - priority[b.priority ?? 'medium']
    || Number(Boolean(b.evidence?.trim())) - Number(Boolean(a.evidence?.trim())))
  const seen = new Set<string>()
  return sorted.map(item => item.is_required && item.jd_requirement && isLowValueAnalysisText(item.weakness)
    ? {...item, weakness: `需核对${item.jd_requirement.replace(/[。.!！]+$/u, '')}`} : item).filter(item => {
    if (item.jd_requirement && !isJobRequirementText(item.jd_requirement, basicInfo)) return false
    if (isLowValueAnalysisText(item.weakness)) return false
    const key = normalize(item.jd_requirement || item.weakness).replace(/[\s\p{P}]/gu, '').toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function matchScoreExplanation(status?: MatchScoreStatus): string {
  switch (status) {
    case 'insufficient_job': return '岗位要求不足，暂无法评级'
    case 'insufficient_resume': return '简历证据不足，暂无法评级'
    case 'insufficient_evidence': return '现有材料尚无法核对岗位要求，暂无法评级'
    case 'legacy_basis_missing': return '此记录缺少完整评分依据，暂无法评级'
    default: return ''
  }
}

export function projectJobAnalysis<T extends {weakness_details?: AnalysisGapCandidate[]; weaknesses?: string[];
  optimization_strategy_details?: Array<{related_gap_ids: string[]; strategy_point: string}>; optimization_suggestions?: string[];
  jd_structure?: {basic_info?: {title?: string; company?: string; location?: string}}}>(matching: T): T {
  const details = matching.weakness_details
  if (!details?.length) return {...matching,
    ...(matching.weaknesses ? {weaknesses: [...new Set(matching.weaknesses.filter(value => !isLowValueAnalysisText(value) && isJobRequirementText(value, matching.jd_structure?.basic_info)))]} : {}),
    ...(matching.optimization_suggestions ? {optimization_suggestions: [...new Set(matching.optimization_suggestions.filter(value => !isLowValueAnalysisText(value) && isJobRequirementText(value)))]} : {})}
  const filtered = selectAnalysisGaps(details, matching.jd_structure?.basic_info)
  const allowed = new Set(filtered.flatMap(item => item.id ?? []))
  const strategies = matching.optimization_strategy_details?.filter(item => !isLowValueAnalysisText(item.strategy_point)
    && (!item.related_gap_ids.length || item.related_gap_ids.some(id => allowed.has(id))))
  return {...matching, weakness_details: filtered, weaknesses: filtered.map(item => item.weakness),
    ...(strategies ? {optimization_strategy_details: strategies, optimization_suggestions: [...new Set(strategies.map(item => item.strategy_point))]} : {})}
}
