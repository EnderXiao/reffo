import {expect, test} from 'bun:test'
import {admittedJobRequirementSpans, isJobRequirementText, projectJobAnalysis, selectAnalysisGaps} from '@/shared/job-analysis'
import {canonicalizeSourceDocument} from '@/v5/canonical-source'
import {buildJobRequirementBundle} from '@/v5/evidence'
import {recoverJobExtractionFromSource} from '@/v5/targeting/job-source-recovery'
import {calculateV5MatchScore} from '@/v5/match-score'
import {projectLegacyMatch} from '@/v5/targeting/fit'
import {deriveRequirementSemantics, importanceForSemantics} from '@/v5/targeting/requirement-semantics'
import {createTargetingFixture} from './targeting-fixtures'

test('normal extraction and source recovery admit real duties and discard platform copy in mixed blocks', () => {
  const document = canonicalizeSourceDocument('产品经理\n负责用户研究；扫码查看职位详情找工作，BOSS直聘直接谈！\nBOSS ZHIPIN\n工作地点：长沙\n必须接受长沙驻场\n薪资：15-30K', 'quality-jd').canonicalDocument
  const recovered = recoverJobExtractionFromSource(document)
  expect(recovered.requirementCandidates.map(item => item.verbatimText)).toEqual(['负责用户研究；', '必须接受长沙驻场'])
  const source = document.blocks.find(block => block.text === 'BOSS ZHIPIN')!
  const noisy = {...recovered, requirementCandidates: [...recovered.requirementCandidates, {
    ...recovered.requirementCandidates[0]!, requirementLocalId: 'platform', sourceBlockId: source.sourceBlockId,
    blockRelativeSpan: {start: 0, end: source.text.length}, verbatimText: source.text, normalizedRequirement: source.text,
  }], unmappedFragments: recovered.unmappedFragments.filter(item => item.sourceBlockId !== source.sourceBlockId)}
  for (const [candidate, options] of [[recovered, {sourceRecovery: true}], [noisy, undefined]] as const) {
    const bundle = buildJobRequirementBundle(document, candidate, options)
    expect(bundle.requirementAtoms.map(item => item.verbatimText)).toEqual(['负责用户研究；', '必须接受长沙驻场'])
    for (const item of bundle.requirementAtoms) expect(document.blocks.map(block => block.text).join('\n').slice(item.sourceSpan.start, item.sourceSpan.end)).toBe(item.verbatimText)
  }
})

test('company and city metadata do not imply a candidate qualification, explicit conditions survive', () => {
  const basic = {company: '蜜獾信息', location: '长沙', title: '产品经理'}
  for (const text of ['蜜獾信息', '长沙', 'BOSS ZHIPIN', '扫码投递简历', 'Salary: 20K', '15-30K·13薪', '15K', '工作地：长沙',
    '睿能艾特正在招聘', '岗位描述附件：微信图片_20261109134537.jpg（969 Kb）']) expect(isJobRequirementText(text, basic)).toBe(false)
  for (const text of ['具有美国客户项目产品经理经验', '可接受长沙驻场', '负责BOSS直聘平台商业化产品设计', '本科以上学历']) expect(isJobRequirementText(text, basic)).toBe(true)
})

test('recovery separates qualifications from location and salary while keeping exact source offsets', () => {
  const text = '长沙/10-15K/3-5年/本科'
  expect(admittedJobRequirementSpans(text, {location: '长沙'})).toEqual([
    {text: '3-5年', start: 10, end: 14, category: 'experience'},
    {text: '本科', start: 15, end: 17, category: 'education'},
  ])
  const document = canonicalizeSourceDocument(`产品经理\n${text}\n工作地：长沙\n睿能艾特正在招聘\n负责产品设计；BOSS ZHIPIN\n岗位描述附件：微信图片.jpg（969 Kb）`, 'summary-recovery').canonicalDocument
  const recovered = recoverJobExtractionFromSource(document, {basicInfo: {location: '长沙'}, basicInfoSourceBlockIds: ['B0002']})
  const bundle = buildJobRequirementBundle(document, recovered, {sourceRecovery: true})
  expect(bundle.requirementAtoms.map(item => item.verbatimText)).toEqual(['3-5年', '本科', '负责产品设计；'])
  expect(bundle.requirementAtoms.map(item => item.category)).toEqual(['experience', 'education', 'other'])
  expect(bundle.requirementAtoms.every(item => document.blocks.map(block => block.text).join('\n').slice(item.sourceSpan.start, item.sourceSpan.end) === item.verbatimText)).toBe(true)
  const mixed = admittedJobRequirementSpans('负责产品设计；BOSS ZHIPIN')
  expect(mixed).toEqual([{text: '负责产品设计；', start: 0, end: 7}])
})

test('noise does not change the score denominator, real unknown conditions still do', () => {
  const f = createTargetingFixture()
  const match = projectLegacyMatch(f.fit, f.targets, f.resume, f.job)
  const before = calculateV5MatchScore({...f, match})
  const template = f.job.requirementAtoms[0]!
  f.job.requirementAtoms.push({...template, requirementId: 'noise', verbatimText: 'BOSS ZHIPIN', normalizedRequirement: 'BOSS ZHIPIN'})
  expect(calculateV5MatchScore({...f, match})).toEqual(before)
  f.job.requirementAtoms = [{...template, requirementId: 'unknown', verbatimText: '熟悉用户增长', normalizedRequirement: '熟悉用户增长'}]
  expect(calculateV5MatchScore({...f, match})).toMatchObject({score: null, metadata: {status: 'insufficient_evidence'}})
  f.job.requirementAtoms = [{...template, verbatimText: 'BOSS ZHIPIN'}]
  expect(calculateV5MatchScore({...f, match})).toMatchObject({score: null, metadata: {status: 'insufficient_job'}})
  f.job.requirementAtoms = [template]
  f.resume.evidenceAtoms = []
  expect(calculateV5MatchScore({...f, match})).toMatchObject({score: null, metadata: {status: 'insufficient_resume'}})
})

test('history presentation removes advertisements, vague judgments and repeated requirements without changing source', () => {
  const gap = {id: 'research', weakness: '用户访谈结论尚缺具体发现', jd_requirement: '负责用户研究', priority: 'high' as const,
    suggestion: '补充访谈发现与需求取舍依据'}
  const matching = {weakness_details: [gap, {...gap, id: 'duplicate'}, {...gap, id: 'platform', jd_requirement: 'BOSS ZHIPIN'},
    {...gap, id: 'vague', weakness: '与候选人条件的对应关系', jd_requirement: '推进客户协作'}],
    weaknesses: ['原始条目'], optimization_strategy_details: [{related_gap_ids: ['platform'], strategy_point: '补充平台相关经历'},
      {related_gap_ids: ['research'], strategy_point: gap.suggestion}]}
  const original = structuredClone(matching)
  expect(selectAnalysisGaps(matching.weakness_details)).toEqual([gap])
  const result = projectJobAnalysis(matching)
  expect(result.weakness_details).toEqual([gap])
  expect(result.optimization_strategy_details).toEqual([matching.optimization_strategy_details[1]!])
  expect(matching).toEqual(original)
})

test('necessary qualifications remain visible when an old result has only a generic judgment', () => {
  const result = selectAnalysisGaps([{id: 'hard', weakness: '与候选人条件的对应关系', jd_requirement: '必须持有有效执业证书', is_required: true}])
  expect(result).toMatchObject([{id: 'hard', weakness: '需核对必须持有有效执业证书'}])
})

test.each(['最佳', '更佳', '为佳', '最好'])('internship availability marked %s remains a preference and never consumes full-time tenure', wording => {
  const f = createTargetingFixture()
  const quote = `能实习1年以上${wording}`
  const document = canonicalizeSourceDocument(`岗位要求\n${quote}`, 'internship-availability').canonicalDocument
  const candidate = {...f.candidate.requirementCandidates[0]!, verbatimText: quote, normalizedRequirement: quote,
    sourceBlockId: document.blocks[1]!.sourceBlockId, category: 'schedule' as const, importance: 'must_have' as const}
  const semantics = deriveRequirementSemantics(document, candidate)
  expect(semantics).toMatchObject({condition: 'preferred', minimumYears: null, preferredRange: null})
  expect(importanceForSemantics(semantics, 'must_have')).toBe('nice_to_have')
  const requirement = {...f.job.requirementAtoms[0]!, verbatimText: quote, normalizedRequirement: quote, category: 'schedule' as const,
    semantics: {...semantics, minimumYears: 1}, importance: 'nice_to_have' as const}
  f.job.requirementAtoms = [requirement]
  const match = projectLegacyMatch(f.fit, f.targets, f.resume, f.job)
  expect(JSON.stringify(match.judgmentBundle)).not.toContain('全职')
})
