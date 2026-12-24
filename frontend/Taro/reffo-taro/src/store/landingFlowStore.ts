import {create} from 'zustand'

export type LandingRecommendationStatus = 'idle' | 'loading' | 'ready' | 'failed'

export interface LandingJobOption {
  id: string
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
  recommendation_option_token: string
}

export interface LandingJobDraft {
  parseId?: string
  id?: string
  source?: 'preset' | 'dynamic'
  recommendationOptionToken?: string
  content: string
  companyName: string
  positionName: string
  baseLocation: string
}

export interface LandingResumeSelection {
  parseId?: string
  source: 'preset' | 'upload'
  id: string
  title: string
  markdown: string
  fileName?: string
}

interface LandingFlowState {
  source: 'landing' | null
  selectedJob: LandingJobDraft | null
  selectedResume: LandingResumeSelection | null
  recommendedJobs: LandingJobOption[]
  recommendationStatus: LandingRecommendationStatus
  recommendationError: string | null
  startJobDescription: (job: LandingJobDraft) => void
  selectResume: (resume: LandingResumeSelection) => void
  setRecommendationLoading: () => void
  setRecommendations: (jobs: LandingJobOption[]) => void
  setRecommendationError: (message: string) => void
  clearResume: () => void
  clear: () => void
}

export const useLandingFlowStore = create<LandingFlowState>(set => ({
  source: null,
  selectedJob: null,
  selectedResume: null,
  recommendedJobs: [],
  recommendationStatus: 'idle',
  recommendationError: null,
  startJobDescription: selectedJob => set({
    source: 'landing',
    selectedJob,
  }),
  selectResume: selectedResume => set(state => ({
    source: 'landing',
    selectedResume,
    selectedJob: state.selectedJob,
    recommendedJobs: [],
    recommendationStatus: selectedResume.source === 'upload' ? 'loading' : 'idle',
    recommendationError: null,
  })),
  setRecommendationLoading: () => set({recommendationStatus: 'loading', recommendationError: null}),
  setRecommendations: recommendedJobs => set({
    recommendedJobs,
    recommendationStatus: 'ready',
    recommendationError: null,
  }),
  setRecommendationError: recommendationError => set({
    recommendationStatus: 'failed',
    recommendationError,
  }),
  clearResume: () => set({
    selectedResume: null,
    selectedJob: null,
    recommendedJobs: [],
    recommendationStatus: 'idle',
    recommendationError: null,
  }),
  clear: () => set({
    source: null,
    selectedJob: null,
    selectedResume: null,
    recommendedJobs: [],
    recommendationStatus: 'idle',
    recommendationError: null,
  }),
}))
