import React from 'react'
import {act, fireEvent, render, screen, waitFor} from '@testing-library/react'
import Taro, {useRouter} from '@tarojs/taro'
import {parseApi} from '@/services/parse'
import {resumeApi} from '@/services/resume'
import {sourceResumeApi} from '@/services/sourceResume'
import {
  generationTasksApi,
  subscribeGenerationTaskEvents,
  type GenerationTask,
  type GenerationTaskStreamHandlers,
} from '@/services/backgroundGeneration'
import {useAuthStore, useLandingFlowStore, useResumeWorkspaceStore, useSourceResumeStore} from '@/store'
import {saveLatestResultSession} from '@/utils/result-session'
import CreatePage from '../index'
import {usePageModel} from '../usePageModel'
import LandingAnalysisPageView from '@/pages/landing-analysis/PageView.h5'
import {GENERATION_PRESENTATION_DURATION_MS} from '../constants/generationPresentation'
import {RequestError} from '@/utils/request'

const defaultProcessResult = {
  analysis: {
    quality_score: 87,
    strengths: [],
    weaknesses: [],
    suggestions: [],
    capability_summary: '',
    structured_resume: {
      personal_info: {name: 'Jeremy Smith'},
      education: [],
      experience: [],
      projects: [],
      skills: {hard_skills: [], soft_skills: []},
    },
  },
  matching: {
    match_score: 91,
    hard_requirements_match: [],
    skill_match: {
      matched_skills: ['React', 'TypeScript'],
      missing_skills: [],
      match_percentage: 91,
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
    optimized_resume: '# Jeremy Smith\n\n## Optimized',
    changes_summary: [],
    improvement_score: 4,
  },
  interview: {
    questions: [],
    story_recommendations: [],
    follow_up_questions: [],
  },
}

const DEFAULT_GENERATION_TASK_ID = '11111111-1111-4111-8111-111111111111'

function createGenerationTask(overrides: Partial<GenerationTask> = {}): GenerationTask {
  return {
    id: DEFAULT_GENERATION_TASK_ID,
    status: 'completed' as const,
    stage: 'saving' as const,
    background: false,
    read_at: null,
    confirmed_at: null,
    history_id: 'JD2026101300001',
    company: '目标公司',
    position: '目标岗位',
    location: '',
    score: 91,
    error: null,
    created_at: '2026-10-13T12:00:00.000Z',
    updated_at: '2026-10-13T12:00:01.000Z',
    ...overrides,
  }
}

function createDeferredPromise<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve
    reject = nextReject
  })

  return {promise, resolve, reject}
}

jest.mock('expo-image-picker', () => ({
  MediaTypeOptions: {
    Images: 'Images',
  },
  requestMediaLibraryPermissionsAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
}))

jest.mock('expo-file-system', () => ({
  getInfoAsync: jest.fn(),
}))

jest.mock('@/services/sourceResume', () => ({
  sourceResumeApi: {
    saveSourceResume: jest.fn(),
    getLatestSourceResume: jest.fn(),
    deleteSourceResume: jest.fn(),
  },
}))

jest.mock('@/services/parse', () => ({
  documentParseId: jest.requireActual('@/services/parse').documentParseId,
  parseApi: {
    parseJobDescriptionImage: jest.fn(),
    parseResumeFile: jest.fn(),
  },
}))

jest.mock('@/services/resume', () => ({
  resumeApi: {
    analyzeResume: jest.fn(),
    matchResume: jest.fn(),
  },
}))

jest.mock('@/services/backgroundGeneration', () => ({
  generationTasksApi: {
    create: jest.fn(),
    list: jest.fn(),
    get: jest.fn(),
    action: jest.fn(),
  },
  subscribeGenerationTaskEvents: jest.fn(() => jest.fn()),
  createGenerationRequestId: jest.fn(() => '22222222-2222-4222-8222-222222222222'),
}))

jest.mock('@/services/runtime-config', () => ({
  isLocalRuntimeEnvironment: jest.fn(async () => false),
}))

jest.mock('@/utils/result-session', () => ({
  saveLatestResultSession: jest.fn(),
}))

jest.mock('react-native', () => {
  const MockStatusBar = () => null
  ;(MockStatusBar as any).currentHeight = 0
  const MockView = ({children, ...props}: any) => <div {...props}>{children}</div>
  const createAnimation = () => ({
    start: (callback?: (result: {finished: boolean}) => void) =>
      callback?.({finished: true}),
    stop: jest.fn(),
  })
  class MockAnimatedValue {
    private value: number

    constructor(initialValue: number) {
      this.value = initialValue
    }

    setValue = (nextValue: number) => {
      this.value = nextValue
    }

    interpolate = () => this.value
  }

  return {
    Platform: {
      OS: 'ios',
    },
    StatusBar: MockStatusBar,
    View: MockView,
    Animated: {
      Value: MockAnimatedValue,
      View: MockView,
      timing: createAnimation,
      spring: createAnimation,
      parallel: createAnimation,
      sequence: createAnimation,
      loop: createAnimation,
    },
    Easing: {
      out: (value: unknown) => value,
      cubic: 'cubic',
      linear: 'linear',
    },
    StyleSheet: {
      create: (styles: Record<string, unknown>) => styles,
      absoluteFill: {},
      absoluteFillObject: {},
    },
    useWindowDimensions: () => ({
      width: 393,
      height: 852,
    }),
  }
})

describe('CreatePage', () => {
  const mockChooseMessageFile = Taro.chooseMessageFile as jest.Mock
  const mockNavigateBack = Taro.navigateBack as jest.Mock
  const mockNavigateTo = Taro.navigateTo as jest.Mock
  const mockReLaunch = Taro.reLaunch as jest.Mock
  const mockShowToast = Taro.showToast as jest.Mock
  const mockShowModal = Taro.showModal as jest.Mock
  const mockReadFile = jest.fn()
  const mockUseRouter = useRouter as jest.Mock
  const mockSaveSourceResume = sourceResumeApi.saveSourceResume as jest.Mock
  const mockGetLatestSourceResume = sourceResumeApi.getLatestSourceResume as jest.Mock
  const mockDeleteSourceResume = sourceResumeApi.deleteSourceResume as jest.Mock
  const mockParseJobDescriptionImage = parseApi.parseJobDescriptionImage as jest.Mock
  const mockParseResumeFile = parseApi.parseResumeFile as jest.Mock
  const mockAnalyzeResume = resumeApi.analyzeResume as jest.Mock
  const mockMatchResume = resumeApi.matchResume as jest.Mock
  const mockCreateGenerationTask = generationTasksApi.create as jest.Mock
  const mockGetGenerationTask = generationTasksApi.get as jest.Mock
  const mockGenerationTaskAction = generationTasksApi.action as jest.Mock
  const mockSubscribeGenerationTaskEvents = subscribeGenerationTaskEvents as jest.MockedFunction<typeof subscribeGenerationTaskEvents>
  const mockSaveLatestResultSession = saveLatestResultSession as jest.Mock
  const mockExpoImagePicker = jest.requireMock('expo-image-picker') as {
    requestMediaLibraryPermissionsAsync: jest.Mock
    launchImageLibraryAsync: jest.Mock
  }
  const mockExpoFileSystem = jest.requireMock('expo-file-system') as {
    getInfoAsync: jest.Mock
  }

  const renderPage = async () => {
    await act(async () => {
      render(<CreatePage />)
      await Promise.resolve()
    })
  }

  const expectJobDescriptionInputValue = (value: string) => {
    expect((screen.getByTestId('job-description-input') as HTMLTextAreaElement).value)
      .toBe(value)
  }

  const expectJobCompanyInputValue = (value: string) => {
    expect((screen.getByTestId('job-company-input') as HTMLInputElement).value)
      .toBe(value)
  }

  const expectJobPositionInputValue = (value: string) => {
    expect((screen.getByTestId('job-position-input') as HTMLInputElement).value)
      .toBe(value)
  }

  const expectJobLocationInputValue = (value: string) => {
    expect((screen.getByTestId('job-location-input') as HTMLInputElement).value)
      .toBe(value)
  }

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useRealTimers()
    mockUseRouter.mockReturnValue({params: {}})
    useResumeWorkspaceStore.getState().reset()
    useLandingFlowStore.getState().clear()
    useSourceResumeStore.getState().reset()
    useAuthStore.setState({
      session: {
        accessToken: 'test-token',
        user: {id: 'test-user', email: 'test@example.com'},
      },
      initialized: true,
    })
    ;(Taro as any).chooseMessageFile = mockChooseMessageFile
    ;(Taro.getFileSystemManager as jest.Mock).mockReturnValue({
      readFile: mockReadFile,
    })
    mockReadFile.mockReset()
    mockExpoImagePicker.requestMediaLibraryPermissionsAsync.mockReset()
    mockExpoImagePicker.launchImageLibraryAsync.mockReset()
    mockExpoFileSystem.getInfoAsync.mockReset()
    mockGetLatestSourceResume.mockResolvedValue(null)
    mockShowModal.mockImplementation(options => {
      options.success?.({confirm: true, cancel: false})
      return Promise.resolve({confirm: true, cancel: false})
    })
    mockDeleteSourceResume.mockResolvedValue(undefined)
    mockParseJobDescriptionImage.mockResolvedValue({
      provider: 'glm-ocr',
      fileName: 'jd-shot.png',
      fileType: 'image',
      rawText: '岗位职责：负责增长平台体验优化',
      structured: {
        companyName: '',
        positionName: '',
        jdText: '岗位职责：负责增长平台体验优化',
        responsibilities: ['负责增长平台体验优化'],
        requirements: [],
      },
      warnings: [],
    })
    mockParseResumeFile.mockResolvedValue({
      provider: 'glm-ocr',
      fileName: 'Resume_MelvinKuffour.pdf',
      fileType: 'pdf',
      rawText: '# Melvin Kuffour\n\n## Experience\n- Built payment platform',
      markdown: '# Melvin Kuffour\n\n## Experience\n- Built payment platform',
      warnings: [],
    })
    mockSaveSourceResume.mockResolvedValue({
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual',
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    })
    mockAnalyzeResume.mockResolvedValue(defaultProcessResult.analysis)
    mockMatchResume.mockResolvedValue(defaultProcessResult.matching)
    mockCreateGenerationTask.mockResolvedValue(createGenerationTask())
    mockGetGenerationTask.mockResolvedValue(createGenerationTask())
    mockGenerationTaskAction.mockImplementation(async (id: string, action: string) =>
      createGenerationTask({id, background: action === 'background', status: action === 'cancel' ? 'cancelled' : 'completed'}),
    )
    mockSaveLatestResultSession.mockResolvedValue(undefined)
  })

  test('Landing 来源直接进入岗位页并显示教程栏', async () => {
    useLandingFlowStore.getState().startJobDescription({
      content: '负责核心产品体验优化',
      companyName: 'reffo 科技',
      positionName: 'UX 设计师',
      baseLocation: '上海',
    })

    await renderPage()

    expect(screen.getByText('跳过教程')).toBeTruthy()
    expect(screen.getByText('返回')).toBeTruthy()
    expect(screen.getByLabelText('教程进度')).toBeTruthy()
    expect(screen.getByText('选择')).toBeTruthy()
    expect(screen.getByText('目标岗位')).toBeTruthy()
    expectJobDescriptionInputValue('负责核心产品体验优化')
    expectJobCompanyInputValue('reffo 科技')
    expectJobPositionInputValue('UX 设计师')
    expectJobLocationInputValue('上海')
    expect(mockUseRouter().params).toEqual({})
  })

  test('Landing 提交岗位后自动进入分析并带来源跳转结果页', async () => {
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    const resumeParseId = '33333333-3333-4333-8333-333333333333'
    const jdParseId = '44444444-4444-4444-8444-444444444444'
    const selectedLandingResume = '# 小林\n\n## 项目经历\n- 使用 React 开发页面并参与接口联调'
    const deferred = createDeferredPromise<typeof defaultProcessResult.analysis>()
    mockAnalyzeResume.mockReturnValue(deferred.promise)
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    useLandingFlowStore.getState().selectResume({
      source: 'preset',
      id: 'landing-resume-engineer',
      parseId: resumeParseId,
      title: '小林的体验简历',
      markdown: selectedLandingResume,
    })
    useLandingFlowStore.getState().startJobDescription({
      id: 'engineer-software',
      source: 'preset',
      parseId: jdParseId,
      content: '负责核心产品体验优化',
      companyName: 'reffo 科技',
      positionName: '初级前端工程师',
      baseLocation: '上海',
    })
    mockUseRouter.mockReturnValue({params: {autoGenerate: '1'}})

    await renderPage()

    await waitFor(() => {
      expect(mockAnalyzeResume).toHaveBeenCalledWith(selectedLandingResume, {landing: true, resumeParseId, jdParseId})
    })

    await act(async () => {
      deferred.resolve(defaultProcessResult.analysis)
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(mockNavigateTo).toHaveBeenCalledWith({
        url: '/pages/landing-result/index',
      })
      expect(mockMatchResume).toHaveBeenCalledWith(defaultProcessResult.analysis, {presetJdId: 'engineer-software'}, {landing: true, resumeParseId, jdParseId})
      expect(mockSaveLatestResultSession).toHaveBeenCalledWith(expect.objectContaining({context: expect.objectContaining({resumeParseId, jdParseId})}))
    }, {timeout: GENERATION_PRESENTATION_DURATION_MS + 2500})
  })

  test('上传简历选岗后进行完整分析，再用选中岗位的令牌匹配并保存结果上下文', async () => {
    const analysis = defaultProcessResult.analysis
    const recommendationOptionToken = 'a'.repeat(64)
    const flow = useLandingFlowStore.getState()
    flow.selectResume({source: 'upload', id: 'landing-upload', title: '示例.md', markdown: '# 示例\n维护经营指标和 SQL 看板'})
    flow.startJobDescription({
      source: 'dynamic', id: 'dynamic-horizontal', recommendationOptionToken,
      content: '负责数据产品的需求沟通与功能验收', companyName: '岗位样例', positionName: '数据产品运营', baseLocation: '未限定',
    })
    mockUseRouter.mockReturnValue({params: {autoGenerate: '1'}})
    await renderPage()
    await waitFor(() => expect(mockSaveLatestResultSession).toHaveBeenCalledWith(expect.objectContaining({
      context: expect.objectContaining({recommendationOptionToken, position: '数据产品运营'}),
    })))
    expect(mockAnalyzeResume).toHaveBeenCalledTimes(1)
    expect(mockAnalyzeResume).toHaveBeenCalledWith('# 示例\n维护经营指标和 SQL 看板', {landing: true})
    expect(mockAnalyzeResume.mock.invocationCallOrder[0]).toBeLessThan(mockMatchResume.mock.invocationCallOrder[0])
    expect(mockMatchResume).toHaveBeenCalledWith(analysis, {recommendationOptionToken}, {landing: true})
    expect(mockSaveLatestResultSession.mock.calls[0][0].context).not.toHaveProperty('presetJdId')
  })

  test('教程分析网络失败后保留选择并仅在点击重新生成时重试', async () => {
    const selectedResume = {
      source: 'preset' as const,
      id: 'landing-resume-engineer',
      title: '小林的体验简历',
      markdown: '# 小林\n\n## 实习经历\n- 使用 React 开发后台页面',
    }
    const selectedJob = {
      id: 'software',
      content: '岗位职责：使用 React 和 TypeScript 开发页面',
      companyName: '示例协作软件公司',
      positionName: '初级前端工程师',
      baseLocation: '上海',
    }
    const firstAnalysis = createDeferredPromise<typeof defaultProcessResult.analysis>()
    const retryAnalysis = createDeferredPromise<typeof defaultProcessResult.analysis>()
    const onComplete = jest.fn()
    const networkError = new RequestError('网络连接失败，请稍后重试', 'NETWORK_ERROR')
    const logError = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    mockAnalyzeResume
      .mockReturnValueOnce(firstAnalysis.promise)
      .mockReturnValueOnce(retryAnalysis.promise)
    useLandingFlowStore.getState().selectResume(selectedResume)
    useLandingFlowStore.getState().startJobDescription(selectedJob)

    function LandingAnalysisHarness() {
      const model = usePageModel({
        autoGenerateLanding: true,
        onLandingGenerationComplete: onComplete,
      })
      return <LandingAnalysisPageView {...model} embedded showLandingHeader={false} />
    }

    try {
      const {rerender} = render(<LandingAnalysisHarness />)

      await waitFor(() => {
        expect(mockAnalyzeResume).toHaveBeenCalledTimes(1)
      })
      expect(screen.getByTestId('create-analysis-stage')).toBeTruthy()

      await act(async () => {
        firstAnalysis.reject(networkError)
        await Promise.resolve()
      })

      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeTruthy()
        expect(screen.getByText('生成暂时中断')).toBeTruthy()
        expect(screen.getByText('重新生成')).toBeTruthy()
        expect(screen.queryByTestId('create-analysis-stage')).toBeNull()
      })
      expect(screen.getByText(networkError.message)).toBeTruthy()
      expect(useLandingFlowStore.getState().selectedResume).toEqual(selectedResume)
      expect(useLandingFlowStore.getState().selectedJob).toEqual(selectedJob)

      await act(async () => {
        rerender(<LandingAnalysisHarness />)
        await Promise.resolve()
      })

      expect(mockAnalyzeResume).toHaveBeenCalledTimes(1)
      expect(mockMatchResume).not.toHaveBeenCalled()
      expect(onComplete).not.toHaveBeenCalled()

      await act(async () => {
        fireEvent.click(screen.getByText('重新生成'))
        await Promise.resolve()
      })

      await waitFor(() => {
        expect(mockAnalyzeResume).toHaveBeenCalledTimes(2)
        expect(screen.queryByRole('alert')).toBeNull()
        expect(screen.getByTestId('create-analysis-stage')).toBeTruthy()
      })
      expect(mockAnalyzeResume).toHaveBeenNthCalledWith(2, selectedResume.markdown, {landing: true})

      await act(async () => {
        retryAnalysis.resolve(defaultProcessResult.analysis)
        await Promise.resolve()
      })

      await waitFor(() => {
        expect(onComplete).toHaveBeenCalledTimes(1)
      }, {timeout: GENERATION_PRESENTATION_DURATION_MS + 2500})
      expect(mockAnalyzeResume).toHaveBeenCalledTimes(2)
      expect(mockMatchResume).toHaveBeenCalledTimes(1)
      expect(mockMatchResume).toHaveBeenCalledWith(
        defaultProcessResult.analysis,
        {presetJdId: 'software'},
        {landing: true},
      )
      expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({
        result: expect.objectContaining({
          analysis: defaultProcessResult.analysis,
          matching: defaultProcessResult.matching,
        }),
        context: expect.objectContaining({
          company: selectedJob.companyName,
          position: selectedJob.positionName,
          location: selectedJob.baseLocation,
          resumeContent: selectedResume.markdown,
          jdContent: expect.stringContaining(selectedJob.content),
          presetJdId: 'software',
        }),
        progress: {
          analysis: 'done',
          matching: 'done',
          optimized: 'pending',
          interview: 'pending',
        },
      }))
      expect(mockSaveLatestResultSession).toHaveBeenCalledWith(onComplete.mock.calls[0][0])
      expect(mockCreateGenerationTask).not.toHaveBeenCalled()
    } finally {
      logError.mockRestore()
    }
  })

  test('应该渲染新的单页流程容器', async () => {
    await renderPage()

    expect(screen.getByText('编辑')).toBeTruthy()
    expect(screen.getByText('源简历')).toBeTruthy()
    expect(screen.getByText('上传源简历')).toBeTruthy()
    expect(screen.getByText('输入文字描述')).toBeTruthy()
    expect(screen.getByTestId('resume-markdown-input')).toBeTruthy()
    expect(screen.getByText('保存')).toBeTruthy()
  })

  test('未提供内容时保存按钮不可用', async () => {
    await renderPage()

    expect(screen.getByTestId('create-flow-primary-action').getAttribute('aria-disabled')).toBe('true')
    expect(mockShowToast).not.toHaveBeenCalled()
  })

  test('输入 markdown 后保存会进入源简历完成页', async () => {
    await renderPage()

    fireEvent.change(screen.getByTestId('resume-markdown-input'), {
      target: {value: '# Jeremy Smith\n\n## 工作经历\n- 负责电商平台和设计系统建设'},
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('create-flow-primary-action'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(mockSaveSourceResume).toHaveBeenCalledWith({
        title: 'Jeremy Smith',
        resume_markdown: '# Jeremy Smith\n\n## 工作经历\n- 负责电商平台和设计系统建设',
        source_type: 'manual',
        parse_id: null,
        original_file_name: 'Jeremy Smith.md',
      })
    })

    await waitFor(() => {
      expect(screen.getByText('源简历文件')).toBeTruthy()
      expect(screen.getByText('Jeremy Smith.md')).toBeTruthy()
      expect(screen.getByText('继续创建')).toBeTruthy()
    })
  })

  test('源简历完成页点击主按钮会进入岗位描述步骤', async () => {
    await renderPage()

    fireEvent.change(screen.getByTestId('resume-markdown-input'), {
      target: {value: '# Jeremy Smith\n\n## 工作经历\n- 负责电商平台和设计系统建设'},
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('create-flow-primary-action'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.getByText('源简历文件')).toBeTruthy()
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('create-flow-primary-action'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.getByText('目标岗位描述')).toBeTruthy()
      expect(screen.getByText('开始生成最佳简历')).toBeTruthy()
    })
  })

  test('源简历卡片点击后会回到上传步骤并带入历史内容', async () => {
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'resumeSummary'}})

    await renderPage()

    await waitFor(() => {
      expect(screen.getByTestId('resume-summary-card')).toBeTruthy()
    })

    fireEvent.click(screen.getByTestId('resume-summary-card'))

    await waitFor(() => {
      expect((screen.getByTestId('resume-markdown-input') as HTMLTextAreaElement).value).toBe(
        existingSourceResume.resumeMarkdown,
      )
      expect(screen.getByText('保存')).toBeTruthy()
    })
  })

  test.each(['success', 'missing'])('源简历删除 %s 后直接进入空白上传编辑页', async status => {
    if (status === 'missing') mockDeleteSourceResume.mockRejectedValue(new RequestError('源简历不存在或已删除', 'SOURCE_RESUME_NOT_FOUND', 404))
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'resumeSummary'}})

    await renderPage()

    await waitFor(() => {
      expect(screen.getByTestId('resume-summary-delete')).toBeTruthy()
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('resume-summary-delete'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(mockShowModal).toHaveBeenCalledWith(expect.objectContaining({title: '删除源简历？'}))
      expect(mockDeleteSourceResume).toHaveBeenCalledWith('source-resume-1')
      expect(screen.getByText('上传源简历')).toBeTruthy()
      expect(screen.getByText('保存')).toBeTruthy()
      expect((screen.getByTestId('resume-markdown-input') as HTMLTextAreaElement).value).toBe('')
      expect(screen.queryByText('源简历已删除')).toBeNull()
      expect(screen.queryByText('新的申请')).toBeNull()
    })
  })

  test('已有源简历时可通过路由直接进入 JD 步骤', async () => {
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'jobDescription'}})

    await renderPage()

    await waitFor(() => {
      expect(screen.getByText('新的')).toBeTruthy()
      expect(screen.getByText('申请')).toBeTruthy()
      expect(screen.getByText('目标岗位描述')).toBeTruthy()
    })
  })

  test('第二步提交创建后台任务并通过历史记录进入结果页', async () => {
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'jobDescription'}})

    await renderPage()

    fireEvent.change(screen.getByTestId('job-company-input'), {
      target: {value: 'OpenAI'},
    })
    fireEvent.change(screen.getByTestId('job-position-input'), {
      target: {value: '前端工程师'},
    })
    fireEvent.change(screen.getByTestId('job-description-input'), {
      target: {
        value: '负责复杂前端应用开发与架构设计，推动高质量交付并优化体验。',
      },
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('create-flow-primary-action'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(mockCreateGenerationTask).toHaveBeenCalledWith(expect.objectContaining({
        resume_markdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
        jd_text:
          '公司名称：OpenAI\n\n岗位名称：前端工程师\n\n负责复杂前端应用开发与架构设计，推动高质量交付并优化体验。',
        company: 'OpenAI',
        position: '前端工程师',
      }))
      expect(mockAnalyzeResume).not.toHaveBeenCalled()
      expect(mockSaveLatestResultSession).not.toHaveBeenCalled()
      expect(mockNavigateTo).toHaveBeenCalledWith({
        url: `/pages/result/index?id=JD2026101300001&jobId=${DEFAULT_GENERATION_TASK_ID}`,
      })
    }, {timeout: GENERATION_PRESENTATION_DURATION_MS + 2500})

    await waitFor(() => {
      expect(screen.getByText('开始生成最佳简历')).toBeTruthy()
    })
  })

  test('loading 三阶段完整播放后才进入结果页等待后续产物', async () => {
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    let streamHandlers: GenerationTaskStreamHandlers | null = null
    mockSubscribeGenerationTaskEvents.mockImplementation(handlers => {
      streamHandlers = handlers
      return jest.fn()
    })
    mockCreateGenerationTask.mockResolvedValue(createGenerationTask({
      status: 'running',
      stage: 'analysis',
      history_id: null,
      updated_at: '2026-10-13T12:00:01.000Z',
    }))
    mockGetGenerationTask.mockResolvedValue(createGenerationTask({
      status: 'running',
      stage: 'analysis',
      history_id: null,
      updated_at: '2026-10-13T12:00:01.000Z',
    }))
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'jobDescription'}})

    await renderPage()
    fireEvent.change(screen.getByTestId('job-company-input'), {
      target: {value: 'OpenAI'},
    })
    fireEvent.change(screen.getByTestId('job-position-input'), {
      target: {value: '前端工程师'},
    })
    fireEvent.change(screen.getByTestId('job-description-input'), {
      target: {value: '负责复杂前端应用开发与架构设计，推动高质量交付并优化体验。'},
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('create-flow-primary-action'))
      await Promise.resolve()
    })

    await waitFor(() => expect(streamHandlers).not.toBeNull())
    await act(async () => {
      streamHandlers?.onTask(createGenerationTask({
        status: 'running',
        stage: 'matching',
        history_id: 'JD2026101300001',
        updated_at: '2026-10-13T12:00:02.000Z',
      }))
      await Promise.resolve()
    })

    // 匹配未完成时先不进结果页：结果页第一步「岗位分析」需要匹配结果。
    expect(mockNavigateTo).not.toHaveBeenCalled()

    await act(async () => {
      streamHandlers?.onTask(createGenerationTask({
        status: 'running',
        stage: 'optimized',
        history_id: 'JD2026101300001',
        updated_at: '2026-10-13T12:00:03.000Z',
      }))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(mockNavigateTo).toHaveBeenCalledWith({
        url: `/pages/result/index?id=JD2026101300001&jobId=${DEFAULT_GENERATION_TASK_ID}`,
      })
    }, {timeout: GENERATION_PRESENTATION_DURATION_MS + 2500})
  })

  test('第二步提交后应先进入 AI 分析态并展示关键信息', async () => {
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    mockCreateGenerationTask.mockResolvedValueOnce(createGenerationTask({
      status: 'running',
      stage: 'analysis',
      history_id: null,
    }))
    mockGetGenerationTask.mockResolvedValue(createGenerationTask({
      status: 'running',
      stage: 'analysis',
      history_id: null,
    }))
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'jobDescription'}})

    await renderPage()

    fireEvent.change(screen.getByTestId('job-company-input'), {
      target: {value: 'OpenAI'},
    })
    fireEvent.change(screen.getByTestId('job-position-input'), {
      target: {value: '前端工程师'},
    })
    fireEvent.change(screen.getByTestId('job-description-input'), {
      target: {
        value: '负责复杂前端应用开发与架构设计，推动高质量交付并优化体验。',
      },
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('create-flow-primary-action'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.getByTestId('create-analysis-stage')).toBeTruthy()
      expect(screen.getByText('正在分析')).toBeTruthy()
      expect(mockCreateGenerationTask).toHaveBeenCalledWith(expect.objectContaining({
        resume_markdown: existingSourceResume.resumeMarkdown,
      }))
      expect(useResumeWorkspaceStore.getState().generationStatus).toBe('analyzing')
    })
  })

  test('生成进度由实时任务流驱动且仅校准一次当前状态', async () => {
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    let streamHandlers: GenerationTaskStreamHandlers | undefined
    mockSubscribeGenerationTaskEvents.mockImplementationOnce(handlers => {
      streamHandlers = handlers
      return jest.fn()
    })
    mockCreateGenerationTask.mockResolvedValueOnce(createGenerationTask({
      status: 'running',
      stage: 'analysis',
      history_id: null,
    }))
    mockGetGenerationTask.mockResolvedValue(createGenerationTask({
      status: 'running',
      stage: 'analysis',
      history_id: null,
    }))
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'jobDescription'}})

    await renderPage()
    fireEvent.change(screen.getByTestId('job-description-input'), {
      target: {value: '负责复杂前端应用开发与架构设计，推动高质量交付并优化体验。'},
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('create-flow-primary-action'))
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(streamHandlers).toBeTruthy()
    })

    await act(async () => {
      streamHandlers?.onOpen?.()
      streamHandlers?.onTask(createGenerationTask({
        status: 'completed',
        stage: 'saving',
        history_id: 'JD2026101300001',
        updated_at: '2026-10-13T12:00:02.000Z',
      }))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(mockGetGenerationTask).toHaveBeenCalledTimes(1)
      expect(mockNavigateTo).toHaveBeenCalledWith({
        url: `/pages/result/index?id=JD2026101300001&jobId=${DEFAULT_GENERATION_TASK_ID}`,
      })
    }, {timeout: GENERATION_PRESENTATION_DURATION_MS + 2500})
  })

  test('分析态取消后应取消任务且不跳转结果页', async () => {
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    mockCreateGenerationTask.mockResolvedValueOnce(createGenerationTask({
      status: 'running',
      stage: 'analysis',
      history_id: null,
    }))
    mockGetGenerationTask.mockResolvedValue(createGenerationTask({
      status: 'running',
      stage: 'analysis',
      history_id: null,
    }))
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'jobDescription'}})

    await renderPage()

    fireEvent.change(screen.getByTestId('job-description-input'), {
      target: {
        value: '负责复杂前端应用开发与架构设计，推动高质量交付并优化体验。',
      },
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('create-flow-primary-action'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.getByTestId('create-analysis-stage')).toBeTruthy()
      expect(mockCreateGenerationTask).toHaveBeenCalledWith(expect.objectContaining({
        resume_markdown: existingSourceResume.resumeMarkdown,
      }))
    })

    fireEvent.click(screen.getByTestId('analysis-cancel-action'))

    await waitFor(() => {
      expect(screen.queryByTestId('create-analysis-stage')).toBeNull()
      expect(useResumeWorkspaceStore.getState().generationStatus).toBe('idle')
    })

    await waitFor(() => {
      expect(mockGenerationTaskAction).toHaveBeenCalledWith(DEFAULT_GENERATION_TASK_ID, 'cancel')
      expect(mockNavigateTo).not.toHaveBeenCalled()
    })
  })

  test('后台任务创建尚未返回时取消也会取消任务', async () => {
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    const deferredTask = createDeferredPromise<ReturnType<typeof createGenerationTask>>()
    mockCreateGenerationTask.mockReturnValueOnce(deferredTask.promise)
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'jobDescription'}})

    await renderPage()

    fireEvent.change(screen.getByTestId('job-description-input'), {
      target: {value: '负责复杂前端应用开发与架构设计，推动高质量交付并优化体验。'},
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('create-flow-primary-action'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.getByTestId('create-analysis-stage')).toBeTruthy()
    })
    fireEvent.click(screen.getByTestId('analysis-cancel-action'))

    await waitFor(() => {
      expect(screen.queryByTestId('create-analysis-stage')).toBeNull()
      expect(useResumeWorkspaceStore.getState().generationStatus).toBe('idle')
    })

    await act(async () => {
      deferredTask.resolve(createGenerationTask({status: 'queued', stage: 'analysis', history_id: null}))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(mockGenerationTaskAction).toHaveBeenCalledWith(DEFAULT_GENERATION_TASK_ID, 'cancel')
      expect(mockNavigateTo).not.toHaveBeenCalled()
    })
  })

  test('生成态可交接后台并返回首页', async () => {
    mockCreateGenerationTask.mockResolvedValueOnce(createGenerationTask({
      status: 'running',
      stage: 'analysis',
      history_id: null,
    }))
    mockGetGenerationTask.mockResolvedValue(createGenerationTask({
      status: 'running',
      stage: 'analysis',
      history_id: null,
    }))
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'jobDescription'}})

    await renderPage()
    fireEvent.change(screen.getByTestId('job-description-input'), {
      target: {value: '负责复杂前端应用开发与架构设计，推动高质量交付并优化体验。'},
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('create-flow-primary-action'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.getByTestId('analysis-background-action')).toBeTruthy()
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('analysis-background-action'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(mockGenerationTaskAction).toHaveBeenCalledWith(DEFAULT_GENERATION_TASK_ID, 'background')
      expect(mockReLaunch).toHaveBeenCalledWith({
        url: `/pages/index/index?backgroundTaskId=${DEFAULT_GENERATION_TASK_ID}`,
      })
    })
  })

  test('第二步上传岗位截图后可直接生成简历', async () => {
    jest.useFakeTimers()
    mockCreateGenerationTask.mockResolvedValueOnce(createGenerationTask({
      status: 'cancelled',
      stage: 'analysis',
      history_id: null,
    }))
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'jobDescription'}})
    mockChooseMessageFile.mockResolvedValue({
      tempFiles: [
        {
          name: 'jd-shot.png',
          path: '/tmp/jd-shot.png',
          size: 256 * 1024,
        },
      ],
    })

    await renderPage()

    fireEvent.change(screen.getByTestId('job-company-input'), {
      target: {value: '小米集团有限公司'},
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('job-upload-trigger'))
      await jest.runAllTimersAsync()
    })

    await waitFor(() => {
      expect(mockParseJobDescriptionImage).toHaveBeenCalled()
      expectJobDescriptionInputValue('岗位职责：负责增长平台体验优化')
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('create-flow-primary-action'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(mockCreateGenerationTask).toHaveBeenCalledWith(expect.objectContaining({
        resume_markdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
        company: '小米集团有限公司',
      }))
      expect(mockCreateGenerationTask.mock.calls.at(-1)?.[0].jd_text).toContain('岗位职责：负责增长平台体验优化')
      expect(mockCreateGenerationTask.mock.calls.at(-1)?.[0].jd_text).toContain('公司名称：小米集团有限公司')
    })

  })

  test('上传岗位截图后会兜底填入岗位信息并将解析标识传给生成任务', async () => {
    jest.useFakeTimers()
    mockCreateGenerationTask.mockResolvedValueOnce(createGenerationTask({
      status: 'cancelled',
      stage: 'analysis',
      history_id: null,
    }))
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'file' as const,
      parseId: '33333333-3333-4333-8333-333333333333',
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'jobDescription'}})
    mockChooseMessageFile.mockResolvedValue({
      tempFiles: [
        {
          name: 'mango-tv-jd.png',
          path: '/tmp/mango-tv-jd.png',
          size: 256 * 1024,
        },
      ],
    })
    mockParseJobDescriptionImage.mockResolvedValueOnce({
      provider: 'glm-ocr',
      parse_id: '22222222-2222-4222-8222-222222222222',
      fileName: 'mango-tv-jd.png',
      fileType: 'image',
      rawText: '芒果tv正在招聘\n# AI创新产品经理\n长沙/20-40K/1-3年/本科\n## 职位详情',
      structured: {
        companyName: '',
        positionName: '',
        jdText: '芒果tv正在招聘\n# AI创新产品经理\n长沙/20-40K/1-3年/本科\n## 职位详情',
        responsibilities: [],
        requirements: [],
      },
      warnings: [],
    })
    await renderPage()

    await act(async () => {
      fireEvent.click(screen.getByTestId('job-upload-trigger'))
      await jest.runAllTimersAsync()
    })

    await waitFor(() => {
      expectJobDescriptionInputValue('芒果tv正在招聘\n# AI创新产品经理\n长沙/20-40K/1-3年/本科\n## 职位详情')
      expectJobCompanyInputValue('芒果 TV')
      expectJobPositionInputValue('AI创新产品经理')
      expectJobLocationInputValue('长沙')
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('create-flow-primary-action'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(mockCreateGenerationTask).toHaveBeenCalledWith(expect.objectContaining({
        company: '芒果 TV',
        position: 'AI创新产品经理',
        location: '长沙',
        jd_text: expect.stringContaining('公司名称：芒果 TV'),
        jd_parse_id: '22222222-2222-4222-8222-222222222222',
        resume_parse_id: '33333333-3333-4333-8333-333333333333',
      }))
    })
  })

  test('JD 未解析出公司时保留用户编辑的公司名称', async () => {
    jest.useFakeTimers()
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'jobDescription'}})
    mockChooseMessageFile.mockResolvedValue({
      tempFiles: [
        {
          name: 'jd-with-wrong-location.png',
          path: '/tmp/jd-with-wrong-location.png',
          size: 256 * 1024,
        },
      ],
    })
    mockParseJobDescriptionImage.mockResolvedValueOnce({
      provider: 'glm-ocr',
      fileName: 'jd-with-wrong-location.png',
      fileType: 'image',
      rawText: '# 产品经理\n负责 AI 产品规划与落地',
      structured: {
        companyName: '',
        positionName: '产品经理',
        location: '小米',
        jdText: '# 产品经理\n负责 AI 产品规划与落地',
        responsibilities: ['负责 AI 产品规划与落地'],
        requirements: [],
      },
      warnings: [],
    })
    mockMatchResume.mockResolvedValueOnce({
      ...defaultProcessResult.matching,
      jd_structure: {
        basic_info: {
          title: '产品经理',
          company: '',
          location: '小米',
        },
      },
    })

    await renderPage()

    fireEvent.change(screen.getByTestId('job-company-input'), {
      target: {value: '用户编辑的公司'},
    })
    fireEvent.change(screen.getByTestId('job-location-input'), {
      target: {value: '用户编辑的城市'},
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('job-upload-trigger'))
      await jest.runAllTimersAsync()
    })

    await waitFor(() => {
      expectJobCompanyInputValue('用户编辑的公司')
      expectJobLocationInputValue('用户编辑的城市')
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('create-flow-primary-action'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(mockCreateGenerationTask).toHaveBeenCalledWith(expect.objectContaining({
        company: '用户编辑的公司',
        location: '用户编辑的城市',
      }))
    })
  })

  test('岗位截图上传中禁用输入并展示进度', async () => {
    jest.useFakeTimers()
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    const deferred = createDeferredPromise<Awaited<ReturnType<typeof parseApi.parseJobDescriptionImage>>>()
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'jobDescription'}})
    mockChooseMessageFile.mockResolvedValue({
      tempFiles: [
        {
          name: 'jd-uploading.png',
          path: '/tmp/jd-uploading.png',
          size: 256 * 1024,
        },
      ],
    })
    mockParseJobDescriptionImage.mockReturnValueOnce(deferred.promise)

    await renderPage()

    await act(async () => {
      fireEvent.click(screen.getByTestId('job-upload-trigger'))
      await jest.advanceTimersByTimeAsync(420)
    })

    expect(screen.getByTestId('job-upload-loading')).toBeTruthy()
    expect(screen.getByText(/正在解析图片 \d+%/)).toBeTruthy()
    expect((screen.getByTestId('job-company-input') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByTestId('job-position-input') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByTestId('job-location-input') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByTestId('job-description-input') as HTMLTextAreaElement).disabled)
      .toBe(true)

    await act(async () => {
      deferred.resolve({
        provider: 'glm-ocr',
        fileName: 'jd-uploading.png',
        fileType: 'image',
        rawText: '字节跳动正在招聘\n# 前端开发工程师\n工作地点：北京\n## 职位详情',
        structured: {
          companyName: '字节跳动',
          positionName: '前端开发工程师',
          location: '北京',
          jdText: '字节跳动正在招聘\n# 前端开发工程师\n工作地点：北京\n## 职位详情',
          responsibilities: [],
          requirements: [],
        },
        warnings: [],
      })
      await Promise.resolve()
    })

    await waitFor(() => {
      expectJobCompanyInputValue('字节跳动')
      expectJobPositionInputValue('前端开发工程师')
      expectJobLocationInputValue('北京')
      expectJobDescriptionInputValue('字节跳动正在招聘\n# 前端开发工程师\n工作地点：北京\n## 职位详情')
    })
  })

  test('上传岗位截图后忽略结构化结果里的招聘口号岗位名', async () => {
    jest.useFakeTimers()
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    const jdText = '万兴科技正在招聘\n# 产品策划经理\n长沙/25-50K·15薪/3-5年/本科\n## 职位详情'
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'jobDescription'}})
    mockChooseMessageFile.mockResolvedValue({
      tempFiles: [
        {
          name: 'wondershare-jd.png',
          path: '/tmp/wondershare-jd.png',
          size: 256 * 1024,
        },
      ],
    })
    mockParseJobDescriptionImage.mockResolvedValueOnce({
      provider: 'glm-ocr',
      fileName: 'wondershare-jd.png',
      fileType: 'image',
      rawText: jdText,
      structured: {
        companyName: '万兴科技',
        positionName: '万兴科技正在招聘',
        jdText,
        responsibilities: [],
        requirements: [],
      },
      warnings: [],
    })

    await renderPage()

    await act(async () => {
      fireEvent.click(screen.getByTestId('job-upload-trigger'))
      await jest.runAllTimersAsync()
    })

    await waitFor(() => {
      expectJobDescriptionInputValue(jdText)
      expectJobCompanyInputValue('万兴科技')
      expectJobPositionInputValue('产品策划经理')
      expectJobLocationInputValue('长沙')
    })
  })

  test('第二步上传解析后可继续编辑岗位描述并按编辑内容提交', async () => {
    jest.useFakeTimers()
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'jobDescription'}})
    mockChooseMessageFile.mockResolvedValue({
      tempFiles: [
        {
          name: 'jd-shot.png',
          path: '/tmp/jd-shot.png',
          size: 256 * 1024,
        },
      ],
    })

    await renderPage()

    await act(async () => {
      fireEvent.click(screen.getByTestId('job-upload-trigger'))
      await jest.runAllTimersAsync()
    })

    await waitFor(() => {
      expect(mockParseJobDescriptionImage).toHaveBeenCalled()
      expectJobDescriptionInputValue('岗位职责：负责增长平台体验优化')
    })

    fireEvent.change(screen.getByTestId('job-description-input'), {
      target: {
        value: '负责 AI 产品设计与跨团队协作，推动复杂功能落地。',
      },
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId('create-flow-primary-action'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(mockCreateGenerationTask).toHaveBeenCalledWith(expect.objectContaining({
        jd_text: expect.stringContaining('负责 AI 产品设计与跨团队协作，推动复杂功能落地。'),
      }))
      expect(mockCreateGenerationTask.mock.calls.at(-1)?.[0].jd_text).toContain('岗位描述附件：jd-shot.png')
      expect(mockCreateGenerationTask.mock.calls.at(-1)?.[0].jd_text).not.toContain('岗位职责：负责增长平台体验优化')
    })
  })

  test('第二步可只输入岗位描述提交，无需上传截图', async () => {
    jest.useFakeTimers()
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'jobDescription'}})

    await renderPage()

    fireEvent.change(screen.getByTestId('job-description-input'), {
      target: {
        value: '负责复杂前端体验工程，推进组件库、性能优化和跨端交付。',
      },
    })

    fireEvent.click(screen.getByTestId('create-flow-primary-action'))

    await waitFor(() => {
      expect(mockCreateGenerationTask).toHaveBeenCalledWith(expect.objectContaining({
        jd_text: expect.stringContaining('负责复杂前端体验工程，推进组件库、性能优化和跨端交付。'),
      }))
      expect(mockCreateGenerationTask.mock.calls.at(-1)?.[0].jd_text).not.toContain('岗位描述附件')
    })
    expect(mockParseJobDescriptionImage).not.toHaveBeenCalled()
  })

  test('RN 端缺少 chooseMessageFile 时会回退到图片选择器', async () => {
    jest.useFakeTimers()
    const existingSourceResume = {
      id: 'source-resume-1',
      title: 'Jeremy Smith',
      resumeMarkdown: '# Jeremy Smith\n\n## Experience\n- Built growth platform',
      sourceType: 'manual' as const,
      originalFileName: 'Jeremy Smith.md',
      createdAt: '2026-03-25T12:00:00.000Z',
      updatedAt: '2026-03-25T12:00:00.000Z',
    }
    mockGetLatestSourceResume.mockResolvedValue(existingSourceResume)
    await useSourceResumeStore.getState().setLatestSourceResume(existingSourceResume)
    mockUseRouter.mockReturnValue({params: {step: 'jobDescription'}})
    ;(Taro as any).chooseMessageFile = undefined
    mockExpoImagePicker.requestMediaLibraryPermissionsAsync.mockResolvedValue({
      granted: true,
    })
    mockExpoImagePicker.launchImageLibraryAsync.mockResolvedValue({
      canceled: false,
      assets: [
        {
          uri: 'file:///tmp/jd-shot-rn.png',
          fileName: 'jd-shot-rn.png',
          fileSize: 256 * 1024,
        },
      ],
    })
    mockExpoFileSystem.getInfoAsync.mockResolvedValue({
      exists: true,
      size: 256 * 1024,
    })

    await renderPage()

    await act(async () => {
      fireEvent.click(screen.getByTestId('job-upload-trigger'))
      await jest.runAllTimersAsync()
    })

    await waitFor(() => {
      expect(mockExpoImagePicker.requestMediaLibraryPermissionsAsync).toHaveBeenCalled()
      expect(mockExpoImagePicker.launchImageLibraryAsync).toHaveBeenCalled()
      expect(mockParseJobDescriptionImage).toHaveBeenCalledWith(
        expect.objectContaining({name: 'jd-shot-rn.png'}),
      )
      expectJobDescriptionInputValue('岗位职责：负责增长平台体验优化')
    })
  })

  test('上传成功后应显示文件状态', async () => {
    jest.useFakeTimers()
    mockChooseMessageFile.mockResolvedValue({
      tempFiles: [
        {
          name: 'Resume_MelvinKuffour.pdf',
          path: '/tmp/Resume_MelvinKuffour.pdf',
          size: 543 * 1024,
        },
      ],
    })

    mockParseResumeFile.mockResolvedValueOnce({markdown: '# Melvin Kuffour\n\n## Experience\n- Built payment platform', rawText: '', parse_id: '33333333-3333-4333-8333-333333333333'})
    await renderPage()

    await act(async () => {
      fireEvent.click(screen.getByTestId('resume-upload-trigger'))
      await jest.runAllTimersAsync()
    })

    await waitFor(() => {
      expect(screen.getByTestId('resume-upload-success')).toBeTruthy()
      expect(screen.getByText('Resume_MelvinKuffour.pdf')).toBeTruthy()
      expect(screen.getByText('543 Kb')).toBeTruthy()
      expect((screen.getByTestId('resume-markdown-input') as HTMLTextAreaElement).value).toBe(
        '# Melvin Kuffour\n\n## Experience\n- Built payment platform',
      )
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('create-flow-primary-action'))
      await Promise.resolve()
    })
    expect(mockSaveSourceResume).toHaveBeenCalledWith(expect.objectContaining({source_type: 'file', parse_id: '33333333-3333-4333-8333-333333333333'}))
  })

  test('非法文件类型应进入失败状态', async () => {
    mockChooseMessageFile.mockResolvedValue({
      tempFiles: [
        {
          name: 'resume.exe',
          path: '/tmp/resume.exe',
          size: 1024,
        },
      ],
    })

    await renderPage()

    fireEvent.click(screen.getByTestId('resume-upload-trigger'))

    await waitFor(() => {
      expect(screen.getByTestId('resume-upload-error')).toBeTruthy()
      expect(screen.getByText('上传失败')).toBeTruthy()
    })
  })

  test('点击关闭按钮会返回上一页', async () => {
    jest.spyOn(Taro, 'getCurrentPages').mockReturnValue([
      {route: 'pages/index/index'},
      {route: 'pages/create/index'},
    ] as ReturnType<typeof Taro.getCurrentPages>)
    await renderPage()

    fireEvent.click(screen.getByTestId('create-flow-close'))

    expect(mockNavigateBack).toHaveBeenCalled()
  })
})
