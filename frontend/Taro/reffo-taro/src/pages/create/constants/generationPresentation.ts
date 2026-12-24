export const GENERATION_PRESENTATION_PHASES = ['resume_analysis', 'job_analysis', 'matching'] as const

export type GenerationPresentationPhase = typeof GENERATION_PRESENTATION_PHASES[number]
