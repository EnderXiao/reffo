import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {useDidHide, useDidShow} from '@tarojs/taro'
import {
  useHistoryStore,
  useLandingFlowStore,
  resumeWorkspaceActions,
  useAuthStore,
  useResumeWorkspaceStore,
  useSourceResumeStore,
} from '@/store'
import type {
  MatchingResult,
  ProcessResult,
  ResumeAnalysis,
  ResumeHistory,
  SourceResumeSummary,
  SourceResumeSummaryMeta,
} from '@/types'
import type {HomeCardItem} from '@/components/business/HomeCardDeck/shared'
import {feedback} from '@/utils/feedback'
import {track} from '@/utils/analytics'
import {routePaths, usePageRoute, useRouteTransition} from '@/shared/routing'
import {storage} from '@/utils/storage'
import {
  saveLatestResultSession,
  type LatestResultSession,
} from '@/utils/result-session'
import {toHistoryCardItem} from '../index/model/homeCardData'
import {
  formatResumeFileSize,
  getFileExtension,
  isResumeFileUploadCancelled,
} from '@/utils/file-upload'
import {
  CREATE_STEP_META,
  CREATE_STEP_SEQUENCE,
  type CreateGenerationState,
  type CreateStepId,
  type CreateStepMeta,
  type JobDescriptionInputMode,
  type JobDescriptionStepState,
  type ResumeSummaryStepState,
  type ResumeUploadStepState,
  type UploadedResumeFile,
} from './types'
import {
  buildSourceResumePayload,
} from './utils/resumeMarkdown'
import {useCreateFlowRoute} from './model/useCreateFlowRoute'
import {
  createGenerationRequestId,
  generationTasksApi,
  retainGenerationTaskSync,
  getGenerationTaskSessionKey,
  type GenerationTaskPrincipal,
  type GenerationTask,
} from '@/services/backgroundGeneration'
import {ensureGuestGenerationSession} from '@/services/guestGenerationSession'
import {isLocalRuntimeEnvironment} from '@/services/runtime-config'
import {useBackgroundGenerationStore} from '@/store/backgroundGenerationStore'
import * as jobMetadataUtils from './utils/jobMetadata'

export interface CreatePageViewModel {
  currentStep: CreateStepId
  currentStepMeta: CreateStepMeta
  resumeUploadState: ResumeUploadStepState
  resumeSummaryState: ResumeSummaryStepState | null
  jobDescriptionState: JobDescriptionStepState
  generationState: CreateGenerationState | null
  generationError: string | null
  isHistoryEditMode: boolean
  editingHistoryCard: HomeCardItem | null
  canSaveCurrentStep: boolean
  isSavingCurrentStep: boolean
  primaryActionLabel: string
  handlePickResumeFile: () => Promise<void>
  handleRemoveResumeFile: () => void
  handleEditSourceResume: () => Promise<void> | void
  handleDeleteSourceResume: () => Promise<void>
  handleResumeMarkdownChange: (content: string) => void
  handleJobDescriptionChange: (content: string) => void
  handleJobCompanyNameChange: (content: string) => void
  handleJobPositionNameChange: (content: string) => void
  handleJobLocationChange: (content: string) => void
  handleJobInputModeChange: (mode: JobDescriptionInputMode) => void
  handlePickJobAttachment: () => Promise<void>
  handlePrimaryAction: () => Promise<boolean>
  handleDeleteHistoryResume: () => Promise<boolean>
  handleReturnHome: () => Promise<void>
  handleCancelGeneration: () => void
  handleContinueInBackground: () => Promise<void>
  handleClose: () => void
  isLandingFlow: boolean
  handleLandingSkip: () => Promise<void>
}

interface CreatePageModelOptions {
  autoGenerateLanding?: boolean
  onLandingGenerationComplete?: (session: LatestResultSession) => Promise<void> | void
}

const HISTORY_EDIT_STEP_META: CreateStepMeta = {
  id: 'jobDescription',
  titleSegments: [
    {text: '编辑', tone: 'warm'},
    {text: '申请', tone: 'default'},
  ],
  description: '仅可编辑公司名称和岗位名称以及工作地信息，不可重新上传目标岗位描述生成最佳简历哦。',
  actionLabel: '更新信息',
}

const LANDING_JOB_STEP_META: CreateStepMeta = {
  id: 'jobDescription',
  titleSegments: [
    {text: '选择', tone: 'default'},
    {text: '目标岗位', tone: 'warm'},
  ],
  description: '输入自定义岗位描述',
  actionLabel: '开始生成最佳简历',
}

function buildInitialProcessResult(
  analysis: ResumeAnalysis,
  matching?: MatchingResult,
): ProcessResult {
  return {
    analysis,
    matching: matching || {
      match_score: 0,
      hard_requirements_match: [],
      skill_match: {
        matched_skills: [],
        missing_skills: [],
        match_percentage: 0,
      },
      experience_match: {
        years_required: 0,
        years_actual: 0,
        relevant_experience: [],
        match_percentage: 0,
      },
      optimization_suggestions: [],
    },
    optimized: {
      optimized_resume: '',
      changes_summary: [],
      improvement_score: 0,
    },
    interview: {
      questions: [],
      story_recommendations: [],
      follow_up_questions: [],
    },
  }
}

function createInitialResumeUploadState(): ResumeUploadStepState {
  return {
    status: 'idle',
    progress: 0,
    file: null,
    markdown: '',
    errorMessage: null,
  }
}

function createInitialJobDescriptionState(
  initialContent = '',
): JobDescriptionStepState {
  return {
    content: initialContent,
    companyName: '',
    positionName: '',
    baseLocation: '',
    inputMode: initialContent.trim() ? 'manual' : 'upload',
    attachmentStatus: 'idle',
    attachmentProgress: 0,
    attachment: null,
    attachmentErrorMessage: null,
  }
}

function buildJobDescriptionStateFromHistory(history: ResumeHistory): JobDescriptionStepState {
  const context = history.resultContext

  return {
    content: context?.jdContent || history.jdContent,
    ...(context?.jdParseId ? {parseId: context.jdParseId} : {}),
    companyName: context?.company || history.company,
    positionName: context?.position || history.position,
    baseLocation: context?.location || '',
    inputMode: 'manual',
    attachmentStatus: 'idle',
    attachmentProgress: 0,
    attachment: null,
    attachmentErrorMessage: null,
  }
}

function wait(duration: number) {
  return new Promise<void>(resolve => {
    setTimeout(() => resolve(), duration)
  })
}

function normalizeRouteStep(value?: string): CreateStepId | null {
  if (!value) {
    return null
  }

  return CREATE_STEP_SEQUENCE.includes(value as CreateStepId)
    ? (value as CreateStepId)
    : null
}

function resolveInitialStep(
  requestedStep: CreateStepId | null,
  hasSourceResume: boolean,
) {
  if (!requestedStep || requestedStep === 'resumeUpload') {
    return 'resumeUpload' as const
  }

  return hasSourceResume ? requestedStep : 'resumeUpload'
}

function padDateUnit(value: number) {
  return String(value).padStart(2, '0')
}

function formatDateTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }

  return `${date.getFullYear()}.${padDateUnit(date.getMonth() + 1)}.${padDateUnit(
    date.getDate(),
  )} ${padDateUnit(date.getHours())}:${padDateUnit(date.getMinutes())}`
}

function buildResumeSummaryState(
  latestSourceResume: SourceResumeSummary | SourceResumeSummaryMeta | null,
): ResumeSummaryStepState | null {
  if (!latestSourceResume) {
    return null
  }
  const markdown = 'resumeMarkdown' in latestSourceResume
    ? latestSourceResume.resumeMarkdown
    : ''

  return {
    id: latestSourceResume.id,
    title: latestSourceResume.title,
    fileName:
      latestSourceResume.originalFileName || `${latestSourceResume.title}.md`,
    sizeLabel: markdown ? `${markdown.length.toLocaleString()} 字符` : null,
    updatedAtLabel: formatDateTime(latestSourceResume.updatedAt),
    sourceTypeLabel:
      latestSourceResume.sourceType === 'file' ? '来自文件上传' : 'Markdown 输入',
    markdown,
  }
}

function buildJobDescriptionPayload(state: JobDescriptionStepState) {
  const content = state.content.trim()
  const attachmentNote = state.attachment
    ? `岗位描述附件：${state.attachment.name}${
        state.attachment.sizeLabel ? `（${state.attachment.sizeLabel}）` : ''
      }`
    : null
  const uploadFallbackNote =
    state.attachment && !content
      ? '补充说明：用户通过上传截图/附件提供岗位信息；若附件内容无法直接解析，请优先结合公司名称和岗位名称理解岗位方向。'
      : null
  const segments = [
    state.companyName.trim()
      ? `公司名称：${state.companyName.trim()}`
      : null,
    state.positionName.trim()
      ? `岗位名称：${state.positionName.trim()}`
      : null,
    state.baseLocation.trim()
      ? `工作地：${state.baseLocation.trim()}`
      : null,
    content || null,
    attachmentNote,
    uploadFallbackNote,
  ].filter(Boolean)

  return segments.join('\n\n')
}

function truncateText(value: string, maxLength: number) {
  if (value.length <= maxLength) {
    return value
  }

  return `${value.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`
}

function readCardMonogram(...segments: Array<string | null | undefined>) {
  for (const segment of segments) {
    const normalized = segment?.trim()

    if (!normalized) {
      continue
    }

    const match = normalized.match(/[A-Za-z0-9\u4e00-\u9fa5]/u)

    if (match?.[0]) {
      return /[A-Za-z]/.test(match[0]) ? match[0].toUpperCase() : match[0]
    }
  }

  return 'R'
}

function buildGenerationState(args: {
  latestSourceResumeTitle?: string | null
  fallbackResumeFileName?: string | null
  jobDescriptionState: JobDescriptionStepState
  cardSeed?: string
}): CreateGenerationState {
  const {latestSourceResumeTitle, fallbackResumeFileName, jobDescriptionState, cardSeed} = args
  const resumeTitle = truncateText(
    latestSourceResumeTitle?.trim() ||
      fallbackResumeFileName?.trim() ||
      '未命名简历',
    28,
  )
  const companyName = truncateText(jobDescriptionState.companyName.trim(), 24)
  const positionName = truncateText(jobDescriptionState.positionName.trim(), 24)
  const baseLocation = truncateText(jobDescriptionState.baseLocation.trim(), 16)
  const normalizedDescription = jobDescriptionState.content.trim().replace(/\s+/g, ' ')
  const descriptionSummary = normalizedDescription
    ? `岗位描述 · ${truncateText(normalizedDescription, 22)}`
    : jobDescriptionState.attachment?.name
      ? `岗位附件 · ${truncateText(jobDescriptionState.attachment.name, 22)}`
      : ''
  const detailItems = [
    `简历 · ${resumeTitle}`,
    companyName ? `公司 · ${companyName}` : '',
    positionName ? `岗位 · ${positionName}` : '',
    baseLocation ? `工作地 · ${baseLocation}` : '',
    descriptionSummary,
  ].filter(Boolean)

  return {
    resumeTitle,
    companyName,
    positionName,
    baseLocation,
    monogram: readCardMonogram(
      latestSourceResumeTitle,
      fallbackResumeFileName,
      jobDescriptionState.companyName,
      jobDescriptionState.positionName,
    ),
    ...(cardSeed ? {cardSeed} : {}),
    detailItems,
    phase: 'resume_analysis',
  }
}

export function usePageModel(options: CreatePageModelOptions = {}): CreatePageViewModel {
  const pageRoute = usePageRoute()
  const route = useRouteTransition()
  const workspaceSourceResume = useResumeWorkspaceStore(state => state.sourceResume)
  const workspaceJobDescription = useResumeWorkspaceStore(state => state.jobDescription)
  const setWorkspaceSourceResume = useResumeWorkspaceStore(state => state.setSourceResume)
  const setWorkspaceJobDescription = useResumeWorkspaceStore(state => state.setJobDescription)
  const setWorkspaceAnalysis = useResumeWorkspaceStore(state => state.setAnalysis)
  const setWorkspaceMatching = useResumeWorkspaceStore(state => state.setMatching)
  const isAuthenticated = Boolean(useAuthStore(state => state.session))
  const initialLandingFlow = useLandingFlowStore.getState()
  const isLandingFlow = useLandingFlowStore(state => state.source === 'landing')
  const shouldAutoGenerateLanding = isLandingFlow && (
    options.autoGenerateLanding === true || pageRoute.readBoolean('autoGenerate')
  )
  const landingJob = useLandingFlowStore(state => state.selectedJob)
  const landingResume = useLandingFlowStore(state => state.selectedResume)
  const requestedStepRef = useRef(normalizeRouteStep(pageRoute.readString('step') ?? undefined))
  const editHistoryId = pageRoute.readString('historyId')
  const isHistoryEditMode = pageRoute.readString('mode') === 'editHistory' && Boolean(editHistoryId)
  const uploadRequestRef = useRef(0)
  const jobAttachmentRequestRef = useRef(0)
  const jobAttachmentProgressTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const generationRequestRef = useRef(0)
  const generationTaskRef = useRef<string | null>(null)
  const taskPrincipalFromTaskIdRef = useRef(new Map<string, GenerationTaskPrincipal>())
  const releaseGenerationSyncRef = useRef<(() => void) | null>(null)
  const resumeGenerationSyncRef = useRef<(() => void) | null>(null)
  const wakeGenerationRef = useRef<(() => void) | null>(null)
  const generationTaskStatusRef = useRef<GenerationTask['status'] | null>(null)
  const backgroundNavigationRef = useRef(false)
  const workspaceGenerationRunRef = useRef<number | null>(null)
  const autoGenerateStartedRef = useRef(false)
  const initialSourceResume = useSourceResumeStore.getState().latestSourceResume
  const initialSourceResumeSummary =
    useSourceResumeStore.getState().latestSourceResumeSummary
  const hasInitialSourceResume = Boolean(initialSourceResume || initialSourceResumeSummary)
  const initialCreateStep: CreateStepId = isHistoryEditMode
      ? 'jobDescription'
      : initialLandingFlow.source === 'landing'
        ? 'jobDescription'
        : resolveInitialStep(requestedStepRef.current, hasInitialSourceResume)
  const {
    currentStep,
    transitionToStep,
    replaceStep,
  } = useCreateFlowRoute(initialCreateStep, {preloadInitialStep: !shouldAutoGenerateLanding})
  const [editingHistory, setEditingHistory] = useState<ResumeHistory | null>(null)
  const [hasLoadedEditingHistory, setHasLoadedEditingHistory] = useState(!isHistoryEditMode)
  const [hasResolvedLatestSourceResume, setHasResolvedLatestSourceResume] =
    useState(Boolean(initialSourceResume))
  const routeStepAppliedRef = useRef(
    initialLandingFlow.source === 'landing' ||
      isHistoryEditMode ||
      !requestedStepRef.current ||
      requestedStepRef.current === 'resumeUpload' ||
      hasInitialSourceResume,
  )
  const [resumeUploadState, setResumeUploadState] = useState<ResumeUploadStepState>(
    createInitialResumeUploadState(),
  )
  const [jobDescriptionState, setJobDescriptionState] =
    useState<JobDescriptionStepState>(() => {
      const initial = createInitialJobDescriptionState(
        landingJob?.content || workspaceJobDescription,
      )
      return landingJob
        ? {
            ...initial,
            ...(landingJob.parseId ? {parseId: landingJob.parseId} : {}),
            companyName: landingJob.companyName,
            positionName: landingJob.positionName,
            baseLocation: landingJob.baseLocation,
          }
        : initial
    })
  const [generationState, setGenerationState] = useState<CreateGenerationState | null>(
    null,
  )
  const [generationError, setGenerationError] = useState<string | null>(null)
  const [isSavingCurrentStep, setIsSavingCurrentStep] = useState(false)
  const latestSourceResume = useSourceResumeStore(state => state.latestSourceResume)
  const latestSourceResumeSummary =
    useSourceResumeStore(state => state.latestSourceResumeSummary)
  const loadLatestSourceResume =
    useSourceResumeStore(state => state.loadLatestSourceResume)

  useEffect(() => {
    return () => {
      uploadRequestRef.current += 1
      jobAttachmentRequestRef.current += 1
      generationRequestRef.current += 1
      releaseGenerationSyncRef.current?.()
      releaseGenerationSyncRef.current = null
      resumeGenerationSyncRef.current = null
      wakeGenerationRef.current?.()
      const taskId = generationTaskRef.current
      const taskStatus = generationTaskStatusRef.current
      if (taskId && (taskStatus === 'queued' || taskStatus === 'running') && !backgroundNavigationRef.current) {
        void generationTasksApi.action(taskId, 'cancel', taskPrincipalFromTaskIdRef.current.get(taskId) ?? 'user').catch(() => undefined)
      }
      if (workspaceGenerationRunRef.current != null) {
        resumeWorkspaceActions.cancelGeneration(workspaceGenerationRunRef.current)
        workspaceGenerationRunRef.current = null
      }
      if (jobAttachmentProgressTimerRef.current) {
        clearInterval(jobAttachmentProgressTimerRef.current)
      }
    }
  }, [])

  const stopJobAttachmentProgress = () => {
    if (jobAttachmentProgressTimerRef.current) {
      clearInterval(jobAttachmentProgressTimerRef.current)
      jobAttachmentProgressTimerRef.current = null
    }
  }

  const startJobAttachmentProgress = (requestId: number) => {
    stopJobAttachmentProgress()
    jobAttachmentProgressTimerRef.current = setInterval(() => {
      if (jobAttachmentRequestRef.current !== requestId) {
        stopJobAttachmentProgress()
        return
      }

      setJobDescriptionState(previous => {
        if (previous.attachmentStatus !== 'uploading') {
          return previous
        }

        const nextProgress = Math.min(
          92,
          Math.round(previous.attachmentProgress + Math.max(2, (92 - previous.attachmentProgress) * 0.18)),
        )

        return {
          ...previous,
          attachmentProgress: nextProgress,
        }
      })
    }, 260)
  }

  useEffect(() => {
    let isMounted = true

    if (isHistoryEditMode) {
      setHasResolvedLatestSourceResume(true)
      return () => {
        isMounted = false
      }
    }

    void loadLatestSourceResume({skipIfLoaded: true}).finally(() => {
      if (isMounted) {
        setHasResolvedLatestSourceResume(true)
      }
    })

    return () => {
      isMounted = false
    }
  }, [loadLatestSourceResume])

  useEffect(() => {
    if (!isHistoryEditMode || !editHistoryId) {
      return
    }

    let isMounted = true

    const loadEditingHistory = async () => {
      setHasLoadedEditingHistory(false)

      try {
        const history = await useHistoryStore.getState().loadHistory(editHistoryId)

        if (!isMounted) {
          return
        }

        if (!history) {
          feedback.message('未找到要编辑的简历')
          void route.reset(routePaths.home)
          return
        }

        await replaceStep('jobDescription', () => {
          setEditingHistory(history)
          setJobDescriptionState(buildJobDescriptionStateFromHistory(history))
          setWorkspaceSourceResume(
            history.resultContext?.resumeContent || history.resumeContent,
          )
          setWorkspaceJobDescription(
            history.resultContext?.jdContent || history.jdContent,
          )
        })
      } catch (error) {
        console.error('load editing history failed', error)
        feedback.error('加载简历信息失败')
      } finally {
        if (isMounted) {
          setHasLoadedEditingHistory(true)
        }
      }
    }

    void loadEditingHistory()

    return () => {
      isMounted = false
    }
  }, [editHistoryId, isHistoryEditMode, replaceStep, setWorkspaceJobDescription, setWorkspaceSourceResume])

  useEffect(() => {
    const requestedStep = requestedStepRef.current

    if (!requestedStep || routeStepAppliedRef.current) {
      return
    }

    if (!latestSourceResume && !hasResolvedLatestSourceResume) {
      return
    }

    void replaceStep(latestSourceResume ? requestedStep : 'resumeUpload')
    routeStepAppliedRef.current = true
  }, [hasResolvedLatestSourceResume, latestSourceResume, replaceStep])

  useEffect(() => {
    if (isLandingFlow || !latestSourceResume?.resumeMarkdown) {
      return
    }

      setWorkspaceSourceResume(latestSourceResume.resumeMarkdown)
    setResumeUploadState(previous => {
      if (previous.markdown.trim()) {
        return previous
      }

      return {
        ...previous,
        markdown: latestSourceResume.resumeMarkdown,
        errorMessage: null,
      }
    })
  }, [isLandingFlow, latestSourceResume?.id, latestSourceResume?.resumeMarkdown])

  useEffect(() => {
    if (
      currentStep === 'resumeSummary' &&
      !isHistoryEditMode &&
      !isLandingFlow &&
      hasResolvedLatestSourceResume &&
      !latestSourceResume
    ) {
      void replaceStep('resumeUpload')
    }
  }, [currentStep, hasResolvedLatestSourceResume, isHistoryEditMode, isLandingFlow, latestSourceResume, replaceStep])

  const currentStepMeta = currentStep === 'jobDescription' && isLandingFlow
    ? LANDING_JOB_STEP_META
    : isHistoryEditMode && currentStep === 'jobDescription'
      ? HISTORY_EDIT_STEP_META
      : CREATE_STEP_META[currentStep]
  const primaryActionLabel = currentStepMeta.actionLabel
  const resumeSummaryState = useMemo(
    () => buildResumeSummaryState(latestSourceResume || latestSourceResumeSummary),
    [latestSourceResume, latestSourceResumeSummary],
  )
  const editingHistoryCard = useMemo(() => {
    if (!editingHistory) {
      return null
    }

    const company = jobDescriptionState.companyName.trim() || editingHistory.company
    const position = jobDescriptionState.positionName.trim() || editingHistory.position
    const location = jobDescriptionState.baseLocation.trim() || editingHistory.resultContext?.location

    return toHistoryCardItem({
      ...editingHistory,
      company,
      position,
      jdContent: buildJobDescriptionPayload(jobDescriptionState),
      resultContext: {
        company,
        position,
        ...(location ? {location} : {}),
        resumeContent: editingHistory.resultContext?.resumeContent || editingHistory.resumeContent,
        ...(editingHistory.resultContext?.resumeParseId ? {resumeParseId: editingHistory.resultContext.resumeParseId} : {}),
        jdContent: buildJobDescriptionPayload(jobDescriptionState),
        ...(jobDescriptionState.parseId ? {jdParseId: jobDescriptionState.parseId} : {}),
      },
    })
  }, [
    editingHistory,
    jobDescriptionState.baseLocation,
    jobDescriptionState.companyName,
    jobDescriptionState.content,
    jobDescriptionState.parseId,
    jobDescriptionState.positionName,
  ])

  const canSaveCurrentStep = useMemo(() => {
    if (isHistoryEditMode && !hasLoadedEditingHistory) {
      return false
    }

    if (currentStep === 'resumeUpload') {
      return (
        !isSavingCurrentStep &&
        resumeUploadState.status !== 'uploading' &&
        resumeUploadState.markdown.trim().length > 0
      )
    }

    if (currentStep === 'resumeSummary') {
      return !isSavingCurrentStep && Boolean(latestSourceResume)
    }

    const hasManualDescription = jobDescriptionState.content.trim().length > 0
    const hasUploadedAttachment =
      jobDescriptionState.attachmentStatus === 'success' &&
      Boolean(jobDescriptionState.attachment)

    const canSaveJobDescription = hasManualDescription || hasUploadedAttachment

    return !isSavingCurrentStep && canSaveJobDescription
  }, [
    currentStep,
    hasLoadedEditingHistory,
    isHistoryEditMode,
    isSavingCurrentStep,
    jobDescriptionState.attachment,
    jobDescriptionState.attachmentStatus,
    jobDescriptionState.content,
    resumeUploadState.markdown,
    resumeUploadState.status,
    latestSourceResume,
  ])

  const handleResumeMarkdownChange = (content: string) => {
    setResumeUploadState(previous => ({
      ...previous,
      markdown: content,
      ...(!previous.file ? {parseId: undefined} : {}),
    }))
  }

  const handleJobDescriptionChange = (content: string) => {
    if (jobDescriptionState.attachmentStatus === 'uploading') {
      return
    }

    setJobDescriptionState(previous => ({
      ...previous,
      content,
      inputMode: 'manual',
    }))
  }

  const handleJobCompanyNameChange = (content: string) => {
    if (jobDescriptionState.attachmentStatus === 'uploading') {
      return
    }

    setJobDescriptionState(previous => ({
      ...previous,
      companyName: content,
    }))
  }

  const handleJobPositionNameChange = (content: string) => {
    if (jobDescriptionState.attachmentStatus === 'uploading') {
      return
    }

    setJobDescriptionState(previous => ({
      ...previous,
      positionName: content,
    }))
  }

  const handleJobLocationChange = (content: string) => {
    if (jobDescriptionState.attachmentStatus === 'uploading') {
      return
    }

    setJobDescriptionState(previous => ({
      ...previous,
      baseLocation: content,
    }))
  }

  const handleJobInputModeChange = (mode: JobDescriptionInputMode) => {
    if (jobDescriptionState.attachmentStatus === 'uploading') {
      return
    }

    setJobDescriptionState(previous => ({
      ...previous,
      inputMode: mode,
    }))
  }

  const handleRemoveResumeFile = () => {
    uploadRequestRef.current += 1
    setResumeUploadState(previous => ({
      ...previous,
      status: 'idle',
      progress: 0,
      file: null,
      parseId: undefined,
      errorMessage: null,
    }))
  }

  const handleEditSourceResume = async () => {
    let sourceResume = latestSourceResume
    if (!sourceResume && latestSourceResumeSummary) {
      await loadLatestSourceResume()
      sourceResume = useSourceResumeStore.getState().latestSourceResume
    }
    if (!sourceResume) {
      await transitionToStep('resumeUpload', 'back')
      return
    }

    void transitionToStep('resumeUpload', 'back', () => {
      setWorkspaceSourceResume(sourceResume.resumeMarkdown)
      setResumeUploadState(previous => ({
        ...previous,
        status: 'success',
        progress: 100,
        file: sourceResume.sourceType === 'file' && sourceResume.originalFileName
          ? {
              name: sourceResume.originalFileName,
              path: '',
              size: sourceResume.resumeMarkdown.length,
              extension: getFileExtension(sourceResume.originalFileName),
              extractedText: sourceResume.resumeMarkdown,
            }
          : null,
        markdown: sourceResume.resumeMarkdown,
        parseId: sourceResume.parseId ?? undefined,
        errorMessage: null,
      }))
    })
  }

  const handleDeleteSourceResume = async () => {
    const sourceResumeSummary = latestSourceResumeSummary
    if (!sourceResumeSummary) {
      await transitionToStep('resumeUpload', 'back')
      return
    }

    const confirmed = await new Promise<boolean>(resolve => {
      feedback.modal({
        title: '删除源简历？',
        content: '删除后需要重新上传或填写源简历，之后才能继续生成。',
        cancelText: '取消',
        confirmText: '删除',
        tone: 'danger',
        onConfirm: () => resolve(true),
        onCancel: () => resolve(false),
      })
    })

    if (!confirmed) {
      return
    }

    await transitionToStep('resumeUpload', 'back', () => {
      setIsSavingCurrentStep(true)
      setResumeUploadState(createInitialResumeUploadState())
    })

    try {
      await useSourceResumeStore
        .getState()
        .deleteLatestSourceResume(sourceResumeSummary.id)
      setWorkspaceSourceResume('')
      feedback.success('请上传新的源简历', {duration: 1400})
    } catch (error) {
      console.error('delete source resume failed', error)
      await transitionToStep('resumeSummary')
      feedback.error(error instanceof Error ? error.message : '删除源简历失败，请重试')
    } finally {
      setIsSavingCurrentStep(false)
    }
  }

  const handlePickResumeFile = async () => {
    const requestId = uploadRequestRef.current + 1
    uploadRequestRef.current = requestId

    try {
      const {pickAndParseResumeFile} = await import('@/utils/resume-file-upload')
      const parsedFile = await pickAndParseResumeFile({
        isActive: () => uploadRequestRef.current === requestId,
        beforePdfUpload: isAuthenticated ? undefined : ensureGuestGenerationSession,
        onFileSelected: selectedFile => {
          const pendingFile: UploadedResumeFile = {
            name: selectedFile.name,
            path: selectedFile.path,
            size: selectedFile.size,
            sizeLabel: formatResumeFileSize(selectedFile.size),
            extension: selectedFile.extension,
          }

          setResumeUploadState(previous => ({
            ...previous,
            status: 'uploading',
            progress: 0,
            parseId: undefined,
            file: pendingFile,
            errorMessage: null,
          }))
        },
        onProgress: progress => {
          setResumeUploadState(previous => ({
            ...previous,
            progress,
          }))
        },
      })

      if (!parsedFile || uploadRequestRef.current !== requestId) {
        return
      }

      const uploadedFile: UploadedResumeFile = {
        name: parsedFile.name,
        path: parsedFile.path,
        size: parsedFile.size,
        sizeLabel: formatResumeFileSize(parsedFile.size),
        extension: parsedFile.extension,
        extractedText: parsedFile.extractedText,
      }

      setResumeUploadState(previous => ({
        ...previous,
        status: 'success',
        progress: 100,
        file: uploadedFile,
        markdown: parsedFile.extractedText,
        parseId: parsedFile.parseId,
        errorMessage: null,
      }))

      track('click_upload_resume', {parse_id: parsedFile.parseId, extension: parsedFile.extension})
      feedback.success(`${parsedFile.name} 已上传`)
    } catch (error) {
      if (isResumeFileUploadCancelled(error)) {
        return
      }

      const message = error instanceof Error ? error.message : '上传失败，请重试'
      const uploadCardMessage = message.startsWith('仅支持') || message.startsWith('文件不能超过')
        ? '上传失败'
        : message
      console.error('resume upload failed', error)
      setResumeUploadState(previous => ({
        ...previous,
        status: 'error',
        progress: 0,
        parseId: undefined,
        file: null,
        errorMessage: uploadCardMessage,
      }))
      feedback.error(message)
    }
  }

  const handlePickJobAttachment = async () => {
    if (jobDescriptionState.attachmentStatus === 'uploading') {
      return
    }

    try {
      const {
        getJobDescriptionFileValidationMessage,
        parseJobDescriptionAttachment,
        pickJobDescriptionFile,
      } = await import('./utils/jobDescriptionAttachment')
      const selectedFile = await pickJobDescriptionFile()
      if (!selectedFile) {
        return
      }

      const validationMessage = getJobDescriptionFileValidationMessage(selectedFile)

      if (validationMessage) {
        setJobDescriptionState(previous => ({
          ...previous,
          inputMode: 'upload',
          attachmentStatus: 'error',
          attachmentProgress: 0,
          attachment: null,
          parseId: undefined,
          attachmentErrorMessage: validationMessage,
        }))
        feedback.error(validationMessage)
        return
      }

      const requestId = jobAttachmentRequestRef.current + 1
      jobAttachmentRequestRef.current = requestId

      setJobDescriptionState(previous => ({
        ...previous,
        inputMode: 'upload',
        attachmentStatus: 'uploading',
        attachmentProgress: 8,
        attachment: null,
        parseId: undefined,
        attachmentErrorMessage: null,
      }))
      startJobAttachmentProgress(requestId)

      await wait(120)
      if (jobAttachmentRequestRef.current !== requestId) {
        return
      }

      setJobDescriptionState(previous => ({
        ...previous,
        attachmentProgress: Math.max(previous.attachmentProgress, 28),
      }))

      const parsedAttachment = await parseJobDescriptionAttachment(selectedFile)
      if (jobAttachmentRequestRef.current !== requestId) {
        return
      }
      stopJobAttachmentProgress()

      setJobDescriptionState(previous => ({
        ...previous,
        attachmentStatus: 'success',
        attachmentProgress: 100,
        attachment: parsedAttachment.attachment,
        parseId: parsedAttachment.parseId,
        inputMode: 'manual',
        content: parsedAttachment.content,
        companyName:
          previous.companyName.trim() ||
          parsedAttachment.companyName,
        positionName: previous.positionName.trim() || parsedAttachment.positionName,
        baseLocation: previous.baseLocation.trim() || parsedAttachment.baseLocation,
        attachmentErrorMessage: null,
      }))

      track('click_upload_jd_attachment', {parse_id: parsedAttachment.parseId})
      feedback.success(`${selectedFile.name} 已解析，可继续编辑`)
    } catch (error) {
      if (isResumeFileUploadCancelled(error)) {
        return
      }

      const message = error instanceof Error ? error.message : '文件读取失败，请重试'
      console.error('job description attachment failed', error)
      stopJobAttachmentProgress()
      setJobDescriptionState(previous => ({
        ...previous,
        inputMode: 'upload',
        attachmentStatus: 'error',
        attachmentProgress: 0,
        attachment: null,
        parseId: undefined,
        attachmentErrorMessage: message,
      }))
      feedback.error(message)
    }
  }

  const handlePrimaryAction = async () => {
    if (currentStep === 'resumeSummary' && !(isLandingFlow && shouldAutoGenerateLanding)) {
      if (!latestSourceResume) {
        await transitionToStep('resumeUpload', 'back')
        return true
      }

      await transitionToStep('jobDescription')
      return true
    }

    if (!canSaveCurrentStep && !(isLandingFlow && shouldAutoGenerateLanding)) {
      feedback.message(
        currentStep === 'resumeUpload'
          ? '请先填写或整理 Markdown 简历'
          : '请先上传岗位描述截图，或输入目标岗位描述',
        {duration: 2200},
      )
      return false
    }

    if (isSavingCurrentStep) {
      return false
    }

    if (currentStep === 'resumeUpload' && !(isLandingFlow && shouldAutoGenerateLanding)) {
      setIsSavingCurrentStep(true)

      try {
        const {sourceResumeApi} = await import('@/services/sourceResume')
        const payload = buildSourceResumePayload(
          resumeUploadState.markdown,
          resumeUploadState.file,
        )
        const savedSourceResume = await sourceResumeApi.saveSourceResume({
          title: payload.title,
          resume_markdown: payload.resumeMarkdown,
          source_type: payload.sourceType,
          parse_id: payload.sourceType === 'file' ? resumeUploadState.parseId ?? null : null,
          original_file_name: payload.originalFileName,
        })

        setWorkspaceSourceResume(payload.resumeMarkdown)
        await useSourceResumeStore
          .getState()
          .setLatestSourceResume(savedSourceResume)

        feedback.success('源简历已保存', {duration: 1200})

        await transitionToStep('resumeSummary')
        return true
      } catch (error) {
        console.error('save source resume failed', error)
        feedback.error('源简历保存失败，请重试')
        return false
      } finally {
        setIsSavingCurrentStep(false)
      }
    }

    if (isHistoryEditMode && editHistoryId) {
      const history = editingHistory
      if (!history) {
        feedback.message('简历信息还在加载中')
        return false
      }

      setIsSavingCurrentStep(true)

      track('click_history_update', {history_id: editHistoryId})
      try {
        const jdText = buildJobDescriptionPayload(jobDescriptionState)
        const company = jobDescriptionState.companyName.trim() || history.company
        const position = jobDescriptionState.positionName.trim() || history.position
        const location = jobDescriptionState.baseLocation.trim()
        const resumeContent = history.resultContext?.resumeContent || history.resumeContent

        await useHistoryStore.getState().updateHistory(editHistoryId, {
          company,
          position,
          jdContent: jdText,
          resultContext: {
            company,
            position,
            ...(location ? {location} : {}),
            resumeContent,
            ...(history.resultContext?.resumeParseId ? {resumeParseId: history.resultContext.resumeParseId} : {}),
            jdContent: jdText,
            ...(jobDescriptionState.parseId ? {jdParseId: jobDescriptionState.parseId} : {}),
          },
        })

        feedback.success('信息已更新', {duration: 1200})
        await route.replace(routePaths.result, {
          id: editHistoryId,
          fromCard: 1,
        })
        return true
      } catch (error) {
        console.error('update history resume failed', error)
        feedback.error(error instanceof Error ? error.message : '更新信息失败，请重试')
        return false
      } finally {
        setIsSavingCurrentStep(false)
      }
    }

    setIsSavingCurrentStep(true)
    const requestId = generationRequestRef.current + 1
    const requestOwnerId = useAuthStore.getState().session?.user.id
    let requestPrincipal: GenerationTaskPrincipal = requestOwnerId ? 'user' : 'guest'
    const generationSeed = createGenerationRequestId()
    generationRequestRef.current = requestId
    backgroundNavigationRef.current = false
    generationTaskRef.current = null
    generationTaskStatusRef.current = null
    const workspaceRunId = resumeWorkspaceActions.startGeneration('analyzing')
    workspaceGenerationRunRef.current = workspaceRunId
    setGenerationError(null)

    try {
      // Landing must analyze the resume explicitly selected in the onboarding deck.
      let resolvedSourceResume = latestSourceResume
      if (!isLandingFlow && !resolvedSourceResume?.resumeMarkdown.trim()) {
        await loadLatestSourceResume({force: true})
        resolvedSourceResume = useSourceResumeStore.getState().latestSourceResume
      }
      const resumeMarkdown = isLandingFlow
        ? landingResume?.markdown.trim() || ''
        : resolvedSourceResume?.resumeMarkdown.trim() ||
          workspaceSourceResume.trim() ||
          resumeUploadState.markdown.trim()
      const resumeParseId = isLandingFlow ? landingResume?.parseId
        : resolvedSourceResume?.resumeMarkdown.trim() ? resolvedSourceResume.parseId ?? undefined
        : resumeUploadState.markdown.trim() === resumeMarkdown ? resumeUploadState.parseId : undefined
      const jdParseId = jobDescriptionState.parseId || (isLandingFlow ? landingJob?.parseId : undefined)
      const parseTrace = {
        ...(resumeParseId ? {resumeParseId} : {}),
        ...(isAuthenticated && jdParseId ? {jdParseId} : {}),
      }
      const jdText = buildJobDescriptionPayload(jobDescriptionState)

      if (!resumeMarkdown) {
        throw new Error('源简历内容不存在')
      }

      setGenerationState(
        buildGenerationState({
          latestSourceResumeTitle: isLandingFlow
            ? landingResume?.title
            : resolvedSourceResume?.title,
          fallbackResumeFileName: isLandingFlow
            ? landingResume?.fileName
            : resolvedSourceResume?.originalFileName,
          jobDescriptionState,
          cardSeed: generationSeed,
        }),
      )

      setWorkspaceSourceResume(resumeMarkdown)
      setWorkspaceJobDescription(jdText)

      if (requestPrincipal === 'guest' && !isLandingFlow && await isLocalRuntimeEnvironment()) requestPrincipal = 'user'
      if (requestPrincipal === 'guest') await ensureGuestGenerationSession()
      if (generationRequestRef.current !== requestId || useAuthStore.getState().session?.user.id !== requestOwnerId) return false

      const presetJdId = isLandingFlow ? landingJob?.id || 'software' : undefined
      const taskPrincipal = requestPrincipal
      const principalKey = getGenerationTaskSessionKey(taskPrincipal)
      const task = await generationTasksApi.create({
        request_id: generationSeed,
        resume_markdown: resumeMarkdown,
        ...(!presetJdId ? {jd_text: jdText} : {}),
        ...(presetJdId ? {preset_jd_id: presetJdId, landing: true} : {}),
        ...(resumeParseId ? {resume_parse_id: resumeParseId} : {}),
        ...(taskPrincipal === 'user' && jdParseId ? {jd_parse_id: jdParseId} : {}),
        company: jobDescriptionState.companyName.trim(),
        position: jobDescriptionState.positionName.trim(),
        location: jobDescriptionState.baseLocation.trim(),
      }, taskPrincipal)
      if (getGenerationTaskSessionKey(taskPrincipal) !== principalKey || generationRequestRef.current !== requestId) {
        if (generationRequestRef.current !== requestId) {
          void generationTasksApi.action(task.id, 'cancel', taskPrincipal).catch(() => undefined)
        }
        return false
      }
      taskPrincipalFromTaskIdRef.current.set(task.id, taskPrincipal)
      useBackgroundGenerationStore.getState().upsert(task)
      track('click_generate', {
        task_id: task.id,
        flow: isLandingFlow ? 'landing' : 'create',
        company: jobDescriptionState.companyName.trim(),
        position: jobDescriptionState.positionName.trim(),
      })

      if (generationRequestRef.current !== requestId) {
        if (task.status === 'queued' || task.status === 'running') {
          void generationTasksApi.action(task.id, 'cancel', taskPrincipal)
            .then(cancelled => useBackgroundGenerationStore.getState().upsert(cancelled))
            .catch(() => feedback.error('取消失败，请在首页查看任务'))
        }
        return false
      }

      generationTaskRef.current = task.id
      taskPrincipalFromTaskIdRef.current.set(task.id, taskPrincipal)
      generationTaskStatusRef.current = task.status
      let observedTask = task
      const notifyTaskUpdateRef: {current: (() => void) | null} = {current: null}
      let taskSyncError: unknown = null
      const consumeTask = (next: GenerationTask) => {
        if (generationRequestRef.current !== requestId || getGenerationTaskSessionKey(taskPrincipal) !== principalKey) return
        if (next.id !== task.id || (next.version ?? 0) < (observedTask.version ?? 0)) return
        observedTask = next
        useBackgroundGenerationStore.getState().upsert(next)
        generationTaskStatusRef.current = next.status
        const phase = next.substage || (next.stage === 'analysis'
          ? 'resume_analysis'
          : next.stage === 'matching' ? 'matching' : next.stage === 'optimized'
            ? 'generation' : next.stage === 'interview' ? 'interview' : 'saving')
        setGenerationState(previous => previous ? {...previous, phase} : previous)
        if (next.substage === 'job_analysis' || next.substage === 'matching') {
          resumeWorkspaceActions.transitionGeneration(workspaceRunId, 'matching')
        }
        notifyTaskUpdateRef.current?.()
      }
      consumeTask(task)
      const retainTaskSync = () => retainGenerationTaskSync({
        taskId: task.id,
        principal: taskPrincipal,
        onTask: consumeTask,
        onError: error => {
          if (generationRequestRef.current !== requestId || getGenerationTaskSessionKey(taskPrincipal) !== principalKey) return
          taskSyncError = error
          notifyTaskUpdateRef.current?.()
        },
        onSessionInvalid: () => {
          if (generationRequestRef.current !== requestId) return
          taskSyncError = new Error('生成任务会话已失效')
          notifyTaskUpdateRef.current?.()
        },
        isTaskActive: candidate => candidate.status === 'queued' || candidate.status === 'running',
      })
      resumeGenerationSyncRef.current = () => {
        releaseGenerationSyncRef.current?.()
        releaseGenerationSyncRef.current = retainTaskSync()
      }
      resumeGenerationSyncRef.current()
      const waitForTaskUpdate = () => new Promise<void>(resolve => {
        const finish = () => {
          notifyTaskUpdateRef.current = null
          wakeGenerationRef.current = null
          resolve()
        }
        notifyTaskUpdateRef.current = finish
        wakeGenerationRef.current = finish
      })

      try {
        while (generationRequestRef.current === requestId && getGenerationTaskSessionKey(taskPrincipal) === principalKey) {
          if (backgroundNavigationRef.current) {
            await wait(200)
            continue
          }

          const currentTask = observedTask
          if (currentTask.status === 'failed') {
            throw new Error(currentTask.error || '生成失败，请重试')
          }
          if (currentTask.status === 'cancelled') return false

          if (currentTask.progress?.matching === 'done') {
            const {task: resultTask, history} = await generationTasksApi.result(currentTask.id, taskPrincipal)
            if (generationRequestRef.current !== requestId || getGenerationTaskSessionKey(taskPrincipal) !== principalKey) return false
            consumeTask(resultTask)

            const analysis = history?.processResult?.analysis
            const matching = history?.processResult?.matching
            if (analysis && matching) {
              const processResult = buildInitialProcessResult(analysis, matching)
              setWorkspaceAnalysis(processResult.analysis)
              setWorkspaceMatching(processResult.matching)
              const resolvedCompanyName = jobDescriptionState.companyName.trim() || history?.company || ''
              const resolvedPositionName = jobDescriptionState.positionName.trim() || history?.position || ''
              const resolvedBaseLocation = jobDescriptionState.baseLocation.trim() || history?.resultContext?.location || ''
              const initialResultSession: LatestResultSession = {
                result: processResult,
                context: {
                  company: resolvedCompanyName,
                  position: resolvedPositionName,
                  location: resolvedBaseLocation,
                  resumeContent: resumeMarkdown,
                  jdContent: jdText,
                  ...parseTrace,
                  ...(presetJdId ? {presetJdId} : {}),
                },
                progress: {
                  analysis: 'done',
                  matching: 'done',
                  optimized: 'pending',
                  interview: 'pending',
                },
                generationJobId: currentTask.id,
                generationPrincipal: taskPrincipal,
                ...(taskPrincipal === 'user' && history?.id && !/^(?:JOB|GUEST)-/.test(history.id)
                  ? {originHistoryId: history.id} : {}),
              }
              await saveLatestResultSession(initialResultSession)
              if (generationRequestRef.current !== requestId || getGenerationTaskSessionKey(taskPrincipal) !== principalKey) return false
              if (isLandingFlow) {
                track('landing_generation_success', {
                  company: resolvedCompanyName,
                  position: resolvedPositionName,
                })
                await storage.setItem('reffo.landing.seen', '1')
                if (generationRequestRef.current !== requestId || getGenerationTaskSessionKey(taskPrincipal) !== principalKey) return false
                useLandingFlowStore.getState().clear()
                await options.onLandingGenerationComplete?.(initialResultSession)
                return true
              }

              await route.navigate(routePaths.result, {
                ...(history?.id ? {id: history.id} : {}),
                jobId: currentTask.id,
                taskPrincipal,
              })
              return true
            }
          }

          if (taskSyncError) {
            throw taskSyncError instanceof Error ? taskSyncError : new Error('暂时无法获取任务进度')
          }
          await waitForTaskUpdate()
        }
        return false
      } finally {
        notifyTaskUpdateRef.current?.()
        releaseGenerationSyncRef.current?.()
        releaseGenerationSyncRef.current = null
        resumeGenerationSyncRef.current = null
      }
    } catch (error) {
      if (generationRequestRef.current !== requestId) {
        return false
      }
      const message = error instanceof Error ? error.message : '生成失败，请重试'
      resumeWorkspaceActions.failGeneration(workspaceRunId, message)
      if (isLandingFlow) {
        track('landing_generation_failed')
      }
      setGenerationError(/ChunkLoadError|Loading (?:CSS )?chunk|Failed to fetch dynamically imported module/i.test(message)
        ? '页面资源加载失败，请检查连接后重试；如仍失败，请刷新页面。'
        : message)
      console.error('process resume failed', error)
      feedback.error(message)
      return false
    } finally {
      if (generationRequestRef.current === requestId) {
        setGenerationState(null)
        setIsSavingCurrentStep(false)
      }
    }
  }

  useEffect(() => {
    const resumeMarkdown = isLandingFlow
      ? landingResume?.markdown.trim() || ''
      : latestSourceResume?.resumeMarkdown.trim() ||
        workspaceSourceResume.trim() ||
        resumeUploadState.markdown.trim()
    const jobDescription = isLandingFlow
      ? landingJob?.content || jobDescriptionState.content
      : jobDescriptionState.content

    if (
      !shouldAutoGenerateLanding ||
      autoGenerateStartedRef.current ||
      (!isLandingFlow && currentStep !== 'jobDescription') ||
      (!isLandingFlow && !hasResolvedLatestSourceResume) ||
      !resumeMarkdown ||
      !jobDescription.trim()
    ) {
      return
    }

    autoGenerateStartedRef.current = true
    void handlePrimaryAction()
  }, [
    currentStep,
    handlePrimaryAction,
    hasResolvedLatestSourceResume,
    isLandingFlow,
    jobDescriptionState.content,
    landingResume?.id,
    landingResume?.markdown,
    latestSourceResume?.id,
    latestSourceResume?.resumeMarkdown,
    resumeUploadState.markdown,
    shouldAutoGenerateLanding,
  ])

  useDidHide(() => {
    releaseGenerationSyncRef.current?.()
    releaseGenerationSyncRef.current = null
  })
  useDidShow(() => resumeGenerationSyncRef.current?.())

  const handleCancelGeneration = () => {
    generationRequestRef.current += 1
    releaseGenerationSyncRef.current?.()
    releaseGenerationSyncRef.current = null
    resumeGenerationSyncRef.current = null
    wakeGenerationRef.current?.()
    track('click_cancel_generation', {task_id: generationTaskRef.current})
    backgroundNavigationRef.current = false
    const taskId = generationTaskRef.current
    const taskStatus = generationTaskStatusRef.current
    if (taskId && (taskStatus === 'queued' || taskStatus === 'running')) {
      void generationTasksApi.action(taskId, 'cancel', taskPrincipalFromTaskIdRef.current.get(taskId) ?? 'user').then(task => useBackgroundGenerationStore.getState().upsert(task))
        .catch(() => feedback.error('取消失败，请在首页查看任务'))
    }
    generationTaskRef.current = null
    generationTaskStatusRef.current = null
    if (workspaceGenerationRunRef.current != null) {
      resumeWorkspaceActions.cancelGeneration(workspaceGenerationRunRef.current)
      workspaceGenerationRunRef.current = null
    }
    setGenerationState(null)
    setGenerationError(null)
    setIsSavingCurrentStep(false)
  }

  const handleContinueInBackground = async () => {
    if (!generationState || backgroundNavigationRef.current) {
      return
    }
    const taskId = generationTaskRef.current
    if (!taskId) {
      feedback.message('正在提交生成任务，请稍候')
      return
    }
    track('click_background_generation', {task_id: taskId})
    const requestId = generationRequestRef.current
    backgroundNavigationRef.current = true
    try {
      const task = await generationTasksApi.action(taskId, 'background', taskPrincipalFromTaskIdRef.current.get(taskId) ?? 'user')
      if (generationRequestRef.current !== requestId || !backgroundNavigationRef.current) {
        return
      }
      useBackgroundGenerationStore.getState().upsert(task)
      await route.reset(routePaths.home, {backgroundTaskId: taskId})
      if (generationRequestRef.current !== requestId) return
      generationRequestRef.current += 1
      generationTaskRef.current = null
      generationTaskStatusRef.current = null
      if (workspaceGenerationRunRef.current != null) {
        resumeWorkspaceActions.cancelGeneration(workspaceGenerationRunRef.current)
        workspaceGenerationRunRef.current = null
      }
      setGenerationState(null)
      setIsSavingCurrentStep(false)
    } catch (error) {
      if (generationRequestRef.current === requestId) {
        backgroundNavigationRef.current = false
        feedback.error(error instanceof Error ? error.message : '返回首页失败，请重试')
      }
    }
  }


  const handleDeleteHistoryResume = async () => {
    if (!isHistoryEditMode || !editHistoryId) {
      return false
    }

    setIsSavingCurrentStep(true)

    try {
      await useHistoryStore.getState().deleteHistory(editHistoryId)
      feedback.success('简历已删除', {duration: 1200})
      return true
    } catch (error) {
      console.error('delete history resume failed', error)
      feedback.error(error instanceof Error ? error.message : '删除简历失败，请重试')
      return false
    } finally {
      setIsSavingCurrentStep(false)
    }
  }

  const handleReturnHome = () => {
    return route.reset(routePaths.home)
  }

  const handleClose = () => {
    if (generationState || (generationTaskRef.current &&
      (generationTaskStatusRef.current === 'queued' || generationTaskStatusRef.current === 'running'))) {
      handleCancelGeneration()
    }
    if (isLandingFlow) {
      useLandingFlowStore.getState().clear()
    }
    void route.back()
  }

  const handleLandingSkip = async () => {
    await storage.setItem('reffo.landing.seen', '1')
    useLandingFlowStore.getState().clear()
    await route.reset(routePaths.home)
  }

  const resumeUploadViewState: ResumeUploadStepState = {
    ...resumeUploadState,
    file: resumeUploadState.file
      ? {
          ...resumeUploadState.file,
          sizeLabel: formatResumeFileSize(resumeUploadState.file.size),
        }
      : null,
  }

  return {
    currentStep,
    currentStepMeta,
    primaryActionLabel,
    resumeUploadState: resumeUploadViewState,
    resumeSummaryState,
    jobDescriptionState,
    generationState,
    generationError,
    isHistoryEditMode,
    editingHistoryCard,
    canSaveCurrentStep,
    isSavingCurrentStep,
    handlePickResumeFile,
    handleRemoveResumeFile,
    handleEditSourceResume,
    handleDeleteSourceResume,
    handleResumeMarkdownChange,
    handleJobDescriptionChange,
    handleJobCompanyNameChange,
    handleJobPositionNameChange,
    handleJobLocationChange,
    handleJobInputModeChange,
    handlePickJobAttachment,
    handlePrimaryAction,
    handleDeleteHistoryResume,
    handleReturnHome,
    handleCancelGeneration,
    handleContinueInBackground,
    handleClose,
    isLandingFlow,
    handleLandingSkip,
  }
}
