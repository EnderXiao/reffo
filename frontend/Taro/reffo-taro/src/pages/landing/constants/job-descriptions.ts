import presets from '../config/presets.json'

export interface LandingJobDescription {
  id: string
  direction?: 'direct_match' | 'horizontal_transfer' | 'cross_industry_transfer'
  industry?: string
  cardStyleId?: 'software' | 'product' | 'data'
  recommendation_option_token?: string
  recommendationReason?: string
  skillGaps?: string[]
  title: string
  company: string
  location: string
  experience: string
  salary?: string
  summary: string
  responsibilities: string[]
  requirements?: string[]
  bonus?: string
  cardSummary?: string
  keywords?: string[]
  accent: string
}

// Keep page code dependent on a stable data contract. Content can later come from a config API.
export const LANDING_PRESET_JOB_DESCRIPTIONS_BY_RESUME = presets.presetJobsByResume as Record<string, LandingJobDescription[]>

export function getLandingPresetJobDescriptions(resumeId: string) {
  return LANDING_PRESET_JOB_DESCRIPTIONS_BY_RESUME[resumeId] ?? []
}

export function getLandingPresetJobDescription(resumeId: string, jobId?: string) {
  return getLandingPresetJobDescriptions(resumeId).find(job => job.id === jobId) ?? null
}

export const LANDING_PRESET_JOB_DESCRIPTIONS = Object.values(LANDING_PRESET_JOB_DESCRIPTIONS_BY_RESUME).flat()
export const LANDING_JOB_DESCRIPTIONS = [
  ...(presets.jobDescriptions as LandingJobDescription[]),
  ...LANDING_PRESET_JOB_DESCRIPTIONS,
]
export const LANDING_ONBOARDING_JOB_DESCRIPTIONS = getLandingPresetJobDescriptions('landing-resume-engineer')

export function formatLandingJobDescription(job: LandingJobDescription) {
  return [
    `岗位名称：${job.title}`,
    `公司：${job.company}`,
    `地点：${job.location}`,
    `经验要求：${job.experience}`,
    '',
    `岗位目标：${job.summary}`,
    '',
    '岗位职责：',
    ...job.responsibilities.map(item => `- ${item}`),
    ...(job.requirements?.length ? ['', '基本要求：', ...job.requirements.map(item => `- ${item}`)] : []),
    ...(job.bonus ? ['', `加分项：${job.bonus}`] : []),
  ].join('\n')
}
