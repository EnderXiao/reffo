import {describe, expect, test} from 'bun:test'
import type {LlmProvider} from '@/providers/llm-provider'
import {generateLandingRecommendations} from './landing-recommendation'

const resume = '# 林某\n前端工程师。使用 React 开发管理后台，设计表单组件，参与接口联调。'
const sampleRole = {industry: '企业软件', title: '前端开发工程师', focus: 'React', goal: '维护企业管理后台的交互页面。', duties: ['实现页面校验与状态反馈。', '参与联调并记录常见缺陷。'], requirements: ['能用组件描述页面状态。', '能按操作步骤复现界面问题。'], evidence: ['E2']}
const sample = {direct: sampleRole, horizontal: {...sampleRole, title: '界面质量工程师'}, cross: {...sampleRole, industry: '教育科技', title: '教育产品实施专员'}}
const reply = (data: unknown) => ({provider: 'fixture', model: 'fixture', content: JSON.stringify(data), latencyMs: 0})
const unavailable: LlmProvider = {complete: async () => {throw new Error('offline')}}

describe('Landing 快速岗位推荐', () => {
  test('短材料原文片段进入单次快速模型调用，三个方向引用本次证据', async () => {
    let calls = 0
    const result = await generateLandingRecommendations(resume, {provider: {complete: async request => {
      calls++
      expect(request.model).toBe('deepseek-v4-flash')
      expect(request.maxProviderAttempts).toBe(1)
      expect(request.maxProviderModels).toBe(1)
      expect(request.responseFormat).toBe('json_object')
      expect(request.maxOutputTokens).toBeLessThan(1600)
      expect(JSON.parse(request.messages[1].content).evidence).toEqual([
        {id: 'E1', text: '前端工程师'}, {id: 'E2', text: '使用 React 开发管理后台，设计表单组件，参与接口联调'},
      ])
      return reply(sample)
    }}})
    expect(calls).toBe(1)
    expect(result.mode).toBe('model')
    expect(result.jobs.map(job => job.title)).toEqual(Object.values(sample).map(job => job.title))
    expect(result.jobs[2].jdText).toContain('教育产品实施专员')
  })

  test('忽略取消的慢模型也会被截止时间截断，保留当前简历定制结果', async () => {
    let signal: AbortSignal | undefined
    const start = performance.now()
    const result = await generateLandingRecommendations(resume, {timeoutMs: 20, provider: {complete: request => {
      signal = request.signal
      return new Promise(() => {})
    }}})
    expect(signal?.aborted).toBe(true)
    expect(performance.now() - start).toBeLessThan(500)
    expect(result.mode).toBe('local')
    expect(result.jobs[0].jdText).toContain('React')
  })

  test.each([
    {direct: sampleRole}, {...sample, cross: sampleRole}, {...sample, direct: {...sampleRole, evidence: ['E999']}},
    {...sample, direct: {...sampleRole, focus: '无对应的技能'}},
  ])('无效模型输出只尝试一次，改用本地生成', async output => {
    let calls = 0
    const result = await generateLandingRecommendations(resume, {provider: {complete: async () => {calls++; return reply(output)}}})
    expect(calls).toBe(1)
    expect(result.mode).toBe('local')
    expect(new Set(result.jobs.map(job => job.title)).size).toBe(3)
  })

  test.each([
    ['设备技术员。操作数控机床，设备巡检，记录故障诊断。', '数控机床', '技术服务'],
    ['文物修复师。修复古籍，整理文物档案，使用无酸纸装裱。', '古籍', '知识内容'],
    ['语文教师。负责教学，编制课程讲义，参与校内培训。', '课程讲义', '学习内容'],
    ['岗位职责：操作蜡模浇注机，维护熔炉温控器。', '蜡模浇注机', '项目交付'],
    ['Data Analyst. SQL reporting and dashboard maintenance.', 'SQL', '数据产品'],
  ])('模型离线时各类职业方向的 JD 保留本简历技能', async (source, term, adjacent) => {
    const result = await generateLandingRecommendations(source, {provider: unavailable})
    expect(result.mode).toBe('local')
    expect(result.jobs.map(job => job.jdText).join('\n')).toContain(term)
    expect(result.jobs[1].title).toContain(adjacent)
    expect(new Set(result.jobs.map(job => job.title)).size).toBe(3)
    expect(result.jobs[2].title).not.toBe(result.jobs[0].title)
    expect(result.jobs.every(job => job.supportingEvidenceIds.length > 0)).toBe(true)
  })

  test('长材料采样覆盖开头、中部和最后的技能，排除纯联系方式', async () => {
    const source = Array.from({length: 90}, (_, i) => '参与第' + i + '期项目并整理专题材料。').join('\n') + '\n邮箱：private@example.org\n最后使用气相色谱仪完成样品检测。'
    let captured = ''
    const result = await generateLandingRecommendations(source, {provider: {complete: async request => {
      captured = request.messages[1].content
      return reply({})
    }}})
    expect(result.mode).toBe('local')
    const evidence = JSON.parse(captured).evidence as Array<{text: string}>
    expect(evidence.length).toBe(22)
    expect(evidence[0].text).toContain('第0期')
    expect(evidence.some(row => /第4\d期/u.test(row.text))).toBe(true)
    expect(evidence.at(-1)?.text).toContain('气相色谱仪')
    expect(captured).not.toContain('example.org')
  })

  test('模型离线时不将缺少的能力或尚在计划中的学习方向标为技能', async () => {
    const source = '参与设备巡检，没有 Java 开发经验。希望学习 Python。使用数控机床，整理操作说明。'
    const result = await generateLandingRecommendations(source, {provider: unavailable})
    const published = JSON.stringify(result.jobs)
    expect(published).toContain('数控机床')
    expect(published).not.toContain('Java')
    expect(published).not.toContain('Python')
  })

  test('只有联系方式时不会调用模型或生成虚构岗位', async () => {
    let calls = 0
    await expect(generateLandingRecommendations('# 简历\n姓名：王某\n邮箱：a@example.org\n手机号：13800000000', {provider: {complete: async () => {
      calls++
      return reply({})
    }}})).rejects.toMatchObject({code: 'RESUME_EVIDENCE_INSUFFICIENT'})
    expect(calls).toBe(0)
  })
})
