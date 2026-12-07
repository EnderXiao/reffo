import React from 'react'
import {act, fireEvent, render, screen} from '@testing-library/react'
import LandingPage from '../index'
import {useAuthStore} from '@/store/authStore'
import {useHistoryStore} from '@/store/historyStore'
import {useLandingFlowStore} from '@/store/landingFlowStore'
import type {LandingJobOption} from '@/store/landingFlowStore'
import {resumeWorkspaceActions} from '@/store/resumeWorkspaceStore'
import {useSourceResumeStore} from '@/store/sourceResumeStore'
import {feedback} from '@/utils/feedback'
import {navigation} from '@/utils/navigation'
import {setJSON, storage} from '@/utils/storage'
import {pickAndParseResumeFile} from '@/utils/resume-file-upload'
import {routePaths} from '@/shared/routing'
import {formatLandingJobDescription, getLandingPresetJobDescriptions} from '../constants/job-descriptions'
import {resumeApi} from '@/services/resume'

jest.mock('@/store/authStore', () => ({
  useAuthStore: {
    getState: jest.fn(),
  },
}))

jest.mock('@/store/historyStore', () => ({
  useHistoryStore: {
    getState: jest.fn(),
  },
}))

jest.mock('@/store/resumeWorkspaceStore', () => ({
  resumeWorkspaceActions: {
    setSourceResume: jest.fn(),
  },
}))

jest.mock('@/store/sourceResumeStore', () => ({
  useSourceResumeStore: {
    getState: jest.fn(),
  },
}))

jest.mock('@/utils/navigation', () => ({
  navigation: {
    reLaunch: jest.fn(),
  },
}))

jest.mock('@/utils/storage', () => ({
  getJSON: jest.fn(),
  setJSON: jest.fn(),
  storage: {
    getItem: jest.fn(),
    setItem: jest.fn(),
    removeItem: jest.fn(),
  },
}))

jest.mock('@/utils/feedback', () => ({
  feedback: {
    success: jest.fn(),
    error: jest.fn(),
  modal: jest.fn(),
  },
}))

jest.mock('@/utils/resume-file-upload', () => ({
  formatResumeFileSize: (size: number) => `${Math.max(1, Math.round(size / 1024))} Kb`,
  isResumeFileUploadCancelled: (error: unknown) => /cancel|取消/i.test(String(error || '')),
  pickAndParseResumeFile: jest.fn(),
}))

jest.mock('@/services/resume', () => ({
  resumeApi: {
    analyzeResume: jest.fn(),
    recommendLandingJobs: jest.fn(),
  },
}))

jest.mock('@/pages/create/utils/jobDescriptionAttachment', () => ({
  getJobDescriptionFileValidationMessage: jest.fn(() => null),
  parseJobDescriptionAttachment: jest.fn(),
  pickJobDescriptionFile: jest.fn(),
}))

jest.mock('@/components/business/HomeCardDeck/HomeScoreCard.h5', () => ({
  __esModule: true,
  default: ({card, onClick, uploadFile, uploadStatus, onUploadRemove}: {
    card?: {
      company?: string
      role?: string
      location?: string
      queueCardKind?: 'resume' | 'upload'
      resumeProfile?: {name?: string; tags?: string[]}
    }
    onClick?: () => void
    uploadStatus?: 'idle' | 'uploading' | 'success' | 'error'
    uploadFile?: {name: string; sizeLabel: string} | null
    onUploadRemove?: () => void
  }) => (
    <div className='mock-home-score-card' onClick={onClick}>
      <span>{card?.company}</span>
      <span>{card?.role}</span>
      <span>{card?.location}</span>
      {card?.resumeProfile?.name ?? card?.role}
      {card?.resumeProfile?.tags?.join('')}
      {card?.resumeProfile ? <div className='reffo-home-card__queue-face--resume-back' /> : null}
      {card?.queueCardKind === 'upload' ? (
        <div className='reffo-home-card__upload-back'>
          {uploadStatus === 'success' && uploadFile ? (
            <div className='reffo-home-card__upload-complete'>
              <div className='reffo-home-card__upload-complete-icon' />
              <span>{uploadFile.name}</span>
              <span>{uploadFile.sizeLabel}</span>
              <button
                type='button'
                aria-label='删除已上传简历'
                onClick={event => {
                  event.stopPropagation()
                  onUploadRemove?.()
                }}
              >
                删除
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  ),
}))

const mockUseAuthStoreGetState = useAuthStore.getState as jest.Mock
const mockUseHistoryStoreGetState = useHistoryStore.getState as jest.Mock
const mockSetSourceResume = resumeWorkspaceActions.setSourceResume as jest.Mock
const mockUseSourceResumeStoreGetState = useSourceResumeStore.getState as jest.Mock
const mockFeedbackSuccess = feedback.success as jest.Mock
const mockFeedbackError = feedback.error as jest.Mock
const mockFeedbackModal = feedback.modal as jest.Mock
const mockPickAndParseResumeFile = pickAndParseResumeFile as jest.Mock
const mockReLaunch = navigation.reLaunch as jest.Mock
const mockStorageGetItem = storage.getItem as jest.Mock
const mockStorageSetItem = storage.setItem as jest.Mock
const mockSetJSON = setJSON as jest.Mock
const mockAnalyzeResume = resumeApi.analyzeResume as jest.Mock
const mockRecommendLandingJobs = resumeApi.recommendLandingJobs as jest.Mock

const mockRecommendedJobs: LandingJobOption[] = [
  {
    id: 'dynamic-direct', title: '直接匹配岗位', company: '示例公司', location: '上海',
    experience: '1–3 年', summary: '直接使用现有经验', responsibilities: ['完成相关工作'],
    accent: '#f4bf16', recommendation_option_token: 'direct-option-token',
  },
  {
    id: 'dynamic-horizontal', title: '横向迁移岗位', company: '示例公司', location: '上海',
    experience: '1–3 年', summary: '迁移已有技能', responsibilities: ['完成协作工作'],
    accent: '#25a88a', recommendation_option_token: 'horizontal-option-token',
  },
  {
    id: 'dynamic-cross-industry', title: '跨行业岗位', company: '示例公司', location: '上海',
    experience: '1–3 年', summary: '探索跨行业机会', responsibilities: ['完成支持工作'],
    accent: '#ad63ee', recommendation_option_token: 'cross-option-token',
  },
]

async function enterQueueStep(container: HTMLElement) {
  await act(async () => {
    await Promise.resolve()
  })

  await act(async () => {
    jest.advanceTimersByTime(880)
    await Promise.resolve()
  })

  for (let index = 0; index < 2; index += 1) {
    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 80, clientY: 620}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 168, clientY: 626}],
      })
      await Promise.resolve()
    })
  }

  await act(async () => {
    jest.advanceTimersByTime(980)
    await Promise.resolve()
  })
}

async function selectUploadQueueCard(container: HTMLElement) {
  await enterQueueStep(container)
  await swipeSelectedCardDown(container)

  await act(async () => {
    jest.advanceTimersByTime(700)
    await Promise.resolve()
  })
}

async function selectPresetQueueCard(container: HTMLElement) {
  await enterQueueStep(container)

  await act(async () => {
    fireEvent.click(container.querySelector('[data-queue-card-index="2"]') as HTMLElement)
    jest.advanceTimersByTime(100)
    await Promise.resolve()
  })
}

async function swipeSelectedCardDown(container: HTMLElement) {
  await act(async () => {
    fireEvent.touchStart(container.firstElementChild as Element, {
      touches: [{clientX: 198, clientY: 438}],
    })
    fireEvent.touchEnd(container.firstElementChild as Element, {
      changedTouches: [{clientX: 200, clientY: 508}],
    })
    await Promise.resolve()
  })
}

describe('启动封页', () => {
  const restoreSession = jest.fn()
  const loadHistories = jest.fn()
  const loadHistorySummaries = jest.fn()
  const loadHistory = jest.fn()
  const loadLatestSourceResume = jest.fn()
  const loadLatestSourceSummary = jest.fn()
  beforeEach(() => {
    jest.clearAllMocks()
    mockFeedbackModal.mockImplementation((options: {onConfirm?: () => void}) => options.onConfirm?.())
    jest.useFakeTimers()
    useLandingFlowStore.getState().clear()
    window.history.pushState({}, '', '/')

    restoreSession.mockResolvedValue(null)
    loadHistories.mockResolvedValue(undefined)
    loadHistorySummaries.mockResolvedValue(undefined)
    loadHistory.mockResolvedValue(null)
    loadLatestSourceResume.mockResolvedValue(undefined)
    loadLatestSourceSummary.mockResolvedValue(undefined)
    mockSetSourceResume.mockReset()
    mockReLaunch.mockResolvedValue(undefined)
    mockStorageGetItem.mockResolvedValue('1')
    mockStorageSetItem.mockResolvedValue(undefined)
    mockSetJSON.mockResolvedValue(undefined)
    mockAnalyzeResume.mockReset()
    mockRecommendLandingJobs.mockReset().mockResolvedValue({
      recommendation_id: 'recommendation-1',
      expires_at: '2026-12-02T00:30:00.000Z',
      jobs: mockRecommendedJobs,
    })

    mockUseAuthStoreGetState.mockReturnValue({restoreSession})
    mockUseHistoryStoreGetState.mockReturnValue({
      loadHistories,
      loadHistorySummaries,
      loadHistory,
    })
    mockUseSourceResumeStoreGetState.mockReturnValue({
      loadLatestSourceResume,
      loadLatestSourceSummary,
    })
    mockPickAndParseResumeFile.mockResolvedValue(null)
  })

  afterEach(() => {
    window.history.pushState({}, '', '/')
    jest.useRealTimers()
  })

  test('已看过 landing 时预取首页数据后进入首页', async () => {
    render(<LandingPage />)

    await act(async () => {
      await Promise.resolve()
    })

    expect(restoreSession).toHaveBeenCalledTimes(1)
    expect(loadHistorySummaries).toHaveBeenCalledWith({skipIfLoaded: true})
    expect(loadLatestSourceSummary).toHaveBeenCalledWith({skipIfLoaded: true})
    expect(mockStorageGetItem).toHaveBeenCalledWith('reffo.landing.seen')
    expect(mockReLaunch).not.toHaveBeenCalled()

    await act(async () => {
      jest.advanceTimersByTime(879)
      await Promise.resolve()
    })

    expect(mockReLaunch).not.toHaveBeenCalled()

    await act(async () => {
      jest.advanceTimersByTime(1)
      await Promise.resolve()
    })

    expect(screen.getByRole('img').parentElement?.className).toContain('reffo-landing--leaving')

    await act(async () => {
      jest.advanceTimersByTime(240)
      await Promise.resolve()
    })

    expect(mockReLaunch).toHaveBeenCalledWith(routePaths.home)
  })

  test('未看过 landing 时预取后停留在第一步引导页', async () => {
    mockStorageGetItem.mockResolvedValue(null)

    render(<LandingPage />)

    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      jest.advanceTimersByTime(880)
      await Promise.resolve()
    })

    expect(screen.getByText('岗位')).not.toBeNull()
    expect(screen.getByText('简历')).not.toBeNull()
    expect(screen.getByText(/业务数据分析师/)).not.toBeNull()
    expect(screen.getByText(/初级前端工程师/)).not.toBeNull()
    expect(screen.getByText(/用户运营专员/)).not.toBeNull()
    expect(screen.getByText(/上海/)).not.toBeNull()
    expect(mockReLaunch).not.toHaveBeenCalled()
  })

  test('带 startLanding=true 时即使已看过也停留在第一步引导页', async () => {
    window.history.pushState({}, '', '/#/pages/landing/index?startLanding=true')

    render(<LandingPage />)

    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      jest.advanceTimersByTime(880)
      await Promise.resolve()
    })

    expect(screen.getByText('岗位')).not.toBeNull()
    expect(screen.getByText('简历')).not.toBeNull()
    expect(screen.getByText(/业务数据分析师/)).not.toBeNull()
    expect(screen.getByText(/初级前端工程师/)).not.toBeNull()
    expect(screen.getByText(/用户运营专员/)).not.toBeNull()
    expect(screen.getByText(/广州/)).not.toBeNull()
    expect(mockStorageGetItem).not.toHaveBeenCalled()
    expect(mockReLaunch).not.toHaveBeenCalled()
  })

  test('未看过 landing 时右滑进入第二步引导页', async () => {
    mockStorageGetItem.mockResolvedValue(null)

    const {container} = render(<LandingPage />)

    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      jest.advanceTimersByTime(880)
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 80, clientY: 620}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 168, clientY: 626}],
      })
      await Promise.resolve()
    })

    expect(screen.getByText('全新体验')).not.toBeNull()
    expect(screen.getByText('reffo会结合工作经历和目标岗位，重新组织简历重点，并准备针对性的面试建议。')).not.toBeNull()
    expect(screen.getByText('跳过')).not.toBeNull()
    expect(screen.getByText('进入教程')).not.toBeNull()
    expect(mockStorageSetItem).not.toHaveBeenCalled()
    expect(mockReLaunch).not.toHaveBeenCalled()
  })

  test('第二步右滑进入第三步引导页', async () => {
    mockStorageGetItem.mockResolvedValue(null)

    const {container} = render(<LandingPage />)

    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      jest.advanceTimersByTime(880)
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 80, clientY: 620}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 168, clientY: 626}],
      })
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 80, clientY: 620}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 168, clientY: 626}],
      })
      await Promise.resolve()
    })

    expect(screen.getByText('谁是')).not.toBeNull()
    expect(screen.getByText('求职者')).not.toBeNull()
    expect(screen.getByText('跳过教程')).not.toBeNull()
    expect(screen.getByText(/6 个月前端实习/)).not.toBeNull()
    expect(screen.getByText(/SQL 指标看板/)).not.toBeNull()
    expect(screen.getByText(/3 个用户社群/)).not.toBeNull()
    expect(mockStorageSetItem).not.toHaveBeenCalled()
    expect(mockReLaunch).not.toHaveBeenCalled()
  })

  test('第三步横向拖动队列后吸附并展开选中卡片', async () => {
    mockStorageGetItem.mockResolvedValue(null)

    const {container} = render(<LandingPage />)

    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      jest.advanceTimersByTime(880)
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 80, clientY: 620}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 168, clientY: 626}],
      })
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 80, clientY: 620}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 168, clientY: 626}],
      })
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 230, clientY: 520}],
      })
      fireEvent.touchMove(container.firstElementChild as Element, {
        touches: [{clientX: 82, clientY: 526}],
      })
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-manual')

    await act(async () => {
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 82, clientY: 526}],
      })
      await Promise.resolve()
    })

    await act(async () => {
      jest.advanceTimersByTime(1200)
      await Promise.resolve()
    })

    const selectedSourceCard = container.querySelector('[data-queue-offset="3"]')

    expect(selectedSourceCard?.className).toContain('reffo-landing-onboarding__card--queue-selected-source')
    expect(selectedSourceCard?.querySelector('.mock-home-score-card')).not.toBeNull()
    expect(container.querySelector('.reffo-landing-onboarding__selected')).toBeNull()
    expect(mockStorageSetItem).not.toHaveBeenCalled()
    expect(mockReLaunch).not.toHaveBeenCalled()
  })

  test('队列循环覆盖全部轨道位置且重复预设卡映射到原卡', async () => {
    mockStorageGetItem.mockResolvedValue(null)

    const {container} = render(<LandingPage />)
    await enterQueueStep(container)

    expect(container.querySelectorAll('[data-queue-card-index]')).toHaveLength(4)

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 230, clientY: 420}],
      })
      await Promise.resolve()
    })

    const queueCards = Array.from(container.querySelectorAll<HTMLElement>('[data-queue-card-index]'))
    const laneOffsets = () => Array.from(container.querySelectorAll<HTMLElement>('[data-queue-offset]'))
      .map(card => Number(card.dataset.queueOffset))
      .sort((left, right) => left - right)

    expect(queueCards).toHaveLength(8)
    expect(queueCards.map(card => Number(card.dataset.queueCardIndex))).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    expect(queueCards.map(card => Number(card.dataset.queueSourceIndex))).toEqual([0, 1, 2, 3, 0, 1, 2, 3])
    expect(queueCards.map(card => card.dataset.queueCardKind)).toEqual([
      'resume', 'resume', 'resume', 'upload',
      'resume', 'resume', 'resume', 'upload',
    ])
    expect(laneOffsets()).toEqual([0, 1, 2, 3, 4, 5, 6, 7])

    await act(async () => {
      fireEvent.touchMove(container.firstElementChild as Element, {
        touches: [{clientX: 82, clientY: 420}],
      })
      fireEvent.touchMove(container.firstElementChild as Element, {
        touches: [{clientX: -740, clientY: 420}],
      })
      await Promise.resolve()
    })

    expect(laneOffsets()).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  })

  test('循环中的重复简历卡仍选择对应的预设简历', async () => {
    mockStorageGetItem.mockResolvedValue(null)

    const {container} = render(<LandingPage />)
    await enterQueueStep(container)

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 196, clientY: 420}],
      })
      fireEvent.touchCancel(container.firstElementChild as Element)
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.click(container.querySelector('[data-queue-card-index="6"]') as HTMLElement)
      jest.advanceTimersByTime(100)
      await Promise.resolve()
    })

    expect(useLandingFlowStore.getState().selectedResume).toEqual(expect.objectContaining({
      source: 'preset',
      id: 'landing-resume-writing',
      title: '小陈的体验简历',
    }))
  })

  test('第三步下滑队列后吸附并展开选中卡片', async () => {
    mockStorageGetItem.mockResolvedValue(null)

    const {container} = render(<LandingPage />)

    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      jest.advanceTimersByTime(880)
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 80, clientY: 620}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 168, clientY: 626}],
      })
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 80, clientY: 620}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 168, clientY: 626}],
      })
      await Promise.resolve()
    })

    await act(async () => {
      jest.advanceTimersByTime(980)
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 196, clientY: 420}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 198, clientY: 492}],
      })
      jest.advanceTimersByTime(700)
      await Promise.resolve()
    })

    const selectedSourceCard = container.querySelector('[data-queue-offset="3"]')

    expect(selectedSourceCard?.className).toContain('reffo-landing-onboarding__card--queue-selected-source')
    expect(selectedSourceCard?.querySelector('.mock-home-score-card')).not.toBeNull()
    expect(screen.getByText('下滑查看详情')).not.toBeNull()
    expect(mockStorageSetItem).not.toHaveBeenCalled()
    expect(mockReLaunch).not.toHaveBeenCalled()
  })

  test('第三步选中卡片后再次拖动会先收回展开卡片', async () => {
    mockStorageGetItem.mockResolvedValue(null)

    const {container} = render(<LandingPage />)

    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      jest.advanceTimersByTime(880)
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 80, clientY: 620}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 168, clientY: 626}],
      })
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 80, clientY: 620}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 168, clientY: 626}],
      })
      await Promise.resolve()
    })

    await act(async () => {
      jest.advanceTimersByTime(980)
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 196, clientY: 420}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 198, clientY: 492}],
      })
      jest.advanceTimersByTime(700)
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 260, clientY: 520}],
      })
      fireEvent.touchMove(container.firstElementChild as Element, {
        touches: [{clientX: 178, clientY: 523}],
      })
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-dismissing')
    expect(container.querySelector('[data-queue-offset="3"]')?.className)
      .toContain('reffo-landing-onboarding__card--queue-selected-source')

    await act(async () => {
      jest.advanceTimersByTime(560)
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-manual')
    expect(container.querySelector('[data-queue-offset="3"]')?.className)
      .not.toContain('reffo-landing-onboarding__card--queue-selected-source')
    expect(mockStorageSetItem).not.toHaveBeenCalled()
    expect(mockReLaunch).not.toHaveBeenCalled()
  })

  test('第三步展开卡片回缩完成后继续滑动才驱动队列滚动', async () => {
    mockStorageGetItem.mockResolvedValue(null)

    const {container} = render(<LandingPage />)

    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      jest.advanceTimersByTime(880)
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 80, clientY: 620}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 168, clientY: 626}],
      })
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 80, clientY: 620}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 168, clientY: 626}],
      })
      await Promise.resolve()
    })

    await act(async () => {
      jest.advanceTimersByTime(980)
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 196, clientY: 420}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 198, clientY: 492}],
      })
      jest.advanceTimersByTime(700)
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 260, clientY: 520}],
      })
      fireEvent.touchMove(container.firstElementChild as Element, {
        touches: [{clientX: 178, clientY: 523}],
      })
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-dismissing')

    await act(async () => {
      jest.advanceTimersByTime(560)
      await Promise.resolve()
    })

    const sourceCard = container.querySelector<HTMLElement>('[data-queue-offset="3"]')
    const transformAfterDismiss = sourceCard?.style.transform

    await act(async () => {
      fireEvent.touchMove(container.firstElementChild as Element, {
        touches: [{clientX: 136, clientY: 524}],
      })
      await Promise.resolve()
    })

    expect(sourceCard?.style.transform).toBe(transformAfterDismiss)

    await act(async () => {
      fireEvent.touchMove(container.firstElementChild as Element, {
        touches: [{clientX: 68, clientY: 526}],
      })
      await Promise.resolve()
    })

    expect(sourceCard?.style.transform).not.toBe(transformAfterDismiss)
    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-manual')
    expect(mockStorageSetItem).not.toHaveBeenCalled()
    expect(mockReLaunch).not.toHaveBeenCalled()
  })

  test('第三步选中卡片后进入详情，再次下滑进入目标岗位文件夹阶段', async () => {
    mockStorageGetItem.mockResolvedValue(null)

    const {container} = render(<LandingPage />)

    await selectPresetQueueCard(container)

    expect(screen.getByText('简历还没准备好？可以选择一位虚构的求职者以开始。')).not.toBeNull()

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 198, clientY: 438}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 200, clientY: 508}],
      })
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-detail')
    const queueRoot = container.firstElementChild as HTMLElement
    const detailSourceBeforeFolder = container.querySelector<HTMLElement>('[data-queue-offset="3"]')
    const detailTransformBeforeFolder = detailSourceBeforeFolder?.style.transform

    expect(queueRoot.style.getPropertyValue('--queue-detail-y')).not.toBe('')
    expect(queueRoot.style.getPropertyValue('--landing-folder-origin-offset-y')).not.toBe('')
    expect(detailTransformBeforeFolder).toContain('var(--queue-detail-y)')
    expect(container.querySelector('.reffo-landing-onboarding__queue-detail-back')).not.toBeNull()
    expect(container.querySelector('.reffo-home-card__queue-face--resume-back')).not.toBeNull()
    expect(container.querySelector('.reffo-landing-onboarding__detail-folder')).not.toBeNull()
    expect(container.querySelector('.reffo-landing-onboarding__detail-card-arrow')).not.toBeNull()
    expect(screen.getByText('选中求职者后，恭喜你现在已经准备好进入下一步！')).not.toBeNull()
    expect(useLandingFlowStore.getState().selectedResume).toEqual(expect.objectContaining({
      source: 'preset',
      id: 'landing-resume-writing',
      title: '小陈的体验简历',
      markdown: expect.stringContaining('累计约 900 名用户'),
    }))
    expect(useLandingFlowStore.getState().selectedResume?.markdown).not.toMatch(/预期可展示的变化|不可生成的内容|卡片说明/)

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 240, clientY: 500}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 170, clientY: 502}],
      })
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-detail-leaving')
    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-detail')
    expect(detailSourceBeforeFolder?.style.transform).toBe(detailTransformBeforeFolder)
    expect(container.querySelector('.reffo-landing-onboarding__queue-detail-back')).not.toBeNull()

    await act(async () => {
      jest.advanceTimersByTime(430)
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-detail-leaving')
    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-selected')
    expect(detailSourceBeforeFolder?.style.transform).not.toBe(detailTransformBeforeFolder)

    await act(async () => {
      jest.advanceTimersByTime(400)
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-selected')
    expect(container.firstElementChild?.className).not.toContain('reffo-landing-onboarding--queue-detail-leaving')
    expect(container.querySelector('.reffo-landing-onboarding__queue-detail-back')).toBeNull()
    expect(container.querySelector('.reffo-landing-onboarding__detail-folder')).toBeNull()
    expect(container.querySelector('[data-queue-offset="3"]')?.className)
      .toContain('reffo-landing-onboarding__card--queue-selected-source')
    expect(mockStorageSetItem).not.toHaveBeenCalled()
    expect(mockReLaunch).not.toHaveBeenCalled()

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 198, clientY: 438}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 200, clientY: 508}],
      })
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-detail')

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 198, clientY: 438}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 200, clientY: 508}],
      })
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-folder')
    expect(screen.getByText('目标岗位')).not.toBeNull()
    expect(screen.getByText(/重新匹配简历与岗位的价值/)).not.toBeNull()
    expect(Array.from(container.querySelectorAll('.reffo-landing-onboarding__target-file-title'))
      .map(node => node.textContent)).toEqual([
        '用户运营专员',
        '客户成功运营专员',
        '文旅活动运营专员',
      ])
    expect(container.querySelectorAll('.reffo-landing-onboarding__target-file')).toHaveLength(3)
    expect(container.querySelector('.reffo-landing-onboarding__target-folder-owner')?.textContent).toBe('小陈')
    expect(container.querySelector('.reffo-landing-onboarding__target-folder-count-value')?.textContent).toBe('3')
    const collapsedJobNodes = Array.from(container.querySelectorAll('[data-job-index]')) as HTMLElement[]
    expect(collapsedJobNodes.slice(0, 3).every(node => node.style.getPropertyValue('--job-folder-opacity') === '1')).toBe(true)
    expect(collapsedJobNodes.slice(3).every(node => node.style.getPropertyValue('--job-folder-opacity') === '0')).toBe(true)
    const targetFileNodes = Array.from(container.querySelectorAll('[data-job-id]'))
    expect(container.querySelector('.reffo-landing-onboarding__detail-folder-front')).not.toBeNull()
    expect(container.querySelector('.reffo-landing-onboarding__detail-folder-shape')).not.toBeNull()
    expect(container.querySelectorAll('.reffo-landing-onboarding__pager-dot')[1]?.className)
      .toContain('reffo-landing-onboarding__pager-dot--active')
    expect(mockStorageSetItem).not.toHaveBeenCalled()
    expect(mockReLaunch).not.toHaveBeenCalled()

    const folder = screen.getByRole('button', {name: '展开岗位文件'})

    await act(async () => {
      fireEvent.click(folder)
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className)
      .toContain('reffo-landing-onboarding--queue-folder-opening')

    await act(async () => {
      jest.advanceTimersByTime(2210)
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className)
      .toContain('reffo-landing-onboarding--job-selecting')
    Array.from(container.querySelectorAll('[data-job-id]')).forEach((node, index) => {
      expect(node).toBe(targetFileNodes[index])
    })
    expect(screen.queryByText(/25-40K|30-45K/)).toBeNull()
    expect(screen.getByText(/围绕新用户参与和持续互动/)).not.toBeNull()

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 280, clientY: 430}],
      })
      fireEvent.touchMove(container.firstElementChild as Element, {
        touches: [{clientX: 180, clientY: 430}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 180, clientY: 430}],
      })
      await Promise.resolve()
    })

    expect(screen.getByText(/协助新用户熟悉产品和服务/)).not.toBeNull()
    expect(container.querySelector('[data-job-id="customer-success-ops"]')?.className)
      .toContain('reffo-landing-onboarding__target-file--selected')

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 280, clientY: 430}],
      })
      fireEvent.touchMove(container.firstElementChild as Element, {
        touches: [{clientX: 180, clientY: 430}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 180, clientY: 430}],
      })
      await Promise.resolve()
    })

    expect(container.querySelector('[data-job-id="tourism-events-ops"]')?.className)
      .toContain('reffo-landing-onboarding__target-file--selected')

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 210, clientY: 430}],
      })
      fireEvent.touchMove(container.firstElementChild as Element, {
        touches: [{clientX: 198, clientY: 435}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 198, clientY: 435}],
      })
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className)
      .toContain('reffo-landing-onboarding--job-selecting')
    expect(container.firstElementChild?.className)
      .not.toContain('reffo-landing-onboarding--queue-folder-closing')

    const detailChrome = container.querySelector('.reffo-landing-onboarding__detail-chrome')
    const dismissLayer = container.querySelector('.reffo-landing-onboarding__job-selection-dismiss')
    expect(detailChrome).not.toBeNull()
    expect(dismissLayer).not.toBeNull()

    await act(async () => {
      fireEvent.click(screen.getByText('返回'))
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className)
      .toContain('reffo-landing-onboarding--queue-folder-closing')
    expect(container.querySelector('[data-job-id="tourism-events-ops"]')?.className)
      .toContain('reffo-landing-onboarding__target-file--selected')

    await act(async () => {
      jest.advanceTimersByTime(1460)
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className)
      .toContain('reffo-landing-onboarding--queue-folder')
    expect(container.firstElementChild?.className)
      .toContain('reffo-landing-onboarding--job-folder-restored')
    Array.from(container.querySelectorAll('[data-job-id]')).forEach((node, index) => {
      expect(node).toBe(targetFileNodes[index])
    })
    expect(screen.getByRole('button', {name: '展开岗位文件'})).not.toBeNull()

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 240, clientY: 500}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 170, clientY: 502}],
      })
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-folder-returning')
    expect(container.firstElementChild?.className).not.toContain('reffo-landing-onboarding--job-folder-restored')
    expect(container.querySelectorAll('[data-job-id]')).toHaveLength(3)
    expect(container.querySelectorAll('.reffo-landing-onboarding__pager-dot')[0]?.className)
      .toContain('reffo-landing-onboarding__pager-dot--active')

    await act(async () => {
      jest.advanceTimersByTime(830)
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-detail')
    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-detail-restored')
    expect(container.querySelectorAll('.reffo-landing-onboarding__pager-dot')[0]?.className)
      .toContain('reffo-landing-onboarding__pager-dot--active')
    expect(container.querySelector<HTMLElement>('[data-queue-offset="3"]')?.style.transform)
      .toBe(detailTransformBeforeFolder)
    expect(mockStorageSetItem).not.toHaveBeenCalled()
    expect(mockReLaunch).not.toHaveBeenCalled()
  })

  test('保留产品岗位描述的基本要求与加分项格式', () => {
    const productJob = getLandingPresetJobDescriptions('landing-resume-engineer')[0]
    expect(productJob).toBeDefined()
    if (!productJob) return

    const content = formatLandingJobDescription(productJob)
    expect(content).toContain('岗位目标：参与协作产品的 Web 功能开发')
    expect(content).toContain('岗位职责：')
    expect(content).toContain('基本要求：')
    expect(content).toContain('掌握 JavaScript、HTML、CSS 基础')
    expect(content).toContain('加分项：接触过 Jest 等自动化测试')
    expect(content).not.toMatch(/轻松转岗|25-40K|30-45K/)
  })

  test('每位预设候选人只读取各自对应的三份岗位', () => {
    expect(getLandingPresetJobDescriptions('landing-resume-engineer').map(job => job.id)).toEqual([
      'engineer-software', 'engineer-testing', 'education-implementation',
    ])
    expect(getLandingPresetJobDescriptions('landing-resume-data').map(job => job.id)).toEqual([
      'data-analyst', 'data-product-ops', 'logistics-data-analyst',
    ])
    expect(getLandingPresetJobDescriptions('landing-resume-writing').map(job => job.id)).toEqual([
      'user-ops', 'customer-success-ops', 'tourism-events-ops',
    ])
  })

  test('上传卡片停顿后展示上传说明且不显示额外删除按钮', async () => {
    mockStorageGetItem.mockResolvedValue(null)

    const {container} = render(<LandingPage />)
    await selectUploadQueueCard(container)

    const selectedUploadCard = container.querySelector('[data-queue-card-kind="upload"]')

    expect(selectedUploadCard?.className)
      .toContain('reffo-landing-onboarding__card--queue-selected-source')
    expect(screen.getByText('上传前请确认：简历会发送到 Reffo 后端和文件解析服务，仅用于本次优化。')).not.toBeNull()
    expect(screen.queryByRole('button', {name: '删除上传简历卡片'})).toBeNull()
  })

  test('上传简历前展示数据处理说明，取消后不选择文件', async () => {
    mockStorageGetItem.mockResolvedValue(null)
    mockFeedbackModal.mockImplementation((options: {onCancel?: () => void}) => options.onCancel?.())

    const {container} = render(<LandingPage />)
    await selectUploadQueueCard(container)
    await swipeSelectedCardDown(container)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: '上传简历文件'}))
      await Promise.resolve()
    })

    expect(mockFeedbackModal).toHaveBeenCalledWith(expect.objectContaining({
      title: '简历文件处理说明',
      confirmText: '继续上传',
      cancelText: '暂不上传',
    }))
    expect(mockPickAndParseResumeFile).not.toHaveBeenCalled()
  })

  test('上传卡片翻面后等待文件成功才显示箭头和文件夹', async () => {
    mockStorageGetItem.mockResolvedValue(null)
    let finishRecommendation!: (value: {jobs: LandingJobOption[]}) => void
    mockRecommendLandingJobs.mockImplementationOnce(() => new Promise(resolve => { finishRecommendation = resolve }))
    mockPickAndParseResumeFile.mockImplementation(async ({onFileSelected, onProgress}) => {
      const file = {
        name: 'resume.pdf',
        path: 'blob:resume',
        size: 128 * 1024,
        extension: '.pdf',
        file: {} as File,
      }
      onFileSelected?.(file)
      onProgress?.(52)
      return {
        ...file,
        parseId: '33333333-3333-4333-8333-333333333333',
        extractedText: '# Melvin Kuffour\n\n## Experience',
      }
    })

    const {container} = render(<LandingPage />)
    await selectUploadQueueCard(container)
    await swipeSelectedCardDown(container)

    expect(container.firstElementChild?.className)
      .toContain('reffo-landing-onboarding--queue-detail-upload')
    expect(screen.getByText('请只提交完成优化所需的信息，上传内容会用于简历解析和本次岗位匹配。'))
      .not.toBeNull()
    expect(screen.getByText('上传文件以下一步')).not.toBeNull()
    expect(container.querySelector('.reffo-landing-onboarding__detail-card-arrow')).toBeNull()
    expect(container.querySelector('.reffo-landing-onboarding__detail-folder')).toBeNull()

    await swipeSelectedCardDown(container)

    expect(container.firstElementChild?.className)
      .toContain('reffo-landing-onboarding--queue-detail')
    expect(container.firstElementChild?.className)
      .not.toContain('reffo-landing-onboarding--queue-folder')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: '上传简历文件'}))
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockPickAndParseResumeFile).toHaveBeenCalledTimes(1)
    expect(screen.getByText('正在生成推荐岗位...')).not.toBeNull()
    await act(async () => { finishRecommendation({jobs: mockRecommendedJobs}) })
    expect(mockSetSourceResume).toHaveBeenCalledWith('# Melvin Kuffour\n\n## Experience')
    expect(mockSetJSON).toHaveBeenCalledWith(
      'reffo.landing.pendingSourceResume',
      expect.objectContaining({
        title: 'resume.pdf',
        resumeMarkdown: '# Melvin Kuffour\n\n## Experience',
        sourceType: 'file',
        parseId: '33333333-3333-4333-8333-333333333333',
      }),
    )
    expect(useLandingFlowStore.getState().selectedResume?.parseId).toBe('33333333-3333-4333-8333-333333333333')
    expect(mockAnalyzeResume).not.toHaveBeenCalled()
    expect(mockRecommendLandingJobs).toHaveBeenCalledTimes(1)
    expect(mockRecommendLandingJobs).toHaveBeenCalledWith('# Melvin Kuffour\n\n## Experience', {
      resumeParseId: '33333333-3333-4333-8333-333333333333',
    })
    expect(useLandingFlowStore.getState().recommendationStatus).toBe('ready')
    expect(useLandingFlowStore.getState().recommendedJobs).toEqual(mockRecommendedJobs)
    expect(mockFeedbackSuccess).toHaveBeenCalledWith('resume.pdf 已上传')
    expect(mockFeedbackError).not.toHaveBeenCalled()
    expect(container.firstElementChild?.classList.contains('reffo-landing-onboarding--queue-detail')).toBe(true)
    expect(container.firstElementChild?.className)
      .toContain('reffo-landing-onboarding--queue-detail-uploaded')
    expect(container.querySelector('.reffo-landing-onboarding__detail-card-arrow')).not.toBeNull()
    expect(container.querySelector('.reffo-landing-onboarding__detail-folder')).not.toBeNull()
    expect(screen.queryByText('上传文件以下一步')).toBeNull()
    expect(screen.getAllByText('resume.pdf').length).toBeGreaterThan(0)
    expect(screen.getAllByText('128 Kb').length).toBeGreaterThan(0)
    expect(container.querySelector('.reffo-home-card__upload-complete-icon')).not.toBeNull()

    await act(async () => {
      fireEvent.click(screen.getByText('返回'))
      await Promise.resolve()
    })

    await act(async () => {
      jest.advanceTimersByTime(430)
      await Promise.resolve()
    })

    await act(async () => {
      jest.advanceTimersByTime(410)
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className)
      .toContain('reffo-landing-onboarding--queue-selected')

    await act(async () => {
      fireEvent.click(container.querySelector('[data-queue-card-index="2"]') as HTMLElement)
    })
    expect(useLandingFlowStore.getState().selectedResume?.source).toBe('preset')
    expect(useLandingFlowStore.getState().recommendedJobs).toHaveLength(0)
    await act(async () => {
      fireEvent.click(container.querySelector('[data-queue-card-index="3"]') as HTMLElement)
    })
    expect(useLandingFlowStore.getState().selectedResume?.source).toBe('upload')
    expect(useLandingFlowStore.getState().recommendedJobs).toEqual(mockRecommendedJobs)
    expect(mockAnalyzeResume).not.toHaveBeenCalled()
    expect(mockRecommendLandingJobs).toHaveBeenCalledTimes(1)

    await swipeSelectedCardDown(container)

    expect(container.firstElementChild?.className)
      .toContain('reffo-landing-onboarding--queue-detail-upload')
    expect(container.firstElementChild?.className)
      .toContain('reffo-landing-onboarding--queue-detail-uploaded')
    expect(container.querySelector('.reffo-landing-onboarding__detail-card-arrow')).not.toBeNull()
    expect(container.querySelector('.reffo-landing-onboarding__detail-folder')).not.toBeNull()
    expect(mockPickAndParseResumeFile).toHaveBeenCalledTimes(1)

    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', {name: '删除已上传简历'})[0])
      await Promise.resolve()
    })

    expect(mockSetSourceResume).toHaveBeenLastCalledWith('')
    expect(container.firstElementChild?.className)
      .toContain('reffo-landing-onboarding--queue-upload-removing')
    expect(screen.getAllByText('resume.pdf').length).toBeGreaterThan(0)

    await act(async () => {
      jest.advanceTimersByTime(560)
      await Promise.resolve()
    })

    expect(container.firstElementChild?.className)
      .toContain('reffo-landing-onboarding--queue-upload-pending')
    expect(container.querySelector('.reffo-landing-onboarding__detail-card-arrow')).toBeNull()
    expect(container.querySelector('.reffo-landing-onboarding__detail-folder')).toBeNull()
    expect(screen.getByText('上传文件以下一步')).not.toBeNull()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: '上传简历文件'}))
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    await swipeSelectedCardDown(container)

    expect(container.firstElementChild?.className)
      .toContain('reffo-landing-onboarding--queue-folder')
  })

  test('岗位推荐失败时保留上传简历，并可通过再次下滑重试', async () => {
    mockStorageGetItem.mockResolvedValue(null)
    mockPickAndParseResumeFile.mockImplementation(async ({onFileSelected}: {onFileSelected?: (file: {
      name: string
      path: string
      size: number
      extension: string
      file: File
    }) => void}) => {
      const file = {
        name: 'resume.pdf',
        path: 'blob:resume',
        size: 128 * 1024,
        extension: '.pdf',
        file: {} as File,
      }
      onFileSelected?.(file)
      return {
        ...file,
        parseId: '33333333-3333-4333-8333-333333333333',
        extractedText: '# Melvin Kuffour\n\n## Experience',
      }
    })
    mockRecommendLandingJobs
      .mockRejectedValueOnce(new Error('岗位推荐暂不可用'))
      .mockResolvedValueOnce({
        recommendation_id: 'recommendation-1',
        expires_at: '2026-12-02T00:30:00.000Z',
        jobs: mockRecommendedJobs,
      })

    const {container} = render(<LandingPage />)
    await selectUploadQueueCard(container)
    await swipeSelectedCardDown(container)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', {name: '上传简历文件'}))
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(useLandingFlowStore.getState().selectedResume?.markdown).toBe('# Melvin Kuffour\n\n## Experience')
    expect(useLandingFlowStore.getState().recommendationStatus).toBe('failed')
    expect(useLandingFlowStore.getState().recommendedJobs).toEqual([])
    expect(mockFeedbackError).toHaveBeenCalledWith('岗位推荐暂不可用')

    await swipeSelectedCardDown(container)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(mockAnalyzeResume).not.toHaveBeenCalled()
    expect(mockRecommendLandingJobs).toHaveBeenCalledTimes(2)
    expect(useLandingFlowStore.getState().selectedResume?.markdown).toBe('# Melvin Kuffour\n\n## Experience')
    expect(useLandingFlowStore.getState().recommendationStatus).toBe('ready')
    expect(useLandingFlowStore.getState().recommendedJobs).toEqual(mockRecommendedJobs)
    expect(container.firstElementChild?.className).toContain('reffo-landing-onboarding--queue-folder')
  })

  test('第三步点击跳过教程完成引导并进入首页', async () => {
    mockStorageGetItem.mockResolvedValue(null)

    const {container} = render(<LandingPage />)

    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      jest.advanceTimersByTime(880)
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 80, clientY: 620}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 168, clientY: 626}],
      })
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.touchStart(container.firstElementChild as Element, {
        touches: [{clientX: 80, clientY: 620}],
      })
      fireEvent.touchEnd(container.firstElementChild as Element, {
        changedTouches: [{clientX: 168, clientY: 626}],
      })
      await Promise.resolve()
    })

    await act(async () => {
      fireEvent.click(screen.getByText('跳过教程'))
      await Promise.resolve()
    })

    expect(mockStorageSetItem).toHaveBeenCalledWith('reffo.landing.seen', '1')

    await act(async () => {
      jest.advanceTimersByTime(80)
      await Promise.resolve()
    })

    expect(mockReLaunch).toHaveBeenCalledWith(routePaths.home)
  })

  test('切换预设后迟到的上传岗位预览不会覆盖当前选择', async () => {
    mockStorageGetItem.mockResolvedValue(null)
    mockSetJSON.mockReturnValueOnce(new Promise(() => undefined))
    mockPickAndParseResumeFile.mockImplementation(async ({onFileSelected}) => {
      const file = {name: 'test.pdf', path: 'blob:test', size: 128, extension: '.pdf', file: {} as File}
      onFileSelected(file)
      return {...file, extractedText: '# 测试上传\n维护业务指标与看板'}
    })
    let finish!: (result: {jobs: LandingJobOption[]}) => void
    mockRecommendLandingJobs.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const {container} = render(<LandingPage />)
    await selectUploadQueueCard(container)
    await swipeSelectedCardDown(container)
    await act(async () => { fireEvent.click(screen.getByRole('button', {name: '上传简历文件'})) })
    expect(mockRecommendLandingJobs).toHaveBeenCalledTimes(1)
    await act(async () => { fireEvent.click(screen.getByText('返回')) })
    await act(async () => { jest.advanceTimersByTime(850) })
    await act(async () => { fireEvent.click(container.querySelector('[data-queue-card-index="2"]') as HTMLElement) })
    await act(async () => { finish({jobs: mockRecommendedJobs}) })
    expect(useLandingFlowStore.getState().selectedResume?.source).toBe('preset')
    expect(useLandingFlowStore.getState().recommendedJobs).toHaveLength(0)
    expect(mockFeedbackSuccess).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(container.querySelector('[data-queue-card-index="3"]') as HTMLElement) })
    await swipeSelectedCardDown(container)
    await swipeSelectedCardDown(container)
    expect(mockPickAndParseResumeFile).toHaveBeenCalledTimes(1)
    expect(mockRecommendLandingJobs).toHaveBeenCalledTimes(2)
    expect(useLandingFlowStore.getState().recommendationStatus).toBe('ready')
  })
})
