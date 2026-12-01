import { expect, test } from 'bun:test'
import { cleanEditorialFormatting, hasEditorialSourceText, inspectEditorialText } from '@/v5/composition/source-display'
import { buildEvidencePlanningCatalog } from '@/v5/evidence-routing'
import { createV5ResultFixture } from '@/v5/tests/fixtures'
import { buildWritingFact, inspectSupportedWriting } from '@/v5/writing/facts'
import { routeSourceInformation } from '@/v5/writing/information-routing'

const statusSentence = '设计订单“待确认”状态的流转规则'

function withSource(text: string) {
  const resume = createV5ResultFixture().resumeEvidenceBundle
  const atom = resume.evidenceAtoms.find(item => item.claimType === 'deliverable')!
  atom.verbatimText = text
  atom.normalizedClaim = text
  atom.sourceActionVerb = '设计'
  atom.riskFlags = []
  atom.sourceSpan.end = atom.sourceSpan.start + text.length
  return {resume, atom}
}

test('a cited operational status survives evidence routing, fact selection and claim checks', () => {
  const {resume, atom} = withSource(statusSentence)
  expect(hasEditorialSourceText(statusSentence)).toBe(false)
  expect(buildEvidencePlanningCatalog(resume).assessments.get(atom.evidenceId)?.allowedUses).toContain('business_anchor')
  expect(buildWritingFact(atom)?.text).toBe(statusSentence)
  const routed = routeSourceInformation({atoms: [atom]})
  expect(routed.uncertainEvidenceIds).toEqual([])
  expect(routed.admittedTextByEvidence.get(atom.evidenceId)).toBe(statusSentence)
  expect(inspectSupportedWriting(statusSentence + '。', [atom], 'experience.scope.bullets[0]')).toEqual([])
  for (const candidate of [statusSentence.replace('订单', '合同'), statusSentence.replace('设计', '实现')]) {
    expect(inspectEditorialText(candidate, [statusSentence])[0]?.ruleId).toBe('EDITORIAL_QUALIFICATION')
  }
  expect(inspectEditorialText(statusSentence, [statusSentence.replace('设计', '未参与设计')])).toHaveLength(1)
  expect(inspectEditorialText(statusSentence)).toHaveLength(1)
  const instrument = '配置仪器校准单「待确认」状态的提醒策略'
  expect(inspectEditorialText(instrument, [instrument])).toEqual([])
  expect(hasEditorialSourceText('设计项目收益口径“待确认”状态的流转规则')).toBe(true)
})

test('a business status and an unresolved outcome in one source take different routes', () => {
  const qualification = '项目收益口径待确认'
  const {atom} = withSource(statusSentence + '；' + qualification + '。')
  const routed = routeSourceInformation({atoms: [atom]})
  expect(routed.admittedTextByEvidence.get(atom.evidenceId)).toBe(statusSentence + '。')
  expect(routed.uncertainEvidenceIds).toContain(atom.evidenceId)
  expect(inspectEditorialText(qualification, [atom.verbatimText]).map(match => match.ruleId)).toEqual(['EDITORIAL_QUALIFICATION'])
  expect(buildWritingFact(atom)).toBeNull()
})

test('isolated editorial wrappers are removed without changing the fact or erasing material qualifications', () => {
  const source = '仅参与了规格梳理，尚未上线。'
  for (const note of ['（投递前请核实表述）', '【编辑提示：投递前请核对排版】', '(投递前请检查格式)']) {
    const text = source + note
    expect(inspectEditorialText(text).map(match => text.slice(match.start, match.end)))
      .toEqual(note.includes('编辑提示') ? ['编辑提示：', '投递前'] : ['投递前'])
    expect(cleanEditorialFormatting(text)).toBe(source)
    const {atom} = withSource(text)
    expect(buildWritingFact(atom)?.text).toBe(source)
    expect(atom.verbatimText).toBe(text)
    expect(cleanEditorialFormatting(note)).toBe(note)
  }
  expect(cleanEditorialFormatting('参与设计；编辑备注：请检查格式；尚未上线。')).toBe('参与设计；尚未上线。')
  expect(cleanEditorialFormatting('参与设计；投递前请核对措辞。')).toBe('参与设计。')
  expect(cleanEditorialFormatting('参与设计；编辑备注：请检查格式与收益。')).toBe('参与设计；编辑备注：请检查格式与收益。')
  expect(cleanEditorialFormatting('测试弹窗“请勾选；投递前请核对措辞；继续”，保持确认状态。'))
    .toBe('测试弹窗“请勾选；投递前请核对措辞；继续”，保持确认状态。')
  for (const note of ['（投递前请核实表述，收益尚未核实）', '（待确认）', '（source_qualified）', '（编辑提示：该成果仅获批准）']) {
    expect(cleanEditorialFormatting(source + note)).toBe(source + note)
  }
})

test('internal fields, evidence grades and manual verification produce stable distinct rule IDs', () => {
  const {atom} = withSource('梳理付款流程。')
  const text = '梳理付款流程，经本人确认。source_supported，证据等级：A。'
  const issues = inspectSupportedWriting(text, [atom], 'project.scope.bullets[0]')
  expect(issues.filter(issue => issue.code === 'WRITER_EDITORIAL_LEAK').map(issue => issue.subcode))
    .toEqual(['EDITORIAL_VERIFICATION', 'EDITORIAL_INTERNAL_FIELD', 'EDITORIAL_RATING'])
  expect(cleanEditorialFormatting(text)).toBe(text)
})

test.each([
  '编程语言 Python | C | Java | SQL',
  '编程语言：Python｜C｜Java｜SQL',
  'C | C++ | Java | SQL',
  'C｜Python',
  '使用 Python | C | Java 开发。',
  'Company A | Product Manager',
  '业务线 A | 业务线 B | 业务线 C',
])('ordinary pipe-separated content survives evidence selection and writing checks: %s', text => {
  const {atom} = withSource(text)
  atom.claimType = 'skill'
  expect(hasEditorialSourceText(text)).toBe(false)
  expect(buildWritingFact(atom)?.text).toBe(text)
  expect(inspectSupportedWriting(text, [atom], 'skills[0]')).toEqual([])
})

test.each([
  'A | 已核实',
  'B｜只有本人自述',
  'C丨研究阶段',
  '参与规格梳理； C | 尚未推广',
  '参与规格梳理。\n- C | 研究阶段',
  '参与规格梳理（证据等级：C）',
  '材料自述等级：C | Python | Java',
])('actual editor ratings continue to block in source and generated text: %s', text => {
  const {atom} = withSource(text)
  atom.claimType = 'skill'
  expect(hasEditorialSourceText(text)).toBe(true)
  expect(buildWritingFact(atom)).toBeNull()
  expect(inspectSupportedWriting(text, [atom], 'skills[0]').map(issue => issue.subcode)).toContain('EDITORIAL_RATING')
})
