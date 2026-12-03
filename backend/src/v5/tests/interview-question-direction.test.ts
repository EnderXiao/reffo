import { expect, test } from 'bun:test'
import { isInterviewerQuestion } from '@/v5/interview-question-direction'

test.each([
  '你有论文发表记录。请说明你在这些工作中的具体贡献与作者位次。',
  '在道路危险源定位项目中，您当时如何决定哪些变量固定？',
  '请介绍一下您简历中提到的工作。',
  'What was your specific contribution to the research?',
  'Can you walk me through a time when you led an experiment?',
])('detects a candidate-directed question: %s', question => {
  expect(isInterviewerQuestion(question)).toBe(true)
})

test.each([
  '贵团队评估视觉生成方案能否上线时，通常如何权衡生成效果、推理延迟和部署成本？',
  '团队会如何衡量这个岗位在前三个月的成功表现？',
  '能否请您分享您在团队推进这个方向时遇到的挑战？',
  '我有视觉评测经验，贵团队目前最希望这个岗位解决哪些评测问题？',
  'How does your team decide which models are ready for production?',
  'Could you share an example of how your team works with product and infrastructure?',
])('preserves a question the candidate can ask the interviewer: %s', question => {
  expect(isInterviewerQuestion(question)).toBe(false)
})
