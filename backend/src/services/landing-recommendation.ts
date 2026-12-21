import {readFileSync} from 'node:fs'
import {z} from 'zod'
import {createDigest} from '@/harness/run-context'
import {deepSeekProvider} from '@/providers/deepseek-provider'
import type {LlmProvider} from '@/providers/llm-provider'
import {canonicalizeSourceDocument} from '@/v5/canonical-source'

export type LandingJobDirection = 'direct_match' | 'horizontal_transfer' | 'cross_industry_transfer'

export interface LandingGeneratedJob {
  id: string
  direction: LandingJobDirection
  title: string
  company: string
  location: string
  experience: string
  summary: string
  responsibilities: string[]
  requirements: string[]
  bonus: string
  cardSummary: string
  keywords: string[]
  accent: string
  recommendationReason: string
  supportingEvidenceIds: string[]
  transferPath: string
  skillGaps: string[]
  jdText: string
}

export class LandingRecommendationError extends Error {
  constructor(readonly code: string, message: string, readonly status = 502) {
    super(message)
    this.name = 'LandingRecommendationError'
  }
}

const systemPrompt = readFileSync(new URL('../landing/prompts/quick-jobs.md', import.meta.url), 'utf8')
const timeoutMs = 18_000
const slots = {
  direct: {direction: 'direct_match', id: 'dynamic-direct', accent: '#f4bf16'},
  horizontal: {direction: 'horizontal_transfer', id: 'dynamic-horizontal', accent: '#25a88a'},
  cross: {direction: 'cross_industry_transfer', id: 'dynamic-cross-industry', accent: '#ad63ee'},
} as const
const text = z.string().trim()
const roleSchema = z.object({
  title: text.min(2).max(48), industry: text.min(2).max(40), focus: text.min(2).max(45), goal: text.min(6).max(140),
  duties: z.array(text.min(5).max(140)).min(2).max(3), requirements: z.array(text.min(5).max(140)).min(2).max(3),
  evidence: z.array(text.min(1).max(30)).min(1).max(3),
})
const jobsSchema = z.object({direct: roleSchema, horizontal: roleSchema, cross: roleSchema}).strict()
type Role = z.infer<typeof roleSchema>
type Roles = z.infer<typeof jobsSchema>
type Evidence = {id: string; text: string}
const personalData = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?:\+?86[-\s]?)?1[3-9]\d(?:[-\s]?\d){8}|\b\d{17}[\dX]\b|https?:\/\/[^\s，；。]+/giu
const privateField = /^(?:姓名|性别|年龄|出生(?:日期)?|居住地|住址|手机(?:号码?)?|电话|(?:电子)?邮箱|微信|联系电话|联系方式|name|address|phone|e-?mail)\s*[:：]/iu
const emptyHeading = /^(?:(?:个人|我的)?(?:简历|履历|简介|信息|总结|经历|技能)|(?:教育|学习|工作|实习|项目|志愿)经历|求职意向|专业技能|自我评价|个人资料|基本信息|resume|curriculum vitae|education|work experience|skills)$/iu
const unsupportedClaim = /(?:未曾|从未|没有|缺乏|不具备|不会|不熟悉|未(?:掌握|使用|接触|参与)|(?:希望|打算|计划|准备)(?:转行|学习|从事|掌握)|\b(?:no (?:experience|knowledge)|never (?:used|worked)|hop(?:e|ing) to learn)\b)/iu
const stopword = /^(?:自己|负责|参与|个人|简历|实习|经历|工作|经验|项目|主要|相关|完成|团队|可以|一个|负责过|通过|使用|进行|熟悉|协助|能够|专业|技能|技能点|简要|认真|以及|要求|期间|部门|毕业|至今|大学|学校|有限公司|经验丰富|擅长|已经|从事|管理|硕士|本科|姓名|简介|职位|设计|岗位|内容|with|from|have|work|worked|experience|using|skills|the|and|with)$/iu

function evenlySpaced<T>(items: T[], limit: number): T[] {
  if (items.length <= limit) return items
  return Array.from({length: limit}, (_, i) => items[Math.round(i * (items.length - 1) / (limit - 1))])
}

function sourceEvidence(markdown: string): Evidence[] {
  const {canonicalDocument} = canonicalizeSourceDocument(markdown, 'landing-source')
  const evidence: Evidence[] = []
  const seen = new Set<string>()
  for (const block of canonicalDocument.blocks) {
    if (block.inputRiskFlags.length) continue
    const cleaned = block.text.replace(personalData, '').replace(/^[\s#>*•\-]+/u, '').trim()
    for (const clause of cleaned.split(/[\n；;。|｜]+/u)) {
      const value = clause.split(/[，,]/u).filter(part => !unsupportedClaim.test(part)).join('，').replace(/^\s*[-*]+\s*/u, '').trim()
      if (!value || privateField.test(value) || emptyHeading.test(value) || /^[\d\s./—-]+$/.test(value)) continue
      if (/^#\s/u.test(block.text) && /^[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3}$/u.test(value) && !/\b(?:Engineer|Manager|Analyst|Designer|Technician|Assistant|Researcher|Teacher)\b/u.test(value)) continue
      // Short stand-alone names/headings have no useful work evidence.
      if (value.length < 4 && !/^[A-Z+#]{2,}$/u.test(value)) continue
      const chunks = value.match(/[\s\S]{1,180}/gu) ?? []
      for (const fragment of chunks) {
        if (!/[\p{L}]/u.test(fragment) || seen.has(fragment)) continue
        seen.add(fragment)
        evidence.push({id: 'E' + (evidence.length + 1), text: fragment})
      }
    }
  }
  return evenlySpaced(evidence, 22)
}

// Transferable work activities determine the adjacent function. Concrete capabilities and
// responsibilities are always filled from this document, including for unfamiliar trades.
const activities = [
  {match: /前端|后端|React|TypeScript|JavaScript|Java\b|编程|接口联调|Python|软件开发/giu, direct: '软件开发', adjacent: '软件质量验证', action: '验证功能和接口的行为', output: '复现步骤和验收结果'},
  {match: /SQL|数据分析|统计分析|漏斗分析|数据建模|数据看板|可视化/giu, direct: '业务数据分析', adjacent: '数据产品运营', action: '确认使用方需要的数据口径', output: '指标说明和问题记录'},
  {match: /活动策划|活动执行|内容运营|用户运营|社群|用户访谈|公众号|内容编辑/gu, direct: '内容与用户运营', adjacent: '用户服务运营', action: '梳理用户需求并跟进反馈', output: '用户指引与服务记录'},
  {match: /设备维护|设备检修|故障诊断|机床|数控|焊接|工艺调试|设备巡检|维修|保养/gu, direct: '设备技术', adjacent: '技术服务', action: '核对使用方描述的问题和现场条件', output: '排查记录和服务指引'},
  {match: /检验|质检|检测|实验|测试|测量|校准|采样|分析仪|质谱/gu, direct: '检测技术', adjacent: '质量管理', action: '复核方法、记录和异常处理流程', output: '质量记录和偏差清单'},
  {match: /课程设计|教学|授课|培训|讲解|辅导/gu, direct: '教学实施', adjacent: '学习内容开发', action: '把操作步骤拆成便于掌握的内容', output: '培训材料和练习说明'},
  {match: /客户沟通|销售|商务谈判|采购|订单跟进|供应商管理/gu, direct: '业务服务', adjacent: '客户运营', action: '整理需求并协调交付进展', output: '需求记录和服务回访'},
  {match: /护理|诊疗|康复|患者|病历|随访/gu, direct: '健康服务', adjacent: '健康服务运营', action: '整理服务流程和常见咨询', output: '服务指引和跟进记录'},
  {match: /设计制图|CAD|Illustrator|Figma|拍摄|剪辑|排版|绘图|建模/giu, direct: '设计制作', adjacent: '制作项目协调', action: '整理制作规范并核对交付文件', output: '制作说明和验收清单'},
  {match: /档案|文献|资料整理|编目|翻译|文物|藏品|修复|考古|记录/gu, direct: '专业资料', adjacent: '知识内容运营', action: '将专业任务整理成可检索的操作说明', output: '知识条目和案例说明'},
]
const otherActivity = {direct: '业务实施', adjacent: '项目交付支持', action: '将工作要求分解为可跟进的事项', output: '交付清单和协作记录'}
const segmenter = new Intl.Segmenter('zh', {granularity: 'word'})

function localRoles(evidence: Evidence[]): Roles {
  const source = evidence.map(item => item.text).join('\n')
  const ranked = activities.map(activity => {
    const matches = [...new Set(source.match(activity.match) ?? [])]
    return {activity, matches}
  }).sort((a, b) => b.matches.length - a.matches.length)
  const best = ranked[0]
  const activity = best.matches.length ? best.activity : otherActivity
  const terms = new Map<string, Evidence>()
  function addTerm(value: string, item: Evidence) {
    if (value.length >= 2 && value.length <= 36 && !stopword.test(value) && /[\p{L}]/u.test(value) && !terms.has(value)) {
      terms.set(value, item)
    }
  }
  // Explicit work tools and task objects keep specialist wording even outside the activity vocabulary.
  for (const item of evidence) {
    for (const token of item.text.matchAll(/\b(?:[A-Z][a-z]+[A-Z][A-Za-z]*|[A-Z]{2,}[A-Z0-9+#]*|React|Python|Java|Excel|Figma)\b/gu)) addTerm(token[0], item)
    const actionObjects = item.text.matchAll(/(?:使用|操作|维护|修复|整理|制作|复核|编制|策划|管理|负责|检测|设计)([\p{Script=Han}A-Za-z0-9+#]{2,12})(?=[\s、，,.]|$)/gu)
    for (const match of actionObjects) addTerm(match[1], item)
  }
  for (const {matches} of ranked) {
    for (const value of matches) addTerm(value, evidence.find(item => item.text.includes(value))!)
  }
  for (const item of evidence) {
    for (const {segment, isWordLike} of segmenter.segment(item.text)) {
      if (isWordLike) addTerm(segment, item)
    }
  }
  const anchors = [...terms.keys()]
  if (!anchors.length) throw new LandingRecommendationError('RESUME_EVIDENCE_INSUFFICIENT', '简历缺少可用于匹配的经历或技能，请补充后重试', 422)
  const [first, second = first, third = second] = anchors
  const titlePattern = /(?:^|[：:，,\s])(?:担任|任职于|曾任|职位为)?([\p{Script=Han}A-Za-z]{2,12}(?:工程师|分析师|设计师|研究员|修复师|技术员|教师|技师|专员|编辑|助理))(?=[，,、。：:\s]|$)/u
  const listedRole = evidence.map(item => titlePattern.exec(item.text)?.[1]).find(Boolean)
  const directTitle = listedRole ?? (best.matches.length ? activity.direct + '专员' : first + '技术助理')
  // Select a new application setting for the same capability without requiring experience in it.
  const sectors = [
    {label: '职业教育', seen: /教育|培训|教学|授课|课程|学校|教师|讲师/u, title: '实训内容助理', task: '把岗位操作整理为入门实训任务', deliverable: '教学案例与操作说明'},
    {label: '企业软件', seen: /软件|互联网|开发|SaaS|编程/iu, title: '实施支持专员', task: '将业务操作拆分为产品配置和验收步骤', deliverable: '实施说明与验证记录'},
    {label: '展览服务', seen: /展览|会展|展陈|策展/u, title: '项目协调专员', task: '协助专业演示的准备、流程检查和现场交接', deliverable: '演示方案与交接清单'},
    {label: '出版服务', seen: /出版|图书|书刊/u, title: '技术编辑助理', task: '核对专业内容的术语、流程和图例', deliverable: '内容校对清单与编辑意见'},
  ]
  const applications = [
    {skill: '软件开发', label: '教育科技', seen: /教育|教学|在线学习/u, title: '产品实施助理', task: '核对教学产品的配置、表单和使用反馈', deliverable: '使用指引与测试记录'},
    {skill: '业务数据分析', label: '物流', seen: /物流|仓储|供应链|履约/u, title: '运营数据专员', task: '核查履约环节的指标并整理异常记录', deliverable: '流程报表与数据口径说明'},
    {skill: '内容与用户运营', label: '文旅', seen: /文旅|旅游|景区|旅行/u, title: '活动运营专员', task: '协调体验活动的报名、通知与回访', deliverable: '活动安排与参与反馈'},
    {skill: '设备技术', label: '新能源服务', seen: /新能源|光伏|风电/u, title: '设备运维助理', task: '协助检查运行状态并跟进日常维护工单', deliverable: '巡检清单和维护记录'},
    {skill: '教学实施', label: '企业服务', seen: /企业培训|企业服务/u, title: '客户培训助理', task: '把客户使用流程整理为练习与入门指导', deliverable: '培训提纲与问题解答'},
    {skill: '专业资料', label: '数字出版', seen: /出版|图书编辑/u, title: '内容编目助理', task: '整理专业材料的来源、索引和校对意见', deliverable: '出版资料目录与校对单'},
  ]
  const sector = applications.find(item => item.skill === activity.direct && !item.seen.test(source))
    ?? sectors.find(item => !item.seen.test(source)) ?? {label: '知识产权服务', title: '技术资料助理', task: '协助整理技术说明和流程依据', deliverable: '技术资料索引'}
  const refs = (...keywords: string[]) => [...new Set(keywords.map(key => terms.get(key)!.id))]
  return {
    direct: {title: directTitle, industry: '专业服务', focus: first, goal: '围绕' + first + '完成日常执行、质量核对和交付。',
      duties: ['按约定流程处理' + first + '相关任务，记录关键操作。', '结合' + second + '复核交付结果，并跟踪异常事项。'],
      requirements: ['了解' + first + '的基本操作和检查方法。', '能够说明个人负责部分并清楚记录交付过程。'], evidence: refs(first, second)},
    horizontal: {title: activity.adjacent + (activity.adjacent.endsWith('支持') ? '专员' : '助理'), industry: '业务服务', focus: second,
      goal: '围绕' + second + '，' + activity.action + '。', duties: ['从' + second + '的使用场景出发，' + activity.action + '。', '与执行团队核对信息，形成' + activity.output + '。'],
      requirements: ['能讲清' + second + '的操作与常见问题。', '能按问题类型归纳信息，与协作方确认后续安排。'], evidence: refs(second, first)},
    cross: {title: sector.label + sector.title, industry: sector.label, focus: third, goal: '在' + sector.label + '场景中' + sector.task + '。',
      duties: ['以' + third + '为专业素材，' + sector.task + '。', '在行业同事指导下核对表达，形成' + sector.deliverable + '。'],
      requirements: ['能把' + third + '相关任务解释为可复核的步骤。', '愿意学习' + sector.label + '的术语与交付规范。'], evidence: refs(third)},
  }
}

async function modelRoles(provider: LlmProvider, evidence: Evidence[], budget: number): Promise<Roles> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('LANDING_MODEL_DEADLINE')) }, budget)
    })
    const result = await Promise.race([deadline, provider.complete({
      model: 'deepseek-v4-flash', messages: [{role: 'system', content: systemPrompt}, {role: 'user', content: JSON.stringify({evidence})}],
      responseFormat: 'json_object', maxOutputTokens: 1250, temperature: 0, promptVersion: 'landing-quick-jobs-v1',
      maxProviderAttempts: 1, maxProviderModels: 1, signal: controller.signal,
    })])
    const roles = jobsSchema.parse(JSON.parse(result.content))
    const byId = new Map(evidence.map(item => [item.id, item.text]))
    const jobs = Object.values(roles)
    const valid = jobs.every(job => job.evidence.every(id => byId.has(id))
      && job.evidence.some(id => byId.get(id)?.toLowerCase().includes(job.focus.toLowerCase())))
    if (!valid || new Set(jobs.map(job => job.title.toLowerCase())).size !== 3
      || roles.direct.industry.toLowerCase() === roles.cross.industry.toLowerCase()
      || JSON.stringify(roles).match(personalData)) throw new Error('LANDING_JOBS_INVALID')
    return roles
  } finally {
    clearTimeout(timer)
  }
}

function present(roles: Roles): LandingGeneratedJob[] {
  return (Object.keys(slots) as Array<keyof typeof slots>).map(key => {
    const role = roles[key]
    const job = {
      ...slots[key], title: role.title, company: '岗位样例（非真实招聘）', location: '未限定', experience: '按岗位能力与职责要求',
      summary: role.goal, cardSummary: role.goal, responsibilities: role.duties, requirements: role.requirements, bonus: '',
      keywords: [role.focus, role.industry], recommendationReason: '该方向参考简历中的「' + role.focus + '」。', supportingEvidenceIds: role.evidence,
      transferPath: role.goal, skillGaps: key === 'cross' ? ['熟悉' + role.industry + '的业务流程'] : [],
    }
    const jdText = ['岗位名称：' + job.title, '公司：' + job.company, '地点：' + job.location, '经验要求：' + job.experience, '',
      '岗位目标：' + job.summary, '', '岗位职责：', ...job.responsibilities.map(item => '- ' + item), '',
      '基本要求：', ...job.requirements.map(item => '- ' + item)].join('\n')
    return {...job, jdText}
  })
}

export async function generateLandingRecommendations(resumeMarkdown: string, options: {provider?: LlmProvider; timeoutMs?: number} = {}) {
  const evidence = sourceEvidence(resumeMarkdown)
  if (!evidence.length) throw new LandingRecommendationError('RESUME_EVIDENCE_INSUFFICIENT', '简历缺少可用于匹配的经历或技能，请补充后重试', 422)
  const profileDigest = createDigest(evidence)
  try {
    const roles = await modelRoles(options.provider ?? deepSeekProvider, evidence, options.timeoutMs ?? timeoutMs)
    return {jobs: present(roles), profileDigest, mode: 'model' as const}
  } catch {
    return {jobs: present(localRoles(evidence)), profileDigest, mode: 'local' as const}
  }
}
