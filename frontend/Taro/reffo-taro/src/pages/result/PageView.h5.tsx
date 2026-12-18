import {useCallback, useEffect, useId, useMemo, useRef, useState} from 'react'
import type {CSSProperties, ReactNode, TouchEvent} from 'react'
import {Image, ScrollView, Text, View} from '@tarojs/components'
import classNames from 'classnames'
import type {HardRequirement, InterviewPreparationTopic, ProcessResult} from '@/types'
import {FeedbackBubble} from '@/components/common/FeedbackBubble'
import {
  startResultCardReturnTransition,
  suppressNextNavigationTransition,
} from '@/utils/navigation-transition'
import {
  scaleSharedElementSnapshot,
  readSharedElementSnapshot,
  type SharedElementSnapshot,
} from '@/utils/shared-element-transition'
import type {LatestResultSessionProgress} from '@/utils/result-session'
import {resolveResumeGrade} from '@/utils/score-grade'
import {feedback} from '@/utils/feedback'
import {ResumePanel} from './components/ResumePanel.h5'
import type {CompletionCommit} from './model/useResumeCompletionEditor'
import {normalizeRequirementAnalysis} from '@/utils/requirement-analysis'
import {RequirementAnalysisPanel} from './components/RequirementAnalysis.h5'
import type {ResultPageViewModel, ResultRetryStageKey} from './usePageModel'
import {buildInterviewPreparationView, buildInterviewStoryViewItems, interviewNeedsRefresh, interviewPresentation, interviewSourceHeading} from './model/interviewReferences'
import {buildGapViewItems, buildOptimizationStrategyViewItems, findResumeReferenceLines,
  hasStaleStrategyReview, actionOutcomeLabel, strategyResumeReference, isCurrentResumeReference, selectGapPreview, buildOptimizationStrategyGroups, type ResumeReference} from './model/analysisPresentation'
import LandingFlowHeader from '../create/components/LandingFlowHeader.h5'
import lightIcon from '@/assets/result/light.svg'
import textIcon from '@/assets/result/text.svg'
import suggestionIcon from '@/assets/result/suggestion.svg'
import editIcon from '@/assets/result/edit.svg'
import alertIcon from '@/assets/result/alert-hex.svg'
import confirmIcon from '@/assets/result/confirm.svg'
import chatTagIcon from '@/assets/result/chat-tag.svg'
import exitIcon from '@/assets/result/exit.svg'
import './index.h5.scss'

type ResultStageKey = 'analysis' | 'resume' | 'interview'
type VisibleStageStatus = 'ready' | 'generating' | 'pending' | 'failed'
type StageMotionDirection = 'left' | 'right'

const CARD_OPEN_RECT_STORAGE_KEY = 'reffo.homeCardOpenRect'
const RESULT_RETURN_HOME_STORAGE_KEY = 'reffo.resultReturnHome'
const RESULT_RETURN_HOME_DOM_KEY = 'reffoReturnHomePending'
const RESULT_EDGE_ENTER_DELAY = 320
const RESULT_STAGE_BUBBLE_DURATION = 2200
const RESULT_BLOCKED_SHAKE_DURATION = 420
const RESULT_STAGE_SWIPE_THRESHOLD = 44
const RESULT_STAGE_SWITCH_DURATION = 520
const RESULT_BLOCKED_DRAG_LIMIT = 128
const RESULT_BLOCKED_DRAG_SETTLE_MS = 340
const RESULT_CONTENT_EXIT_DURATION = 360
const RESULT_RETURN_FALLBACK_DURATION = 980
interface CardOpenRectSnapshot extends SharedElementSnapshot {
  cardId?: string
}

interface ResultStage {
  key: ResultStageKey
  title: string
  accent: string
  label: string
  subtitle: string
  icon: string
}

interface StageTransitionState {
  fromIndex: number
  toIndex: number
  direction: StageMotionDirection
  id: number
}

interface BlockedStagePreviewState {
  stageKey: ResultStageKey
  message: string
  direction: StageMotionDirection
  phase: 'dragging' | 'settling'
  offsetX: number
  progress: number
}

const RESULT_STAGES: ResultStage[] = [
  {
    key: 'analysis',
    title: '岗位分析',
    accent: '分析',
    label: '岗位分析',
    subtitle: '基于目标岗位描述与源简历进行岗位匹配分析，查看与目标岗位差距以及优化策略思路！',
    icon: lightIcon,
  },
  {
    key: 'resume',
    title: '相契简历',
    accent: '简历',
    label: '最佳简历',
    subtitle: '依据岗位要求，突出你已有的相关经历与优势，保留真实的岗位差距。',
    icon: textIcon,
  },
  {
    key: 'interview',
    title: '面试建议',
    accent: '建议',
    label: '面试建议',
    subtitle: '查看Reffo为你生成的岗位分析，最佳简历以及针对性的面试建议！',
    icon: suggestionIcon,
  },
]

function normalizeItems(value: unknown, limit = 4): string[] {
  if (!Array.isArray(value)) return []

  return value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map(item => item.trim())
    .slice(0, limit)
}

function readCardOpenRect(): CardOpenRectSnapshot | null {
  return readSharedElementSnapshot<CardOpenRectSnapshot>(CARD_OPEN_RECT_STORAGE_KEY, '卡片')
}

function getBlockedStageMessage(
  stageKey: ResultStageKey,
  progress: LatestResultSessionProgress,
  generationError?: string | null,
) {
  const stageStatus = getVisibleStageStatus(stageKey, progress)
  const message = stageStatus === 'failed'
    ? generationError || '生成失败，请稍后重试'
    : generationError ||
      (stageStatus === 'generating' ? '步骤正在生成中' : '等待前置步骤完成')

  return {
    stageStatus,
    message,
  }
}

function markReturningHome(
  cardId?: string | null,
  transition?: 'view-transition' | 'direct',
) {
  if (typeof window === 'undefined') {
    return
  }

  try {
    window.sessionStorage?.setItem(RESULT_RETURN_HOME_STORAGE_KEY, JSON.stringify({
      cardId: cardId ?? null,
      transition,
    }))
    document.documentElement.dataset[RESULT_RETURN_HOME_DOM_KEY] = '1'
  } catch (error) {
    console.warn('保存首页返回过渡标记失败:', error)
  }
}

function resolveResultPageReturnKeyframes(
  rootRect: DOMRect,
  snapshot: CardOpenRectSnapshot,
): Keyframe[] | null {
  if (rootRect.width <= 0 || rootRect.height <= 0) {
    return null
  }

  const viewportWidth = window.innerWidth || document.documentElement.clientWidth || rootRect.width
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight || rootRect.height
  const fallbackWidth = Math.min(viewportWidth * 0.55, 218)
  const target = scaleSharedElementSnapshot(snapshot, {
    left: (viewportWidth - fallbackWidth) / 2,
    top: Math.max(96, (viewportHeight - fallbackWidth * 1.546) / 2),
    width: fallbackWidth,
    height: fallbackWidth * 1.546,
  })
  const translateX = target.left - rootRect.left
  const translateY = target.top - rootRect.top
  const scaleX = target.width / rootRect.width
  const scaleY = target.height / rootRect.height
  const midTranslateX = translateX * 0.72
  const midTranslateY = translateY * 0.72
  const midScaleX = 1 + (scaleX - 1) * 0.72
  const midScaleY = 1 + (scaleY - 1) * 0.72

  return [
    {
      transform: 'translate3d(0, 0, 0) scale(1, 1)',
      clipPath: 'inset(0px round 0px)',
      opacity: 1,
    },
    {
      transform: `translate3d(${midTranslateX}px, ${midTranslateY}px, 0) scale(${midScaleX}, ${midScaleY})`,
      clipPath: 'inset(0px round 10px)',
      opacity: 1,
      offset: 0.58,
    },
    {
      transform: `translate3d(${translateX}px, ${translateY}px, 0) scale(${scaleX}, ${scaleY})`,
      clipPath: 'inset(0px round 28px)',
      opacity: 1,
    },
  ]
}

function getUnmatchedRequirements(items: HardRequirement[] | undefined) {
  if (!Array.isArray(items)) return []

  return items
    .filter(item => item.matched === false)
    .map(item => item.suggestion || item.requirement)
    .filter(item => item.trim().length > 0)
    .slice(0, 3)
}

function getVisibleStageStatus(
  stage: ResultStageKey,
  progress: ResultPageViewModel['progress'],
): VisibleStageStatus {
  if (stage === 'analysis') {
    if (progress.analysis === 'done') return 'ready'
    return progress.analysis === 'failed' ? 'failed' : 'generating'
  }

  if (stage === 'resume') {
    if (progress.optimized === 'done') return 'ready'
    if (progress.matching === 'failed' || progress.optimized === 'failed') return 'failed'
    if (progress.matching === 'generating' || progress.optimized === 'generating') {
      return 'generating'
    }

    return 'pending'
  }

  if (progress.interview === 'done') return 'ready'
  if (progress.interview === 'failed') return 'failed'
  if (progress.interview === 'generating') return 'generating'

  return 'pending'
}

function SectionTitle({children, icon}: {children: string; icon?: string}) {
  return (
    <View className='reffo-result__section-title'>
      {icon && (
        <Image className='reffo-result__section-icon' src={icon} mode='aspectFit' />
      )}
      <Text>{children}</Text>
    </View>
  )
}

function SourceReference({value}: {value?: string}) {
  return (
    <Text className='reffo-result__story-reference'>
      {value?.trim() || '暂无可引用原文'}
    </Text>
  )
}

function ResultStageTitle({stage}: {stage: ResultStage}) {
  const accentIndex = stage.title.indexOf(stage.accent)
  const titleBeforeAccent = accentIndex >= 0 ? stage.title.slice(0, accentIndex) : ''
  const titleAfterAccent = accentIndex >= 0
    ? stage.title.slice(accentIndex + stage.accent.length)
    : stage.title.replace(stage.accent, '')

  return (
    <>
      {titleBeforeAccent.length > 0 && (
        <Text className='reffo-result__title-prefix'>{titleBeforeAccent}</Text>
      )}
      <Text className='reffo-result__title-accent'>{stage.accent}</Text>
      {titleAfterAccent.length > 0 && (
        <Text className='reffo-result__title-prefix'>{titleAfterAccent}</Text>
      )}
      <View className='reffo-result__title-spark' aria-hidden='true'>
        <Text className='reffo-result__title-spark-main'>✦</Text>
        <Text className='reffo-result__title-spark-small'>✦</Text>
      </View>
    </>
  )
}

function InterviewQuoteList({
  items,
  className,
}: {
  items: string[]
  className: string
}) {
  return (
    <View className={className}>
      {items.map((item, index) => (
        <View key={`${item}-${index}`} className='reffo-result__interview-line-item'>
          <Text className='reffo-result__interview-quote'>“{item}”</Text>
        </View>
      ))}
    </View>
  )
}

function EmptyText() {
  return <Text className='reffo-result__empty'>暂无内容</Text>
}

function AnalysisDisclosure({label, children}: {label: string; children: ReactNode}) {
  const [expanded, setExpanded] = useState(false)
  const contentId = useId()
  return (
    <div className='reffo-result__analysis-disclosure'>
      <button type='button' className='reffo-result__analysis-toggle' aria-expanded={expanded}
        aria-controls={contentId} onClick={() => setExpanded(value => !value)}>
        {expanded ? '收起详情' : label}<span aria-hidden='true'>{expanded ? '−' : '+'}</span>
      </button>
      {expanded && <div id={contentId} className='reffo-result__analysis-expanded'>{children}</div>}
    </div>
  )
}

function AnalysisDetail({label, value, quote = false}: {label: string; value: string; quote?: boolean}) {
  if (!value) return null
  return (
    <div className='reffo-result__analysis-detail-row'>
      <span className='reffo-result__analysis-detail-label'>{label}</span>
      {quote
        ? <blockquote className='reffo-result__analysis-detail-value reffo-result__analysis-source'>{value}</blockquote>
        : <p className='reffo-result__analysis-detail-value reffo-result__analysis-copy'>{value}</p>}
    </div>
  )
}

function AnalysisPanel({result, onLocateReference}: {
  result: ProcessResult
  onLocateReference: (reference: ResumeReference) => void
}) {
  const [allGaps, setAllGaps] = useState(false)
  const [allStrategies, setAllStrategies] = useState(false)
  const grade = resolveResumeGrade(result.matching.match_score)
  const weaknesses = buildGapViewItems(result, Infinity)
  const previewGaps = selectGapPreview(weaknesses)
  const visibleGaps = allGaps ? selectGapPreview(weaknesses, Infinity) : previewGaps
  const strategies = buildOptimizationStrategyViewItems(result, Infinity)
  const strategyGroups = buildOptimizationStrategyGroups(result, strategies)
  const visibleGroups = allStrategies ? strategyGroups : strategyGroups.slice(0, 3)
  const staleReview = hasStaleStrategyReview(result)
  const hasPortrait = Boolean(normalizeRequirementAnalysis(result.matching.requirement_analysis)?.portrait?.text)

  return (
    <View className='reffo-result__panel'>
      <View className='reffo-result__score-row'>
        <Text className={classNames('reffo-result__grade', {'reffo-result__grade--pending': grade === '待评估'})}>{grade}</Text>
        <Text className='reffo-result__grade-label'>岗位匹配度</Text>
      </View>

      <View className='reffo-result__alert reffo-result__alert--danger'>
        <View className='reffo-result__alert-heading'>
          <Image className='reffo-result__alert-icon' src={alertIcon} mode='aspectFit' />
          <Text>差距分析</Text>
        </View>
        {weaknesses.length > 0 ? (
          <>
            <ul className='reffo-result__analysis-list'>
              {visibleGaps.map(item => (
                <li key={item.id} className='reffo-result__analysis-list-item'>
                  {item.isRequired && <span className='reffo-result__analysis-item-tag'>必要条件</span>}
                  <p className='reffo-result__analysis-judgment'>{item.title}</p>
                  {(item.jdRequirement || item.evidence || item.impact || item.suggestion) && (
                    <AnalysisDisclosure label='查看依据与建议'>
                      <AnalysisDetail label='岗位要求' value={item.jdRequirement} quote />
                      <AnalysisDetail label='已有依据' value={item.evidence} quote />
                      <AnalysisDetail label='影响与边界' value={item.impact} />
                      <AnalysisDetail label='建议方向' value={item.suggestion} />
                      {strategies.filter(strategy => (strategy.actionOutcome || result.matching.action_plan || result.optimized.action_plan)
                        && strategy.relatedGapIds.includes(item.id)).map(strategy => {
                        const reference = strategyResumeReference(strategy, result)
                        return <div key={strategy.id}>
                          <AnalysisDetail label='对应策略' value={strategy.strategyPoint} />
                          {strategy.actionOutcome && <AnalysisDetail label='本次处理' value={`${actionOutcomeLabel(strategy.actionOutcome)}：${strategy.actionOutcome.explanation}`} />}
                          {reference && isCurrentResumeReference(reference, result) && <button type='button' className='reffo-result__analysis-toggle reffo-result__strategy-locate'
                            onClick={() => onLocateReference(reference)}>查看对应正文或填写格</button>}
                        </div>
                      })}
                    </AnalysisDisclosure>
                  )}
                </li>
              ))}
            </ul>
            {weaknesses.length > previewGaps.length && <button type='button' className='reffo-result__analysis-more'
              aria-expanded={allGaps} onClick={() => setAllGaps(value => !value)}>
              {allGaps ? '收起其他差距' : `查看全部 ${weaknesses.length} 项差距`}
            </button>}
          </>
        ) : <EmptyText />}
      </View>

      <View className='reffo-result__alert reffo-result__alert--success'>
        <View className='reffo-result__alert-heading'>
          <Image className='reffo-result__alert-icon' src={confirmIcon} mode='aspectFit' />
          <Text>优化策略</Text>
        </View>
        {staleReview && <p className='reffo-result__analysis-caption'>简历已编辑，以下为生成时的建议，原正文对应说明已隐藏。</p>}
        {strategies.length > 0 ? (
          <>
            <ul className='reffo-result__analysis-list'>
              {visibleGroups.map(group => <li key={group.id} className='reffo-result__analysis-list-item'>
                {group.items.length > 1 && <>
                  <p className='reffo-result__analysis-judgment'>{group.title}</p>
                  <p className='reffo-result__analysis-caption'>{group.priorityReason}；共 {group.actionIds.length} 项处理，关联 {group.requirementIds.length} 项岗位要求。</p>
                </>}
                {group.items.map(item => {
                const related = weaknesses.filter(gap => item.relatedGapIds.includes(gap.id))
                const reference = strategyResumeReference(item, result)
                const canLocate = reference && isCurrentResumeReference(reference, result)
                const outcomeLabel = item.actionOutcome ? actionOutcomeLabel(item.actionOutcome) : item.outcome?.status === 'linked' && reference ? '正文对应内容'
                  : item.outcome?.status === 'needs_material' ? '需补充材料'
                    : item.outcome?.status === 'not_selected' ? '本次未选入' : '暂未定位到正文'
                return (
                  <div key={item.id} data-action-id={item.id}>
                    <p className='reffo-result__analysis-judgment'>{item.strategyPoint}</p>
                    {(item.actionOutcome || item.outcome) && <span className='reffo-result__analysis-outcome-label'>{outcomeLabel}</span>}
                    {(item.actionOutcome || item.outcome || item.rationale || item.sourceQuote || item.optimizedContent || related.length > 0) && (
                      <AnalysisDisclosure label={item.actionOutcome || item.outcome ? '查看说明与正文' : '查看策略依据'}>
                        {(item.actionOutcome || item.outcome) && <div className='reffo-result__strategy-outcome'>
                          <AnalysisDetail label='本次处理' value={item.actionOutcome?.explanation || item.outcome?.explanation || ''} />
                          {reference && <>
                            <AnalysisDetail label='简历位置' value={reference.location} />
                            <AnalysisDetail label='正文原句' value={reference.quote} quote />
                            {canLocate && <button type='button' className='reffo-result__analysis-toggle reffo-result__strategy-locate'
                              onClick={() => onLocateReference(reference)}>在相契简历中查看</button>}
                          </>}
                        </div>}
                        {item.remainingAspects?.map((aspect, index) => <AnalysisDetail key={index} label='仍需回应' value={aspect} />)}
                        <AnalysisDetail label='为什么调整' value={item.rationale} />
                        {related.map(gap => <div key={gap.id}>
                          <AnalysisDetail label='相关要求' value={gap.jdRequirement} quote />
                          <AnalysisDetail label='已有依据' value={gap.evidence} quote />
                          <AnalysisDetail label='建议方向' value={gap.suggestion} />
                        </div>)}
                        <AnalysisDetail label='源简历原句' value={item.sourceQuote} quote />
                        <AnalysisDetail label='表达示例' value={item.optimizedContent} />
                        {item.optimizedContent && <p className='reffo-result__analysis-caption'>此处为表达建议，实际内容请查看相契简历。</p>}
                      </AnalysisDisclosure>
                    )}
                  </div>
                )
              })}</li>)}
            </ul>
            {strategyGroups.length > 3 && <button type='button' className='reffo-result__analysis-more'
              aria-expanded={allStrategies} onClick={() => setAllStrategies(value => !value)}>
              {allStrategies ? '收起其他策略' : `查看全部 ${strategyGroups.length} ${strategyGroups.length === strategies.length ? '条策略' : '组策略'}`}
            </button>}
          </>
        ) : <EmptyText />}
      </View>

      {hasPortrait && <div className='reffo-result__portrait-secondary'>
        <AnalysisDisclosure label='了解岗位画像'>
          <RequirementAnalysisPanel value={result.matching.requirement_analysis} />
        </AnalysisDisclosure>
      </div>}
    </View>
  )
}

function PreparationTopics({topics}: {topics: InterviewPreparationTopic[]}) {
  return <div className='reffo-result__preparation-topics'>
    {topics.map(topic => <div key={topic.topicId} data-preparation-topic-id={topic.topicId} className='reffo-result__preparation-topic'>
      <p className='reffo-result__story-bullet'>{topic.prompt}</p>
      {topic.preparationFocus && <p className='reffo-result__analysis-caption'>准备重点：{Array.isArray(topic.preparationFocus) ? topic.preparationFocus.join('；') : topic.preparationFocus}</p>}
      {topic.sourceStatement && <AnalysisDisclosure label='查看来源记录'><SourceReference value={topic.sourceStatement} /></AnalysisDisclosure>}
      {topic.userNotes?.map((note, index) => <p key={`${note.detailId ?? ''}:${index}`} className='reffo-result__analysis-caption'>已有准备：{note.text}</p>)}
    </div>)}
  </div>
}

function InterviewPanel({
  result,
  resumeContent,
  jdContent,
  onRefresh,
}: {
  result: ProcessResult
  resumeContent: string
  jdContent: string
  onRefresh?: () => void
}) {
  const stale = interviewNeedsRefresh(result)
  const missingSkills = normalizeItems(result.matching.skill_match.missing_skills, 3)
  const unmatchedRequirements = getUnmatchedRequirements(result.matching.hard_requirements_match)
  const presentation = interviewPresentation(result)
  const generatedQuestions = presentation ? [] : normalizeItems(result.interview?.questions, 4)
  const fallbackQuestions = [
    ...missingSkills.map(item => `你会如何补齐「${item}」相关经验？`),
    ...unmatchedRequirements.map(item => `针对「${item}」，你准备用什么项目证据回应？`),
  ].slice(0, 2)
  const storyItems = buildInterviewStoryViewItems(result, resumeContent, jdContent)
  const preparation = buildInterviewPreparationView(result, storyItems)
  const questionItems = presentation
    ? presentation.questions.map((item, index) => ({questionId: item.questionId, question: item.question, preparationFocus: item.preparationFocus, topics: preparation.questionTopics[index] ?? []})).filter(item => item.question.trim())
    : generatedQuestions.map(question => ({questionId: question, question, preparationFocus: '', topics: [] as InterviewPreparationTopic[]}))
  const questions = questionItems.length ? questionItems : (fallbackQuestions.length ? fallbackQuestions : ['请介绍一段最能证明你适合这个岗位的经历。', '你如何理解这个岗位最核心的业务挑战？'])
    .map(question => ({questionId: question, question, preparationFocus: '', topics: [] as InterviewPreparationTopic[]}))
  const generatedFollowUps = normalizeItems(result.interview?.follow_up_questions, 3)
  const followUps = generatedFollowUps.length > 0
    ? generatedFollowUps
    : [
        `这个岗位当前最希望新成员优先解决的业务问题是什么？`,
        `团队会如何衡量这个岗位在前三个月的成功表现？`,
      ]

  return (
    <View className='reffo-result__panel reffo-result__panel--interview'>
      {stale && <div className='reffo-result__analysis-caption' role='status'>
        简历已更新，以下建议基于较早版本。
        {onRefresh && <button type='button' className='reffo-result__analysis-toggle' onClick={onRefresh}>按当前稿更新面试建议</button>}
      </div>}
      <SectionTitle icon={chatTagIcon}>可能的问题</SectionTitle>
      <View className='reffo-result__question-list'>
        {questions.map(item => (
          <View key={item.questionId} className='reffo-result__interview-line-item'>
            <Text className='reffo-result__interview-quote'>“{item.question}”</Text>
            {item.preparationFocus && <p className='reffo-result__analysis-caption'>准备重点：{item.preparationFocus}</p>}
            {item.topics.length > 0 && <PreparationTopics topics={item.topics} />}
          </View>
        ))}
      </View>

      <SectionTitle>明星故事推荐</SectionTitle>
      <View className='reffo-result__story-list'>
        {storyItems.length === 0 && (
          <Text className='reffo-result__story-bullet'>尚未生成故事推荐，请重新生成面试建议。</Text>
        )}
        {storyItems.map((item, index) => (
          <View key={`${item.title}-${index}`} className='reffo-result__story-block'>
            <Text className='reffo-result__story-title'>{item.title}</Text>
            {item.sourceGroups.map((group, groupIndex) => <View key={`${group.sourceKind}:${groupIndex}`} className='reffo-result__story-reference-group'>
              <Text className='reffo-result__story-source'>{interviewSourceHeading(group, item.title)}</Text>
              {group.paragraphs.map((paragraph, paragraphIndex) => <Text key={paragraphIndex} className='reffo-result__story-source'><SourceReference value={paragraph} /></Text>)}
            </View>)}
            {item.jdReferences.length > 0 && <View className='reffo-result__story-reference-group'>
              <Text className='reffo-result__story-source'>对应岗位原文</Text>
              {item.jdReferences.map(reference => <View key={`${reference.requirementId}:${reference.quote}`}>
                <Text className='reffo-result__story-source'><SourceReference value={reference.quote} /></Text>
                {reference.focus && <p className='reffo-result__analysis-caption'>关联重点：{reference.focus}</p>}
              </View>)}
            </View>}
            {item.sourceGroups.length === 0 && <Text className='reffo-result__analysis-caption'>此故事的来源引用暂缺，可更新面试建议补齐。</Text>}

            <Text className='reffo-result__story-label'>故事回顾：</Text>
            <View className='reffo-result__story-bullets'>
              {item.background && <Text className='reffo-result__story-bullet'>• {item.background}</Text>}
              {item.result && <Text className='reffo-result__story-bullet'>• {item.result}</Text>}
            </View>

            {preparation.storyTopics[index].length > 0 && <>
              <Text className='reffo-result__story-label'>面试准备：</Text>
              <PreparationTopics topics={preparation.storyTopics[index]} />
            </>}
            <Text className='reffo-result__story-label'>讲述思路：</Text>
            <View className='reffo-result__story-bullets'>
              {item.storytellingApproach.length > 0 ? item.storytellingApproach.map((point, pointIndex) => (
                <Text key={`${item.title}-approach-${pointIndex}`} className='reffo-result__story-bullet'>
                  • {point}
                </Text>
              )) : (
                <Text className='reffo-result__story-bullet'>此故事尚未生成讲述思路，请重新生成面试建议。</Text>
              )}
            </View>
          </View>
        ))}
      </View>

      <SectionTitle>聪明的反问</SectionTitle>
      <InterviewQuoteList className='reffo-result__follow-list' items={followUps} />
    </View>
  )
}

function ResultContent({
  stage,
  result,
  resumeContent,
  jdContent,
  companyName,
  positionName,
  onOptimizedResumeChange,
  onCompletionDocumentChange,
  onEditingChange,
  completionSaveStatus,
  recoveryConflict,
  onLocateReference,
  reference,
  prepareDownload,
  onInterviewRefresh,
  retryCompletionSave,
}: {
  stage: ResultStageKey
  result: ProcessResult
  resumeContent: string
  jdContent: string
  companyName: string
  positionName: string
  onOptimizedResumeChange: (markdown: string) => Promise<void>
  onCompletionDocumentChange?: CompletionCommit
  onEditingChange?: (active: boolean) => void
  completionSaveStatus?: 'idle' | 'saving' | 'failed'
  recoveryConflict?: boolean
  onLocateReference: (reference: ResumeReference) => void
  reference?: ResumeReference
  prepareDownload?: ResultPageViewModel['prepareDownload']
  onInterviewRefresh?: () => void
  retryCompletionSave?: ResultPageViewModel['retryCompletionSave']
}) {
  if (stage === 'analysis') return <AnalysisPanel result={result} onLocateReference={onLocateReference} />
  if (stage === 'resume') {
    return (
      <ResumePanel
        result={result}
        companyName={companyName}
        positionName={positionName}
        onOptimizedResumeChange={onOptimizedResumeChange}
        onCompletionDocumentChange={onCompletionDocumentChange}
        onEditingChange={onEditingChange}
        saveStatus={completionSaveStatus}
        recoveryConflict={recoveryConflict}
        reference={reference}
        prepareDownload={prepareDownload}
        retryCompletionSave={retryCompletionSave}
      />
    )
  }
  return <InterviewPanel result={result} resumeContent={resumeContent} jdContent={jdContent} onRefresh={onInterviewRefresh} />
}

type ResultPageViewProps = ResultPageViewModel & {
  hideLandingHeader?: boolean
}

export default function PageView({
  result,
  resumeContent,
  jdContent,
  companyName,
  positionName,
  loading,
  progress,
  progressPercent,
  generationError,
  enteredFromCard,
  enteredFromLanding,
  returnCard,
  canEditHistory,
  needsCompletion = false,
  handleComplete: completeResult,
  handleBackHome: backHome,
  handleEditHistory: editHistory,
  handleRetryStage,
  handleOptimizedResumeChange,
  handleCompletionDocumentChange,
  handleCompletionEditingChange,
  prepareDownload,
  retryCompletionSave,
  completionSaveStatus,
  recoveryConflict,
  handleResolveRecovery,
  isCompleting,
  hideLandingHeader = false,
}: ResultPageViewProps) {
  const editorActiveRef = useRef(false)
  const handleEditingChange = useCallback((active: boolean) => {
    editorActiveRef.current = active
    handleCompletionEditingChange?.(active)
  }, [handleCompletionEditingChange])
  const canLeaveEditor = useCallback(() => {
    if (!editorActiveRef.current && completionSaveStatus !== 'saving' && completionSaveStatus !== 'failed') return true
    feedback.message('请先保存或取消当前编辑')
    return false
  }, [completionSaveStatus])
  const handleComplete = async () => { if (canLeaveEditor()) await completeResult() }
  const handleBackHome = () => canLeaveEditor() ? backHome() : Promise.resolve()
  const handleEditHistory = async () => { if (canLeaveEditor()) await editHistory() }
  const [stageIndex, setStageIndex] = useState(0)
  const resumeWasReadyRef = useRef(progress.optimized === 'done')
  const [resumeReference, setResumeReference] = useState<ResumeReference>()

  useEffect(() => setResumeReference(undefined), [result?.optimized.optimized_resume])
  const [isFromCardReady, setIsFromCardReady] = useState(!enteredFromCard)
  const [isEdgeEnterReady, setIsEdgeEnterReady] = useState(!enteredFromCard)
  const [isReturningHome, setIsReturningHome] = useState(false)
  const [isExitingContent, setIsExitingContent] = useState(false)
  const [blockedBubble, setBlockedBubble] = useState<{
    stageKey: ResultStageKey
    message: string
  } | null>(null)
  const [isBlockedShaking, setIsBlockedShaking] = useState(false)
  const [stageTransition, setStageTransition] = useState<StageTransitionState | null>(null)
  const [blockedPreview, setBlockedPreview] = useState<BlockedStagePreviewState | null>(null)
  const rootRef = useRef<HTMLElement | null>(null)
  const returnSurfaceRef = useRef<HTMLElement | null>(null)
  const contentExitTimerRef = useRef<number | null>(null)
  const returnTimerRef = useRef<number | null>(null)
  const edgeEnterTimerRef = useRef<number | null>(null)
  const bubbleTimerRef = useRef<number | null>(null)
  const shakeTimerRef = useRef<number | null>(null)
  const stageTransitionTimerRef = useRef<number | null>(null)
  const blockedPreviewTimerRef = useRef<number | null>(null)
  const stageTransitionIdRef = useRef(0)
  const touchStartRef = useRef<{x: number; y: number} | null>(null)
  const blockedPreviewRef = useRef<BlockedStagePreviewState | null>(null)
  const activeStage = RESULT_STAGES[stageIndex] ?? RESULT_STAGES[0]
  const blockedPreviewStage = blockedPreview
    ? RESULT_STAGES.find(stage => stage.key === blockedPreview.stageKey) ?? null
    : null
  const backgroundProgress = useMemo(
    () => enteredFromCard ? '100%' : `${progressPercent}%`,
    [enteredFromCard, progressPercent],
  )
  const isResumeReady = progress.optimized === 'done'
  const isComplete = isResumeReady
  const isBackgroundComplete = enteredFromCard || progress.interview === 'done'
  const stageAvailability: Record<ResultStageKey, boolean> = {
    analysis: progress.matching === 'done',
    resume: isResumeReady,
    interview: progress.interview === 'done',
  }
  const readyStages = RESULT_STAGES.filter(stage => stageAvailability[stage.key])
  const blockedStages = RESULT_STAGES.filter(stage => !stageAvailability[stage.key])
  const activeReadyIndex = Math.max(0, readyStages.findIndex(stage => stage.key === activeStage.key))
  const hasRenderableResult = Boolean(result)
  const resultStyle = useMemo(() => ({
    '--reffo-result-progress': backgroundProgress,
    '--reffo-result-blocked-drag-x': `${blockedPreview?.offsetX ?? 0}px`,
    '--reffo-result-blocked-preview-progress': blockedPreview?.progress ?? 0,
    '--reffo-result-blocked-preview-scale': blockedPreview
      ? (0.92 + blockedPreview.progress * 0.08).toFixed(3)
      : 0.92,
  }) as CSSProperties, [backgroundProgress, blockedPreview])

  useEffect(() => {
    blockedPreviewRef.current = blockedPreview
  }, [blockedPreview])

  useEffect(() => {
    let firstFrame = 0
    let secondFrame = 0

    if (!enteredFromCard) {
      setIsFromCardReady(true)
      return undefined
    }

    if (loading || !hasRenderableResult) {
      setIsFromCardReady(false)
      return undefined
    }

    setIsFromCardReady(false)
    firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        setIsFromCardReady(true)
      })
    })

    return () => {
      window.cancelAnimationFrame(firstFrame)
      window.cancelAnimationFrame(secondFrame)
    }
  }, [enteredFromCard, hasRenderableResult, loading])

  useEffect(() => {
    if (edgeEnterTimerRef.current != null) {
      window.clearTimeout(edgeEnterTimerRef.current)
      edgeEnterTimerRef.current = null
    }

    if (!enteredFromCard) {
      setIsEdgeEnterReady(true)
      return undefined
    }

    if (!isFromCardReady || loading || !hasRenderableResult) {
      setIsEdgeEnterReady(false)
      return undefined
    }

    setIsEdgeEnterReady(false)
    edgeEnterTimerRef.current = window.setTimeout(() => {
      edgeEnterTimerRef.current = null
      setIsEdgeEnterReady(true)
    }, RESULT_EDGE_ENTER_DELAY)

    return () => {
      if (edgeEnterTimerRef.current != null) {
        window.clearTimeout(edgeEnterTimerRef.current)
        edgeEnterTimerRef.current = null
      }
    }
  }, [enteredFromCard, hasRenderableResult, isFromCardReady, loading])

  useEffect(() => () => {
    if (contentExitTimerRef.current != null) {
      window.clearTimeout(contentExitTimerRef.current)
    }
    if (edgeEnterTimerRef.current != null) {
      window.clearTimeout(edgeEnterTimerRef.current)
    }
    if (returnTimerRef.current != null) {
      window.clearTimeout(returnTimerRef.current)
    }
    if (bubbleTimerRef.current != null) {
      window.clearTimeout(bubbleTimerRef.current)
    }
    if (shakeTimerRef.current != null) {
      window.clearTimeout(shakeTimerRef.current)
    }
    if (stageTransitionTimerRef.current != null) {
      window.clearTimeout(stageTransitionTimerRef.current)
    }
    if (blockedPreviewTimerRef.current != null) {
      window.clearTimeout(blockedPreviewTimerRef.current)
    }
  }, [])

  useEffect(() => {
    const resumeBecameReady = !resumeWasReadyRef.current && isResumeReady
    resumeWasReadyRef.current = isResumeReady
    if (resumeBecameReady && stageIndex === 0 && !editorActiveRef.current) {
      setStageIndex(1)
      return
    }
    if (stageAvailability[RESULT_STAGES[stageIndex].key]) {
      return
    }

    for (let index = RESULT_STAGES.length - 1; index >= 0; index -= 1) {
      if (stageAvailability[RESULT_STAGES[index].key]) {
        setStageIndex(index)
        return
      }
    }

    setStageIndex(0)
  }, [progress.matching, progress.optimized, progress.interview, stageIndex, isResumeReady])

  const showBlockedBubble = useCallback((
    stageKey: ResultStageKey,
    options: {shake?: boolean} = {},
  ) => {
    const {message} = getBlockedStageMessage(stageKey, progress, generationError)
    setBlockedBubble({stageKey, message})

    if (bubbleTimerRef.current != null) {
      window.clearTimeout(bubbleTimerRef.current)
    }

    bubbleTimerRef.current = window.setTimeout(() => {
      bubbleTimerRef.current = null
      setBlockedBubble(current => current?.stageKey === stageKey ? null : current)
    }, RESULT_STAGE_BUBBLE_DURATION)

    if (!options.shake) {
      return
    }

    setIsBlockedShaking(false)
    window.requestAnimationFrame(() => {
      setIsBlockedShaking(true)
    })

    if (shakeTimerRef.current != null) {
      window.clearTimeout(shakeTimerRef.current)
    }

    shakeTimerRef.current = window.setTimeout(() => {
      shakeTimerRef.current = null
      setIsBlockedShaking(false)
    }, RESULT_BLOCKED_SHAKE_DURATION)
  }, [generationError, progress])

  useEffect(() => {
    const failedStage = RESULT_STAGES.find(stage => (
      getVisibleStageStatus(stage.key, progress) === 'failed'
    ))

    if (failedStage) {
      showBlockedBubble(failedStage.key)
    }
  }, [
    progress.analysis,
    progress.interview,
    progress.matching,
    progress.optimized,
    showBlockedBubble,
  ])

  const settleBlockedPreview = useCallback((
    stageKey: ResultStageKey,
    direction: StageMotionDirection,
  ) => {
    const {message} = getBlockedStageMessage(stageKey, progress, generationError)

    if (blockedPreviewTimerRef.current != null) {
      window.clearTimeout(blockedPreviewTimerRef.current)
      blockedPreviewTimerRef.current = null
    }

    setBlockedPreview({
      stageKey,
      message,
      direction,
      phase: 'settling',
      offsetX: 0,
      progress: 0,
    })

    blockedPreviewTimerRef.current = window.setTimeout(() => {
      blockedPreviewTimerRef.current = null
      setBlockedPreview(current => (
        current?.stageKey === stageKey && current.phase === 'settling' ? null : current
      ))
    }, RESULT_BLOCKED_DRAG_SETTLE_MS)
  }, [generationError, progress])

  const requestStageSwitch = useCallback((
    nextIndex: number,
    options: {shake?: boolean; direction?: StageMotionDirection; showBubble?: boolean} = {},
  ) => {
    if (!canLeaveEditor()) return
    const nextStage = RESULT_STAGES[nextIndex]

    if (!nextStage || nextIndex === stageIndex) {
      return
    }

    if (!stageAvailability[nextStage.key]) {
      const stageStatus = getVisibleStageStatus(nextStage.key, progress)
      if (stageStatus === 'failed') {
        setBlockedBubble(null)
        void handleRetryStage(nextStage.key satisfies ResultRetryStageKey)
        return
      }
      if (options.showBubble !== false) {
        showBlockedBubble(nextStage.key, options)
      }
      return
    }

    setBlockedBubble(null)
    stageTransitionIdRef.current += 1
    setStageTransition({
      fromIndex: stageIndex,
      toIndex: nextIndex,
      direction: options.direction ?? (nextIndex > stageIndex ? 'left' : 'right'),
      id: stageTransitionIdRef.current,
    })
    setStageIndex(nextIndex)

    if (stageTransitionTimerRef.current != null) {
      window.clearTimeout(stageTransitionTimerRef.current)
    }

    stageTransitionTimerRef.current = window.setTimeout(() => {
      stageTransitionTimerRef.current = null
      setStageTransition(current => current?.toIndex === nextIndex ? null : current)
    }, RESULT_STAGE_SWITCH_DURATION)
  }, [canLeaveEditor, handleRetryStage, progress, showBlockedBubble, stageAvailability, stageIndex])

  const handleLocateReference = (reference: ResumeReference) => {
    if (!result || !canLeaveEditor() || !isCurrentResumeReference(reference, result)) return
    requestStageSwitch(1)
    setResumeReference(reference)
  }

  const handleStageTouchStart = useCallback((event: TouchEvent) => {
    const touch = event.touches[0] ?? event.changedTouches[0]

    if (!touch) {
      touchStartRef.current = null
      return
    }

    touchStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
    }
  }, [])

  const handleStageTouchMove = useCallback((event: TouchEvent) => {
    const start = touchStartRef.current
    const touch = event.touches[0] ?? event.changedTouches[0]

    if (!start || !touch) {
      return
    }

    const deltaX = touch.clientX - start.x
    const deltaY = touch.clientY - start.y
    const absX = Math.abs(deltaX)
    const absY = Math.abs(deltaY)

    if (absX < 8 || absX < absY * 1.15) {
      if (blockedPreviewRef.current?.phase === 'dragging') {
        setBlockedPreview(null)
      }
      return
    }

    const direction: StageMotionDirection = deltaX < 0 ? 'left' : 'right'
    const nextIndex = stageIndex + (direction === 'left' ? 1 : -1)
    if (editorActiveRef.current) return
    const nextStage = RESULT_STAGES[nextIndex]

    if (!nextStage || stageAvailability[nextStage.key]) {
      if (blockedPreviewRef.current?.phase === 'dragging') {
        setBlockedPreview(null)
      }
      return
    }

    event.preventDefault()

    if (blockedPreviewTimerRef.current != null) {
      window.clearTimeout(blockedPreviewTimerRef.current)
      blockedPreviewTimerRef.current = null
    }

    const {message} = getBlockedStageMessage(nextStage.key, progress, generationError)
    const dragMagnitude = Math.min(1, Math.max(0, (absX - 8) / (RESULT_BLOCKED_DRAG_LIMIT - 8)))
    const offsetX = (direction === 'left' ? -1 : 1) *
      Math.min(RESULT_BLOCKED_DRAG_LIMIT, absX * 0.48)

    setBlockedPreview({
      stageKey: nextStage.key,
      message,
      direction,
      phase: 'dragging',
      offsetX,
      progress: dragMagnitude,
    })
  }, [generationError, progress, stageAvailability, stageIndex])

  const handleStageTouchEnd = useCallback((event: TouchEvent) => {
    const start = touchStartRef.current
    const touch = event.changedTouches[0]
    const preview = blockedPreviewRef.current
    touchStartRef.current = null

    if (!start || !touch) {
      if (preview?.phase === 'dragging') {
        settleBlockedPreview(preview.stageKey, preview.direction)
      }
      return
    }

    const deltaX = touch.clientX - start.x
    const deltaY = touch.clientY - start.y
    const absX = Math.abs(deltaX)
    const absY = Math.abs(deltaY)

    if (absX < RESULT_STAGE_SWIPE_THRESHOLD || absX < absY * 1.25) {
      if (preview?.phase === 'dragging') {
        settleBlockedPreview(preview.stageKey, preview.direction)
      }
      return
    }

    const direction: StageMotionDirection = deltaX < 0 ? 'left' : 'right'
    const nextIndex = stageIndex + (direction === 'left' ? 1 : -1)
    const nextStage = RESULT_STAGES[nextIndex]

    if (nextStage && !stageAvailability[nextStage.key]) {
      settleBlockedPreview(nextStage.key, direction)
      requestStageSwitch(nextIndex, {
        direction,
        showBubble: false,
      })
      return
    }

    requestStageSwitch(nextIndex, {
      shake: true,
      direction,
    })
  }, [requestStageSwitch, settleBlockedPreview, stageAvailability, stageIndex])

  const handleStageTouchCancel = useCallback(() => {
    touchStartRef.current = null
    const preview = blockedPreviewRef.current
    if (preview?.phase === 'dragging') {
      settleBlockedPreview(preview.stageKey, preview.direction)
    }
  }, [settleBlockedPreview])

  const handleReturnHome = useCallback(() => {
    if (!canLeaveEditor()) return
    if (!enteredFromCard) {
      handleBackHome()
      return
    }

    if (isReturningHome) {
      return
    }

    const cardOpenSnapshot = readCardOpenRect()
    const returningCardId = returnCard?.id ?? cardOpenSnapshot?.cardId ?? null
    const rootElement = rootRef.current
    const returnSurfaceElement = returnSurfaceRef.current
    let finished = false

    const finishReturn = () => {
      if (finished) {
        return
      }

      finished = true
      if (contentExitTimerRef.current != null) {
        window.clearTimeout(contentExitTimerRef.current)
        contentExitTimerRef.current = null
      }
      if (returnTimerRef.current != null) {
        window.clearTimeout(returnTimerRef.current)
        returnTimerRef.current = null
      }
      markReturningHome(returningCardId, 'direct')
      suppressNextNavigationTransition()
      handleBackHome()
    }

    setIsReturningHome(true)
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reducedMotion) {
      finishReturn()
      return
    }

    setIsExitingContent(true)
    contentExitTimerRef.current = window.setTimeout(() => {
      contentExitTimerRef.current = null
      const didStartViewTransition = startResultCardReturnTransition(() => {
        markReturningHome(returningCardId, 'view-transition')
        return handleBackHome()
      }, returnSurfaceElement || rootElement)

      if (didStartViewTransition) {
        return
      }

      const cardOpenRect = cardOpenSnapshot
      const keyframes = rootElement && cardOpenRect
        ? resolveResultPageReturnKeyframes(rootElement.getBoundingClientRect(), cardOpenRect)
        : null

      if (!rootElement || !keyframes || typeof rootElement.animate !== 'function') {
        finishReturn()
        return
      }

      rootElement.style.transformOrigin = '0 0'
      rootElement.style.willChange = 'transform, clip-path, opacity'
      rootElement.animate(keyframes, {
        duration: RESULT_RETURN_FALLBACK_DURATION,
        easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
        fill: 'forwards',
      })

      returnTimerRef.current = window.setTimeout(finishReturn, RESULT_RETURN_FALLBACK_DURATION)
    }, RESULT_CONTENT_EXIT_DURATION)
  }, [canLeaveEditor, enteredFromCard, handleBackHome, isReturningHome, returnCard])

  const handleAction = async () => {
    if (enteredFromCard) {
      handleReturnHome()
      return
    }

    if (!isComplete) {
      handleBackHome()
      return
    }

    await handleComplete()
  }

  if (loading || !result) {
    return (
      <View
        className={classNames('reffo-result', 'reffo-result--loading', {
          'reffo-result--from-card': enteredFromCard,
          'reffo-result--from-generation': !enteredFromCard,
          'reffo-result--from-card-ready': enteredFromCard && isFromCardReady,
          'reffo-result--from-landing': enteredFromLanding,
          'reffo-result--returning-home': isReturningHome,
        })}
      >
        <View className='reffo-result__return-surface' aria-hidden='true' />
        {enteredFromLanding && !hideLandingHeader ? (
          <LandingFlowHeader
            className='reffo-create__landing-header--result'
            onBack={() => {
              if (!isCompleting) {
                void handleComplete()
              }
            }}
            onSkip={handleBackHome}
            progressStep={3}
            backLabel={isCompleting ? '保存中…' : '完成'}
          />
        ) : null}
        <Text className='reffo-result__loading-text'>{loading ? '加载中...' : '未找到结果'}</Text>
      </View>
    )
  }

  return (
    <View
      ref={rootRef as any}
      className={classNames('reffo-result', {
        'reffo-result--progress-complete': isBackgroundComplete,
        'reffo-result--from-card': enteredFromCard,
        'reffo-result--from-generation': !enteredFromCard,
        'reffo-result--from-landing': enteredFromLanding,
        'reffo-result--from-card-ready': enteredFromCard && isFromCardReady,
        'reffo-result--edge-enter-ready': enteredFromCard && isEdgeEnterReady,
        'reffo-result--returning-home': isReturningHome,
        'reffo-result--content-exiting': isExitingContent,
        'reffo-result--blocked-shake': isBlockedShaking,
        'reffo-result--blocked-preview': Boolean(blockedPreview),
        'reffo-result--blocked-dragging': blockedPreview?.phase === 'dragging',
        'reffo-result--blocked-settling': blockedPreview?.phase === 'settling',
        [`reffo-result--blocked-to-${blockedPreview?.direction}`]: Boolean(blockedPreview),
      })}
      style={resultStyle}
      onTouchStart={event => handleStageTouchStart(event as unknown as TouchEvent)}
      onTouchMove={event => handleStageTouchMove(event as unknown as TouchEvent)}
      onTouchEnd={event => handleStageTouchEnd(event as unknown as TouchEvent)}
      onTouchCancel={() => handleStageTouchCancel()}
    >
      <View
        ref={returnSurfaceRef as any}
        className='reffo-result__return-surface'
        aria-hidden='true'
      />
      {enteredFromLanding ? (
        hideLandingHeader ? null : (
          <LandingFlowHeader
            className='reffo-create__landing-header--result'
            onBack={() => {
              if (!isCompleting) {
                void handleComplete()
              }
            }}
            onSkip={handleBackHome}
            progressStep={3}
            backLabel={isCompleting ? '保存中…' : '完成'}
          />
        )
      ) : enteredFromCard ? (
        <>
          <View className='reffo-result__chrome reffo-result__chrome--back'>
            <View
              className={classNames('reffo-result__action reffo-result__action--back', {
                'reffo-result__action--disabled': isReturningHome,
              })}
              aria-disabled={isReturningHome}
              onClick={isReturningHome ? undefined : handleReturnHome}
            >
              <Image src={exitIcon} className='reffo-result__action-icon' mode='aspectFit' />
              <Text>{isReturningHome ? '返回中…' : '返回'}</Text>
            </View>
          </View>
          {needsCompletion ? (
            <View className='reffo-result__chrome'>
              <View className='reffo-result__action' role='button' aria-disabled={isCompleting}
                onClick={isCompleting ? undefined : () => void handleComplete()}>
                <Text>{isCompleting ? '保存中…' : '完成'}</Text>
              </View>
            </View>
          ) : canEditHistory ? (
            <View className='reffo-result__chrome'>
              <View
                className='reffo-result__action reffo-result__action--edit'
                onClick={() => {
                  void handleEditHistory()
                }}
              >
                <Image src={editIcon} className='reffo-result__action-icon' mode='aspectFit' />
                <Text>编辑简历</Text>
              </View>
            </View>
          ) : null}
        </>
      ) : (
        <View className='reffo-result__chrome'>
          <View
            className={classNames('reffo-result__action', {
              'reffo-result__action--edit': isResumeReady && canEditHistory && !needsCompletion,
              'reffo-result__action--disabled': isCompleting,
            })}
            aria-disabled={isCompleting}
            onClick={isCompleting ? undefined : isResumeReady && canEditHistory && !needsCompletion
              ? () => {
                  void handleEditHistory()
                }
              : handleAction}
          >
            {isResumeReady && canEditHistory && !needsCompletion ? (
              <Image src={editIcon} className='reffo-result__action-icon' mode='aspectFit' />
            ) : isResumeReady ? null : (
              <Image src={exitIcon} className='reffo-result__action-icon' mode='aspectFit' />
            )}
            <Text>{isCompleting ? '保存中…' : isResumeReady && canEditHistory && !needsCompletion ? '编辑简历' : isResumeReady ? '完成' : '退出生成'}</Text>
          </View>
        </View>
      )}

      <View className='reffo-result__blocked-underlay' aria-hidden='true'>
        <View className='reffo-result__blocked-card'>
          <View className='reffo-result__blocked-loader'>
            <View className='reffo-result__blocked-loader-dot' />
          </View>
          <Text className='reffo-result__blocked-stage'>
            {blockedPreviewStage?.label ?? '下一步'}
          </Text>
          <Text className='reffo-result__blocked-message'>
            {blockedPreview?.message ?? '步骤正在生成中'}
          </Text>
        </View>
      </View>

      <View className='reffo-result__shell reffo-responsive-page__frame'>
        <View className='reffo-result__content'>
          <View className='reffo-result__header'>
            <View className='reffo-result__title-viewport'>
              {stageTransition ? (
                <>
                  <View
                    key={`stage-title-${stageTransition.id}-from-${stageTransition.fromIndex}`}
                    className={classNames(
                      'reffo-result__motion-item',
                      'reffo-result__motion-item--exit',
                      `reffo-result__motion-item--to-${stageTransition.direction}`,
                    )}
                  >
                    <ResultStageTitle stage={RESULT_STAGES[stageTransition.fromIndex] ?? activeStage} />
                  </View>
                  <View
                    key={`stage-title-${stageTransition.id}-to-${stageTransition.toIndex}`}
                    className={classNames(
                      'reffo-result__motion-item',
                      'reffo-result__motion-item--enter',
                      `reffo-result__motion-item--to-${stageTransition.direction}`,
                    )}
                  >
                    <ResultStageTitle stage={RESULT_STAGES[stageTransition.toIndex] ?? activeStage} />
                  </View>
                </>
              ) : (
                <View
                  key={`stage-title-stable-${activeStage.key}`}
                  className='reffo-result__motion-item reffo-result__motion-item--stable'
                >
                  <ResultStageTitle stage={activeStage} />
                </View>
              )}
            </View>
            <View className='reffo-result__stage-switcher'>
              {readyStages.length > 0 ? (
                <View
                  className='reffo-result__tabs'
                  style={{
                    '--reffo-result-ready-count': readyStages.length,
                    '--reffo-result-active-ready-offset': `${activeReadyIndex * 100}%`,
                    '--reffo-result-tabs-width': `${readyStages.length * 55 + 8}px`,
                  } as CSSProperties}
                >
                  <View className='reffo-result__tab-indicator' />
                  {readyStages.map(stage => {
                    const index = RESULT_STAGES.findIndex(item => item.key === stage.key)
                    const stageStatus = getVisibleStageStatus(stage.key, progress)

                    return (
                      <View
                        key={stage.key}
                        className={classNames('reffo-result__tab', {
                          [`reffo-result__tab--${stage.key}`]: true,
                          'reffo-result__tab--active': index === stageIndex,
                          'reffo-result__tab--ready': stageStatus === 'ready' && index !== stageIndex,
                          'reffo-result__tab--failed': stageStatus === 'failed',
                        })}
                        onClick={() => requestStageSwitch(index)}
                        aria-label={stageStatus === 'failed' && stage.key === 'resume'
                          ? '重试最佳简历'
                          : stageStatus === 'failed' && stage.key === 'interview'
                            ? '重试面试建议'
                            : stage.label}
                      >
                        <Image
                          className='reffo-result__tab-icon'
                          src={stage.icon}
                          mode='aspectFit'
                        />
                      </View>
                    )
                  })}
                </View>
              ) : null}

              {blockedStages.map(stage => {
                const index = RESULT_STAGES.findIndex(item => item.key === stage.key)
                const stageStatus = getVisibleStageStatus(stage.key, progress)

                return (
                  <View
                    key={stage.key}
                    className={classNames('reffo-result__tab', 'reffo-result__tab--outside', {
                      [`reffo-result__tab--${stage.key}`]: true,
                      'reffo-result__tab--generating': stageStatus === 'generating',
                      'reffo-result__tab--pending': stageStatus === 'pending',
                      'reffo-result__tab--failed': stageStatus === 'failed',
                      'reffo-result__tab--blocked-bubble': blockedBubble?.stageKey === stage.key,
                    })}
                    onClick={() => requestStageSwitch(index)}
                    aria-label={stageStatus === 'failed' && stage.key === 'resume'
                      ? '重试最佳简历'
                      : stageStatus === 'failed' && stage.key === 'interview'
                        ? '重试面试建议'
                        : stage.label}
                  >
                    <Image
                      className='reffo-result__tab-icon'
                      src={stage.icon}
                      mode='aspectFit'
                    />
                    {blockedBubble?.stageKey === stage.key ? (
                      <FeedbackBubble placement='bottom' arrow='top-right'>
                        {blockedBubble.message}
                      </FeedbackBubble>
                    ) : null}
                  </View>
                )
              })}
            </View>
          </View>

          <View className='reffo-result__subtitle-viewport'>
            {stageTransition ? (
              <>
                <View
                  key={`stage-subtitle-${stageTransition.id}-from-${stageTransition.fromIndex}`}
                  className={classNames(
                    'reffo-result__motion-item',
                    'reffo-result__motion-item--exit',
                    `reffo-result__motion-item--to-${stageTransition.direction}`,
                  )}
                >
                  <Text className='reffo-result__subtitle'>
                    {(RESULT_STAGES[stageTransition.fromIndex] ?? activeStage).subtitle}
                  </Text>
                </View>
                <View
                  key={`stage-subtitle-${stageTransition.id}-to-${stageTransition.toIndex}`}
                  className={classNames(
                    'reffo-result__motion-item',
                    'reffo-result__motion-item--enter',
                    `reffo-result__motion-item--to-${stageTransition.direction}`,
                  )}
                >
                  <Text className='reffo-result__subtitle'>
                    {(RESULT_STAGES[stageTransition.toIndex] ?? activeStage).subtitle}
                  </Text>
                </View>
              </>
            ) : (
              <View
                key={`stage-subtitle-stable-${activeStage.key}`}
                className='reffo-result__motion-item reffo-result__motion-item--stable'
              >
                <Text className='reffo-result__subtitle'>
                  {activeStage.subtitle}
                </Text>
              </View>
            )}
          </View>
        </View>

        <View className='reffo-result__scroll-shell'>
          <View className='reffo-result__scroll-fade' />
          <View className='reffo-result__scroll-bottom-fade' />
          <ScrollView
            scrollY
            className='reffo-result__scroll'
            onTouchStart={event => handleStageTouchStart(event as unknown as TouchEvent)}
            onTouchMove={event => handleStageTouchMove(event as unknown as TouchEvent)}
            onTouchEnd={event => handleStageTouchEnd(event as unknown as TouchEvent)}
            onTouchCancel={() => handleStageTouchCancel()}
          >
            <View className='reffo-result__body'>
              <View className='reffo-result__stage-panel-viewport'>
                {stageTransition ? (
                  <>
                    <View
                      key={`stage-${stageTransition.id}-from-${stageTransition.fromIndex}`}
                      className={classNames(
                        'reffo-result__stage-panel',
                        'reffo-result__stage-panel--exit',
                        `reffo-result__stage-panel--to-${stageTransition.direction}`,
                      )}
                    >
                      <ResultContent
                        stage={RESULT_STAGES[stageTransition.fromIndex]?.key ?? activeStage.key}
                        result={result}
                        resumeContent={resumeContent}
                        jdContent={jdContent}
                        companyName={companyName}
                        positionName={positionName}
                        onOptimizedResumeChange={handleOptimizedResumeChange}
                        onCompletionDocumentChange={handleCompletionDocumentChange}
                        prepareDownload={prepareDownload}
                        retryCompletionSave={retryCompletionSave}
                        onEditingChange={handleEditingChange}
                        completionSaveStatus={completionSaveStatus}
                        recoveryConflict={recoveryConflict}
                        onLocateReference={handleLocateReference}
                        onInterviewRefresh={() => { if (canLeaveEditor()) void handleRetryStage('interview') }}
                      />
                    </View>
                    <View
                      key={`stage-${stageTransition.id}-to-${stageTransition.toIndex}`}
                      className={classNames(
                        'reffo-result__stage-panel',
                        'reffo-result__stage-panel--enter',
                        `reffo-result__stage-panel--to-${stageTransition.direction}`,
                      )}
                    >
                      <ResultContent
                        stage={RESULT_STAGES[stageTransition.toIndex]?.key ?? activeStage.key}
                        result={result}
                        resumeContent={resumeContent}
                        jdContent={jdContent}
                        companyName={companyName}
                        positionName={positionName}
                        onOptimizedResumeChange={handleOptimizedResumeChange}
                        onCompletionDocumentChange={handleCompletionDocumentChange}
                        prepareDownload={prepareDownload}
                        retryCompletionSave={retryCompletionSave}
                        onEditingChange={handleEditingChange}
                        completionSaveStatus={completionSaveStatus}
                        recoveryConflict={recoveryConflict}
                        onLocateReference={handleLocateReference}
                        onInterviewRefresh={() => { if (canLeaveEditor()) void handleRetryStage('interview') }}
                      />
                    </View>
                  </>
                ) : (
                  <View
                    key={`stage-stable-${activeStage.key}`}
                    className='reffo-result__stage-panel reffo-result__stage-panel--stable'
                  >
                    <ResultContent
                      stage={activeStage.key}
                      result={result}
                      resumeContent={resumeContent}
                      jdContent={jdContent}
                      companyName={companyName}
                      positionName={positionName}
                      onOptimizedResumeChange={handleOptimizedResumeChange}
                      onCompletionDocumentChange={handleCompletionDocumentChange}
                        prepareDownload={prepareDownload}
                        retryCompletionSave={retryCompletionSave}
                      onEditingChange={handleEditingChange}
                      completionSaveStatus={completionSaveStatus}
                      recoveryConflict={recoveryConflict}
                      onLocateReference={handleLocateReference}
                        onInterviewRefresh={() => { if (canLeaveEditor()) void handleRetryStage('interview') }}
                      reference={resumeReference}
                    />
                  </View>
                )}
              </View>

              {resumeReference && <p className='reffo-result__locate-status' role='status'>已定位：{resumeReference.location}</p>}

              {recoveryConflict && <div className='reffo-completion__recovery' role='alert'>
                <p className='reffo-completion__recovery-text'>这份历史和本地编辑稿都有更新，请选择要继续使用的版本。选择前不会覆盖历史。</p>
                <button type='button' className='reffo-completion__action reffo-completion__action--recovery' onClick={() => { if (canLeaveEditor()) void handleResolveRecovery?.('history').catch(() => feedback.error('恢复失败，请重试')) }}>载入历史版本</button>
                <button type='button' className='reffo-completion__action reffo-completion__action--recovery' onClick={() => { if (canLeaveEditor()) void handleResolveRecovery?.('session').catch(error => feedback.error(error instanceof Error ? error.message : '恢复失败，请重试')) }}>保留本地编辑稿</button>
              </div>}
              <Text className='reffo-result__disclaimer'>*内容由人工智能生成，请仔细检查</Text>
            </View>
          </ScrollView>
        </View>
      </View>
    </View>
  )
}
