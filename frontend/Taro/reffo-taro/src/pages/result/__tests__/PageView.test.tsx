import {createPlainCompletionDocument, serializeDraft} from '@/shared/resume-completion'
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react'
import type {HomeCardItem} from '@/components/business/HomeCardDeck'
import type {ProcessResult} from '@/types'
import {resumeTextFingerprint} from '@/shared/resume-strategy'
import PageView from '../PageView.h5'
import type {ResultPageViewModel} from '../usePageModel'
import {requirementAnalysisFixture} from '@/utils/__tests__/fixtures/requirement-analysis'

const result: ProcessResult = {
  analysis: {
    quality_score: 88,
    strengths: ['负责核心业务系统开发'],
    weaknesses: [],
    suggestions: [],
    capability_summary: '具备前端工程能力',
    structured_resume: {
      personal_info: {name: '测试用户'},
      education: [],
      experience: [],
      projects: [],
      skills: {hard_skills: ['React'], soft_skills: []},
    },
  },
  matching: {
    match_score: 90,
    hard_requirements_match: [],
    skill_match: {
      matched_skills: ['React'],
      missing_skills: [],
      match_percentage: 90,
    },
    experience_match: {
      years_required: 0,
      years_actual: 0,
      relevant_experience: [],
      match_percentage: 90,
    },
    optimization_suggestions: [],
  },
  optimized: {
    optimized_resume: '# 测试用户',
    changes_summary: ['突出核心业务系统经验'],
    improvement_score: 5,
  },
  interview: {
    questions: ['请介绍核心业务系统项目。'],
    story_recommendations: [{
      title: '核心业务系统项目',
      background: '负责核心业务系统开发',
      result: '按期完成上线',
      storytelling_approach: ['说明职责和结果'],
    }],
    follow_up_questions: ['团队当前重点是什么？'],
  },
}

const model: ResultPageViewModel = {
  result,
  resumeContent: '负责核心业务系统开发并按期完成上线',
  jdContent: '负责核心业务系统开发，熟悉 React',
  companyName: '测试公司',
  positionName: '前端工程师',
  loading: false,
  saved: false,
  isCompleting: false,
  progress: {
    analysis: 'done',
    matching: 'done',
    optimized: 'done',
    interview: 'done',
  },
  progressPercent: 100,
  generationError: null,
  enteredFromCard: false,
  enteredFromLanding: false,
  returnCard: null,
  handleSave: jest.fn(),
  handleComplete: jest.fn(),
  handleShare: jest.fn(),
  handleBackHome: jest.fn(),
  handleEditHistory: jest.fn(),
  handlePendingStage: jest.fn(),
  handleRetryStage: jest.fn(),
  handleOptimizedResumeChange: jest.fn(),
  canEditHistory: false,
}

const returnCard: HomeCardItem = {
  id: 'JD2026092300001',
  company: '测试公司',
  indexLabel: 'T',
  location: '北京',
  role: '前端工程师',
  dateLabel: '生成日期 2026.09.23',
  score: 88,
  primaryColor: '#2F7BEF',
  surfaceColor: '#DCE9F9',
  stackColor: '#AFC8E8',
  logoColor: '#FFFFFF',
  borderColor: '#FFFFFF',
  tone: 'default',
  strategyBody: '突出前端架构与交付经验。',
}

describe('结果页', () => {
  test.each([false, true])('完成按钮只保留文字并保持点击与保存状态（fromCard=%s）', enteredFromCard => {
    const handleComplete = jest.fn(async () => undefined)
    const props = {...model, enteredFromCard, needsCompletion: true, canEditHistory: true, handleComplete,
      progress: {...model.progress, interview: 'generating' as const}}
    const {rerender} = render(<PageView {...props} />)
    const completeAction = screen.getByText('完成').closest('.reffo-result__action')!
    expect(completeAction).not.toBeNull()
    expect(completeAction.querySelector('.reffo-result__action-icon')).toBeNull()
    fireEvent.click(completeAction)
    expect(handleComplete).toHaveBeenCalledTimes(1)

    rerender(<PageView {...props} isCompleting />)
    const savingAction = screen.getByText('保存中…').closest('.reffo-result__action')!
    expect(savingAction.querySelector('.reffo-result__action-icon')).toBeNull()
    fireEvent.click(savingAction)
    expect(handleComplete).toHaveBeenCalledTimes(1)
  })

  test('面试仍在生成时背景停在简历阶段，不提前全绿', () => {
    const props = {
      ...model,
      progress: {...model.progress, interview: 'generating' as const},
      progressPercent: 66.667,
    }
    const {container, rerender} = render(<PageView {...props} />)
    const root = container.querySelector('.reffo-result') as HTMLElement

    expect(root.className).not.toContain('reffo-result--progress-complete')
    expect(root.style.getPropertyValue('--reffo-result-progress')).toBe('66.667%')

    rerender(<PageView {...props} progress={{...props.progress, interview: 'done' as const}} progressPercent={100} />)
    expect(container.querySelector('.reffo-result')?.className).toContain('reffo-result--progress-complete')
  })

  test('从卡片返回先退场结果内容，再执行页面缩卡', () => {
    jest.useFakeTimers()
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      writable: true,
      value: undefined,
    })
    window.sessionStorage.removeItem('reffo.resultReturnHome')
    document.documentElement.removeAttribute('data-reffo-return-home-pending')
    const handleBackHome = jest.fn()

    render(
      <PageView
        {...model}
        enteredFromCard
        returnCard={returnCard}
        handleBackHome={handleBackHome}
      />,
    )

    fireEvent.click(screen.getByText('返回'))

    expect(document.querySelector('.reffo-result__return-surface')).toBeTruthy()
    expect(document.querySelector('.reffo-result')?.className).toContain(
      'reffo-result--content-exiting',
    )
    expect(handleBackHome).not.toHaveBeenCalled()

    act(() => {
      jest.advanceTimersByTime(359)
    })
    expect(handleBackHome).not.toHaveBeenCalled()

    act(() => {
      jest.advanceTimersByTime(1)
    })
    expect(handleBackHome).toHaveBeenCalledTimes(1)

    window.sessionStorage.removeItem('reffo.resultReturnHome')
    document.documentElement.removeAttribute('data-reffo-return-home-pending')
    jest.useRealTimers()
  })

  test('岗位分析显示匹配差距与结构化策略，不能显示简历质量问题', () => {
    const current: ProcessResult = {
      ...result,
      analysis: {...result.analysis, weaknesses: ['本片未见姓名和教育信息']},
      matching: {...result.matching,
        weaknesses: ['旧版差距摘要'],
        weakness_details: [{id: 'G1', priority: 'high', evidence_type: 'implicit_evidence',
          weakness: '团队统筹：尚未提供任务分工与成员赋能的证据',
          jd_requirement: '统筹产品团队', evidence: '参与跨部门交付',
          impact: '现有材料支撑跨部门推进，尚不足以证明团队管理', suggestion: '保留协同角色'}],
        optimization_suggestions: ['是否有更多团队管理经历？'],
        optimization_strategy_details: [{id: 'S1', related_gap_ids: ['G1'],
          strategy_point: '用跨部门交付案例说明推进方式，保留参与边界', rationale: '对应团队协同要求',
          optimization_example: {source_path: '', source_quote: '', optimized_content: ''}}],
      },
    }
    render(<PageView {...model} result={current} />)
    expect(screen.getByText('团队统筹：尚未提供任务分工与成员赋能的证据')).toBeTruthy()
    expect(screen.getByText('用跨部门交付案例说明推进方式，保留参与边界')).toBeTruthy()
    expect(screen.queryByText('本片未见姓名和教育信息')).toBeNull()
    expect(screen.queryByText('是否有更多团队管理经历？')).toBeNull()
  })

  test('默认三项差距和策略，完整列表可展开再收起', () => {
    const current: ProcessResult = {...result, matching: {...result.matching,
      weakness_details: Array.from({length: 5}, (_, index) => ({id: `G${index}`, priority: 'medium', is_required: false,
        weakness: `具体差距${index + 1}`, evidence_type: 'direct_missing', evidence: '', suggestion: ''})),
      optimization_suggestions: Array.from({length: 5}, (_, index) => `具体策略${index + 1}`),
    }}
    render(<PageView {...model} result={current} />)
    expect(screen.getByText('具体差距3')).toBeTruthy()
    expect(screen.queryByText('具体差距4')).toBeNull()
    expect(screen.queryByText('具体策略4')).toBeNull()
    fireEvent.click(screen.getByRole('button', {name: '查看全部 5 项差距'}))
    fireEvent.click(screen.getByRole('button', {name: '查看全部 5 条策略'}))
    expect(screen.getByText('具体差距5')).toBeTruthy()
    expect(screen.getByText('具体策略5')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', {name: '收起其他差距'}))
    expect(screen.queryByText('具体差距4')).toBeNull()
  })

  test('超过三项的必要资格仍全部可见', () => {
    const current: ProcessResult = {...result, matching: {...result.matching,
      weakness_details: Array.from({length: 5}, (_, index) => ({id: `G${index}`, priority: 'medium', is_required: index > 0,
        weakness: `资格判断${index}`, evidence_type: 'direct_missing', evidence: '', suggestion: ''})),
    }}
    render(<PageView {...model} result={current} />)
    for (const index of [1, 2, 3, 4]) expect(screen.getByText(`资格判断${index}`)).toBeTruthy()
    expect(screen.getAllByText('必要条件')).toHaveLength(4)
    expect(screen.queryByText('资格判断0')).toBeNull()
  })

  test('逐项展开真实依据和表达建议，画像默认收起且位于策略之后', () => {
    const source = '参与 Node.js 1.5 验收；仅负责部分模块，尚未上线。'
    const current: ProcessResult = {...result, matching: {...result.matching,
      requirement_analysis: requirementAnalysisFixture,
      weakness_details: [{id: 'G1', priority: 'medium', weakness: '交付阶段尚未覆盖上线', evidence_type: 'implicit_evidence',
        jd_requirement: '参与研发交付与上线', evidence: source, impact: '现有材料仅支撑验收阶段。', suggestion: '保留参与范围。'}],
      optimization_strategy_details: [{id: 'S1', related_gap_ids: ['G1'], strategy_point: '突出已有验收实践', rationale: '便于识别本人参与的交付环节。',
        optimization_example: {source_path: '', source_quote: source, optimized_content: '参与模块验收，尚未上线。'}}],
    }}
    render(<PageView {...model} result={current} />)
    expect(screen.queryByText(source)).toBeNull()
    expect(screen.queryByRole('region', {name: '岗位理想候选人画像'})).toBeNull()
    const gap = screen.getByText('交付阶段尚未覆盖上线').closest('li')!
    fireEvent.click(within(gap).getByRole('button', {name: '查看依据与建议'}))
    expect(within(gap).getByText(source).tagName).toBe('BLOCKQUOTE')
    expect(within(gap).getByText('参与研发交付与上线')).toBeTruthy()
    expect(within(gap).getByText('保留参与范围。')).toBeTruthy()
    const strategy = screen.getByText('突出已有验收实践').closest('li')!
    fireEvent.click(within(strategy).getByRole('button', {name: '查看策略依据'}))
    expect(within(strategy).getByText('表达示例')).toBeTruthy()
    expect(within(strategy).getByText('此处为表达建议，实际内容请查看相契简历。')).toBeTruthy()
    expect(within(strategy).queryByText('已落实')).toBeNull()
    const portraitToggle = screen.getByRole('button', {name: '了解岗位画像'})
    expect(screen.getByText('优化策略').compareDocumentPosition(portraitToggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(portraitToggle)
    expect(screen.getByRole('region', {name: '岗位理想候选人画像'})).toBeTruthy()
  })

  test('进入面试建议 tab 时仅渲染稳定原文引用，不展示全文JD', () => {
    const current: ProcessResult = {...result, interview: {...result.interview, story_recommendations: [{...result.interview.story_recommendations[0], source_references: [{evidence_id: 'e1', source_scope_id: 's1', source_quote: model.resumeContent, source_kind: 'source_resume'}]}]}}
    render(<PageView {...model} result={current} />)

    fireEvent.click(screen.getByLabelText('面试建议'))

    expect(screen.getByText('核心业务系统项目')).toBeTruthy()
    expect(screen.getAllByText('负责核心业务系统开发并按期完成上线').length).toBeGreaterThan(0)
    expect(screen.queryByText('负责核心业务系统开发，熟悉 React')).toBeNull()
    expect(screen.queryByRole('button', {name: '查看完整岗位描述'})).toBeNull()
  })

  test('简历生成失败后点击对应 tab 直接触发重试', () => {
    const handleRetryStage = jest.fn()
    render(
      <PageView
        {...model}
        handleRetryStage={handleRetryStage}
        progress={{...model.progress, optimized: 'failed'}}
        generationError='简历生成失败，请稍后重试'
      />,
    )

    expect(screen.getByText('简历生成失败，请稍后重试')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('重试最佳简历'))

    expect(handleRetryStage).toHaveBeenCalledWith('resume')
    expect(screen.queryByText('简历生成失败，请稍后重试')).toBeNull()
  })

  test('面试建议失败后先在节点外提示，点击节点才触发重试', () => {
    const handleRetryStage = jest.fn()
    render(
      <PageView
        {...model}
        handleRetryStage={handleRetryStage}
        progress={{...model.progress, interview: 'failed'}}
        generationError='面试建议生成失败，请稍后重试'
      />,
    )

    expect(screen.getByText('面试建议生成失败，请稍后重试')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('重试面试建议'))

    expect(handleRetryStage).toHaveBeenCalledWith('interview')
    expect(screen.queryByText('面试建议生成失败，请稍后重试')).toBeNull()
  })

  test('匹配先显示第一栏，简历就绪后自动显示第二栏且不等待面试', () => {
    const {rerender} = render(<PageView {...model} progress={{analysis: 'done', matching: 'done', optimized: 'generating', interview: 'pending'}} />)
    expect(screen.getByLabelText('岗位分析').className).toContain('reffo-result__tab--active')
    rerender(<PageView {...model} progress={{analysis: 'done', matching: 'done', optimized: 'done', interview: 'generating'}} />)
    expect(screen.getByLabelText('最佳简历').className).toContain('reffo-result__tab--active')
    expect(screen.getByLabelText('面试建议').className).not.toContain('reffo-result__tab--active')
    expect(screen.getByText('完成')).toBeTruthy()
  })

  test('生成中的 tab 仍保持阻塞提示，不触发重试', () => {
    const handleRetryStage = jest.fn()
    render(
      <PageView
        {...model}
        handleRetryStage={handleRetryStage}
        progress={{...model.progress, optimized: 'generating'}}
      />,
    )

    const resumeTab = screen.getByLabelText('最佳简历')
    fireEvent.click(resumeTab)

    expect(handleRetryStage).not.toHaveBeenCalled()
    expect(within(resumeTab).getByText('步骤正在生成中')).toBeTruthy()
  })

  test('每个故事完整显示各自的讲述方案，引用独立保留', () => {
    const stories = [{
      title: '核心业务系统项目', background: '核心业务系统审批流程复杂', result: '按期完成上线',
      storytelling_approach: [
        '从审批阻塞的用户反馈切入，说明为什么要重做流程。',
        '按权限模型、审批节点、接口联调的顺序说明本人推进的工作。',
        '解释统一状态机和逐个页面修补两种方案之间的取舍。',
        '收尾时展示上线验收记录，将本人实现与团队协作区分开。',
        '面对复杂需求追问，用异常审批回退说明方案完整性。',
      ],
    }, {
      title: '移动端性能优化', background: '课程列表加载缓慢', result: '完成列表渲染优化',
      storytelling_approach: [
        '以课程列表卡顿的复现路径开场，不泛讲性能术语。',
        '结合分析工具的调用轨迹，讲清定位重复渲染的过程。',
        '比较虚拟列表与局部缓存，解释为何选用当前实现。',
        '用相同设备和数据规模下的对照记录展示优化结果。',
      ],
    }]
    const current: ProcessResult = {...result, interview: {...result.interview, story_recommendations: stories}}
    render(<PageView {...model} result={current} />)
    fireEvent.click(screen.getByLabelText('面试建议'))

    stories.forEach(story => {
      const block = screen.getByText(story.title).closest('.reffo-result__story-block') as HTMLElement
      story.storytelling_approach.forEach(point => expect(within(block).getByText(`• ${point}`)).toBeTruthy())
      const otherStory = stories.find(other => other.title !== story.title)!
      otherStory.storytelling_approach.forEach(point => expect(within(block).queryByText(`• ${point}`)).toBeNull())
      expect(within(block).getByText('此故事的来源引用暂缺，可更新面试建议补齐。')).toBeTruthy()
    })
    expect(screen.queryByText(/对齐讲述重点，优先说明这段经历如何回应岗位要求/)).toBeNull()
    expect(screen.queryByText(/此故事尚未生成讲述思路/)).toBeNull()
  })

  test('没有岗位来源ID的旧故事不猜摘录，也不展开全文岗位描述', () => {
    const jd = '岗位要求用户研究与跨部门协作。\nSQL 使用经验优先。'
    render(<PageView {...model} result={result} jdContent={jd} />)
    fireEvent.click(screen.getByLabelText('面试建议'))
    expect(screen.getByText('此故事的来源引用暂缺，可更新面试建议补齐。')).toBeTruthy()
    expect(screen.queryByText('岗位相关摘录（用于准备）')).toBeNull()
    expect(screen.queryByRole('button', {name: '查看完整岗位描述'})).toBeNull()
    expect(screen.queryByText(/岗位要求用户研究与跨部门协作/)).toBeNull()
  })

  test('历史故事缺失讲述思路时提示重新生成，不用原文引用套写方案或补齐故事', () => {
    const current: ProcessResult = {...result, interview: {...result.interview,
      story_recommendations: [{...result.interview.story_recommendations[0], storytelling_approach: []}],
    }}
    render(<PageView {...model} result={current} />)
    fireEvent.click(screen.getByLabelText('面试建议'))

    expect(screen.getByText('此故事尚未生成讲述思路，请重新生成面试建议。')).toBeTruthy()
    expect(screen.queryByText(/对齐讲述重点，优先说明这段经历如何回应岗位要求/)).toBeNull()
    expect(screen.queryByText(/回到可核验事实，避免把岗位要求包装成自己已经做过的经历/)).toBeNull()
    expect(screen.queryByText('补齐短板的备选故事')).toBeNull()
    expect(screen.queryByText('负责核心业务系统开发并按期完成上线')).toBeNull()
  })

  test('没有故事推荐时展示未生成状态', () => {
    const current: ProcessResult = {...result, interview: {...result.interview, story_recommendations: []}}
    render(<PageView {...model} result={current} />)
    fireEvent.click(screen.getByLabelText('面试建议'))

    expect(screen.getByText('尚未生成故事推荐，请重新生成面试建议。')).toBeTruthy()
    expect(screen.queryByText('讲述思路：')).toBeNull()
    expect(screen.queryByText('高匹配项目经历')).toBeNull()
  })
})

function resultWithStrategyReview(): ProcessResult {
  const markdown = '# 测试用户\n## 项目经历\n- 参与核心业务系统开发并完成模块验收。'
  return {...result,
    matching: {...result.matching, optimization_strategy_details: [
      {id: 'strategy_G1', related_gap_ids: [], strategy_point: '突出已有交付实践', rationale: '回应交付要求。',
        optimization_example: {source_path: '', source_quote: '', optimized_content: '旧表达示例，非最终正文。'}},
      {id: 'strategy_G2', related_gap_ids: [], strategy_point: '补充管理范围', rationale: '',
        optimization_example: {source_path: '', source_quote: '', optimized_content: ''}},
      {id: 'strategy_G3', related_gap_ids: [], strategy_point: '补充其他项目', rationale: '',
        optimization_example: {source_path: '', source_quote: '', optimized_content: ''}},
    ]},
    optimized: {...result.optimized, optimized_resume: markdown, strategy_review: {
      version: 'resume-strategy-v1', resumeFingerprint: resumeTextFingerprint(markdown), items: [
        {strategyId: 'strategy_G1', strategy: '突出已有交付实践', status: 'linked', explanation: '项目经历保留了开发与验收环节。',
          references: [{outputPath: 'projects[0]', location: '项目经历 · 业务系统', quote: '参与核心业务系统开发并完成模块验收。'}]},
        {strategyId: 'strategy_G2', strategy: '补充管理范围', status: 'needs_material', explanation: '当前材料未提供直接管理范围。', references: []},
        {strategyId: 'strategy_G3', strategy: '补充其他项目', status: 'not_selected', explanation: '本次优先保留直接相关的交付经历。', references: []},
      ],
    }},
  }
}

describe('策略与生成正文的对应', () => {
  test('展开实际说明、位置和原句，并在相契简历定位高亮', async () => {
    const current = resultWithStrategyReview()
    const {container} = render(<PageView {...model} result={current} />)
    const strategy = screen.getByText('突出已有交付实践').closest('li')!
    expect(within(strategy).getByText('正文对应内容')).toBeTruthy()
    fireEvent.click(within(strategy).getByRole('button', {name: '查看说明与正文'}))
    expect(within(strategy).getByText('项目经历保留了开发与验收环节。')).toBeTruthy()
    expect(within(strategy).getByText('项目经历 · 业务系统')).toBeTruthy()
    expect(within(strategy).getByText('参与核心业务系统开发并完成模块验收。').tagName).toBe('BLOCKQUOTE')
    expect(within(strategy).getByText('此处为表达建议，实际内容请查看相契简历。')).toBeTruthy()
    fireEvent.click(within(strategy).getByRole('button', {name: '在相契简历中查看'}))
    await waitFor(() => expect(container.querySelector('.reffo-result__markdown-line--located')?.textContent)
      .toContain('参与核心业务系统开发并完成模块验收。'))
    await waitFor(() => expect(document.activeElement?.className).toContain('reffo-result__markdown-line--located'))
    expect(screen.getByRole('status').textContent).toContain('已定位：项目经历 · 业务系统')
  })

  test('正文改变后隐藏原落地说明和引用，仍可阅读生成时的建议', () => {
    const current = resultWithStrategyReview()
    const {rerender} = render(<PageView {...model} result={current} />)
    fireEvent.click(screen.getAllByRole('button', {name: '查看说明与正文'})[0])
    expect(screen.getByText('项目经历保留了开发与验收环节。')).toBeTruthy()
    rerender(<PageView {...model} result={{...current, optimized: {...current.optimized, optimized_resume: current.optimized.optimized_resume + '\n新增经历'}}} />)
    expect(screen.getByText('简历已编辑，以下为生成时的建议，原正文对应说明已隐藏。')).toBeTruthy()
    expect(screen.queryByText('项目经历保留了开发与验收环节。')).toBeNull()
    expect(screen.queryByText('项目经历 · 业务系统')).toBeNull()
    expect(screen.queryByRole('button', {name: '在相契简历中查看'})).toBeNull()
    expect(screen.getByText('突出已有交付实践')).toBeTruthy()
  })

  test('缺材料和未选入都有明确解释，重复原句不生成定位按钮', () => {
    const current = resultWithStrategyReview()
    current.optimized.optimized_resume += '\n参与核心业务系统开发并完成模块验收。'
    current.optimized.strategy_review!.resumeFingerprint = resumeTextFingerprint(current.optimized.optimized_resume)
    render(<PageView {...model} result={current} />)
    expect(screen.getByText('需补充材料')).toBeTruthy()
    expect(screen.getByText('本次未选入')).toBeTruthy()
    screen.getAllByRole('button', {name: '查看说明与正文'}).forEach(button => fireEvent.click(button))
    expect(screen.getByText('当前材料未提供直接管理范围。')).toBeTruthy()
    expect(screen.getByText('本次优先保留直接相关的交付经历。')).toBeTruthy()
    expect(screen.queryByRole('button', {name: '在相契简历中查看'})).toBeNull()
    expect(screen.queryByText('全部已落实')).toBeNull()
  })
})

test('简历更新后面试标旧版本，复用面试更新入口', () => {
  const document = {...createPlainCompletionDocument('# 测试用户\n\n完成真实项目交付', {documentId: 'interview-version'}), revision: 2}
  const current: ProcessResult = {...result, optimized: {...result.optimized, completion_document: document, optimized_resume: serializeDraft(document)},
    interview: {...result.interview, based_on_document: {documentId: document.documentId, revision: 1}}}
  const retry = jest.fn()
  render(<PageView {...model} result={current} handleRetryStage={retry} />)
  fireEvent.click(screen.getByLabelText('面试建议'))
  expect(screen.getByText('简历已更新，以下建议基于较早版本。')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', {name: '按当前稿更新面试建议'}))
  expect(retry).toHaveBeenCalledWith('interview')
})


test('四个主问题完整保留，准备主题只在明确关联故事显示，不追加孤立卡', () => {
  const topic = (id: string, scopeId: string) => ({topicId: id, scopeId, subject: '有效率', dimensions: ['definition'],
    sourceEvidenceIds: [`e-${scopeId}`], sourceSpans: [], requirementIds: [], actionIds: [], sourceAssertionStatus: 'recorded' as const,
    sourceStatement: '', prompt: `准备追问${id}`, preparationFocus: `准备重点${id}`})
  const linked = topic('story', 'one')
  const unselected = Array.from({length: 5}, (_, index) => topic(`question-${index}`, 'two'))
  const current = {...result, optimized: {...result.optimized, preparation_topics: [linked, ...unselected, linked]},
    interview: {...result.interview, preparation_topics: [linked, ...unselected, linked], questions: ['主问题一', '主问题二', '主问题三', '主问题四'], story_recommendations: [{
      title: '项目一故事', background: '故事背景', result: '结果', storytelling_approach: ['讲述方法'],
      source_references: [{evidence_id: 'e-one', source_scope_id: 'one', source_kind: 'source_resume' as const, source_quote: '来源记录'}],
    }]}}
  render(<PageView {...model} result={current} />)
  fireEvent.click(screen.getByLabelText('面试建议'))
  for (const question of current.interview.questions) expect(screen.getByText(new RegExp(question))).toBeTruthy()
  expect(document.querySelectorAll('[data-preparation-topic-id]')).toHaveLength(1)
  const story = document.querySelector('.reffo-result__story-block')!
  expect(within(story as HTMLElement).getByText('准备追问story')).toBeTruthy()
  expect(screen.getAllByText('准备追问story')).toHaveLength(1)
  expect(screen.queryByText('准备追问question-4')).toBeNull()
  expect(screen.queryByText('项目补充准备')).toBeNull()
})


test('面试展示投影按问题落点展示准备重点，故事引用按组只标记一次', () => {
  const prepared = {topicId: 'bound', scopeId: 'one', subject: '调研', dimensions: ['method'], sourceEvidenceIds: ['e-one'], sourceSpans: [],
    requirementIds: ['r1'], actionIds: [], sourceAssertionStatus: 'recorded' as const, sourceStatement: '', prompt: '请准备调研样本说明', preparationFocus: '说明样本选择'}
  const current: ProcessResult = {...result, interview: {...result.interview,
    story_recommendations: [{...result.interview.story_recommendations[0], story_id: 'story-one'}],
    presentation: {version: 'interview-presentation-v1', questions: [{questionId: 'q-one', question: '请介绍核心业务系统项目。', category: 'project_deep_dive', preparationFocus: '说明方案取舍', sourceEvidenceIds: ['e-one'], requirementIds: ['r1'], topics: [prepared]}],
      stories: [{storyId: 'story-one', title: '核心业务系统项目', scopeId: 'one', sourceGroups: [{sourceKind: 'source_resume', label: '门店研究', stage: '研究阶段', evidenceIds: ['e-one', 'e-two'], spans: [], paragraphs: ['主导10+家门店调研', '形成方向，尚未上线。']}],
        jobReferences: [{requirementId: 'r1', quote: '具备用户调研能力', focus: '解释如何发现一线问题'}], topics: [prepared]}]},
  }}
  render(<PageView {...model} result={current} />)
  fireEvent.click(screen.getByLabelText('面试建议'))
  const question = screen.getByText('“请介绍核心业务系统项目。”').closest('.reffo-result__interview-line-item')!
  expect(within(question as HTMLElement).getByText('准备重点：说明方案取舍')).toBeTruthy()
  expect(within(question as HTMLElement).getByText('请准备调研样本说明')).toBeTruthy()
  expect(screen.getAllByText('请准备调研样本说明')).toHaveLength(1)
  expect(screen.getAllByText('源简历依据 · 门店研究 · 研究阶段')).toHaveLength(1)
  expect(screen.getByText('主导10+家门店调研')).toBeTruthy()
  expect(screen.getByText('形成方向，尚未上线。')).toBeTruthy()
  expect(screen.getAllByText('对应岗位原文')).toHaveLength(1)
  expect(screen.getByText('关联重点：解释如何发现一线问题')).toBeTruthy()
  expect(screen.queryByRole('button', {name: '查看完整岗位描述'})).toBeNull()
})


test('投影中的空白问题过滤时，问题ID与准备重点保持同行', () => {
  const current: ProcessResult = {...result, interview: {...result.interview, presentation: {version: 'interview-presentation-v1', stories: [], questions: [
    {questionId: 'blank', question: ' ', category: '', preparationFocus: '不应显示的重点', sourceEvidenceIds: [], requirementIds: [], topics: []},
    {questionId: 'valid', question: '如何做用户研究？', category: '', preparationFocus: '说明研究方法', sourceEvidenceIds: [], requirementIds: [], topics: []},
  ]}}}
  render(<PageView {...model} result={current} />)
  fireEvent.click(screen.getByLabelText('面试建议'))
  const question = screen.getByText('“如何做用户研究？”').closest('.reffo-result__interview-line-item')!
  expect(within(question as HTMLElement).getByText('准备重点：说明研究方法')).toBeTruthy()
  expect(screen.queryByText('准备重点：不应显示的重点')).toBeNull()
})
