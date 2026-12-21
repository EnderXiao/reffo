import { describe, expect, test } from 'bun:test'
import presets from './landing-presets.json'
import frontendPresets from '../../../frontend/Taro/reffo-taro/src/pages/landing/config/presets.json'
import { isLandingPresetJobId, resolveLandingPresetJob } from './landing-presets'

const legacyPresetJobIds = ['software', 'data', 'operations', 'product']
const expectedLandingPresetJobIds = [
  'engineer-software',
  'engineer-testing',
  'education-implementation',
  'data-analyst',
  'data-product-ops',
  'logistics-data-analyst',
  'user-ops',
  'customer-success-ops',
  'tourism-events-ops',
]
const expectedJobsByResume = {
  'landing-resume-engineer': ['engineer-software', 'engineer-testing', 'education-implementation'],
  'landing-resume-data': ['data-analyst', 'data-product-ops', 'logistics-data-analyst'],
  'landing-resume-writing': ['user-ops', 'customer-success-ops', 'tourism-events-ops'],
}
const frontendLandingJobs = Object.values(frontendPresets.presetJobsByResume).flat()

describe('Landing 预设岗位', () => {
  test('接受九个体验岗位 ID 并保留旧岗位 ID 兼容', () => {
    expect(Object.keys(presets).filter(id => !legacyPresetJobIds.includes(id)).sort()).toEqual([...expectedLandingPresetJobIds].sort())
    for (const id of Object.keys(presets)) {
      expect(isLandingPresetJobId(id)).toBe(true)
    }
    for (const id of ['design', 'custom', '', null, undefined, 1]) {
      expect(isLandingPresetJobId(id)).toBe(false)
      expect(resolveLandingPresetJob(id)).toBeNull()
    }
  })

  test('前后端九份体验岗位的 ID 和主要字段完全一致', () => {
    expect(frontendLandingJobs.map(job => job.id).sort()).toEqual([...expectedLandingPresetJobIds].sort())
    expect(Object.fromEntries(Object.entries(frontendPresets.presetJobsByResume).map(([resumeId, jobs]) => [resumeId, jobs.map(job => job.id)])))
      .toEqual(expectedJobsByResume)

    for (const frontendJob of frontendLandingJobs) {
      const backendJob = presets[frontendJob.id as keyof typeof presets]
      expect({
        title: backendJob.title,
        company: backendJob.company,
        location: backendJob.location,
        summary: backendJob.summary,
        responsibilities: backendJob.responsibilities,
        requirements: backendJob.requirements,
        bonus: backendJob.bonus,
      }).toEqual({
        title: frontendJob.title,
        company: frontendJob.company,
        location: frontendJob.location,
        summary: frontendJob.summary,
        responsibilities: frontendJob.responsibilities,
        requirements: frontendJob.requirements,
        bonus: frontendJob.bonus,
      })
    }
  })

  test('预设岗位保留目标、职责、基本要求与加分项', () => {
    for (const id of Object.keys(presets) as Array<keyof typeof presets>) {
      const job = presets[id]
      const content = resolveLandingPresetJob(id)!
      expect(content).toContain(`岗位名称：${job.title}`)
      expect(content).toContain(`公司：${job.company}`)
      expect(content).toContain(`地点：${job.location}`)
      expect(content).toContain(`经验要求：${job.experience}`)
      expect(content).toContain(`岗位目标：${job.summary}`)
      expect(job.responsibilities).toHaveLength(3)
      expect(job.requirements).toHaveLength(3)
      for (const line of [...job.responsibilities, ...job.requirements]) {
        expect(content).toContain(`- ${line}`)
      }
      expect(content).toContain(`\n基本要求：\n`)
      expect(content).toEndWith(`\n加分项：${job.bonus}`)
      expect(content).not.toContain('薪资')
      expect(content).not.toContain('卡片短文案')
    }
  })

  test('独立产品交付经验保留为加分项而非基本要求', () => {
    const content = resolveLandingPresetJob('product')!
    const requirements = content.split('\n基本要求：\n')[1].split('\n加分项：')[0]
    expect(requirements).not.toContain('独立完成')
    expect(content.split('\n加分项：')[1]).toBe('有独立完成的小功能需求、原型或上线案例。仅有分析和运营经历也可讨论，但应说明尚需补足的产品交付能力。')
    expect(content).not.toContain('J4 不作为')
  })
})
