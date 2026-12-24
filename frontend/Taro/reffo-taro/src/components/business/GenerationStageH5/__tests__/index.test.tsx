import {act, fireEvent, render, screen} from '@testing-library/react'
import GenerationStageH5 from '../index'

jest.mock('@/components/business/HomeCardDeck/HomeScoreCard.h5', () => ({
  __esModule: true,
  default: () => <div data-testid='generation-card' />,
}))

jest.mock('@/utils', () => ({
  useVisualTier: () => ({tier: 'basic'}),
}))

describe('GenerationStageH5', () => {
  const state = {
    resumeTitle: '我的简历',
    companyName: 'Reffo',
    positionName: '前端工程师',
    baseLocation: '上海',
    monogram: '我',
    phase: 'resume_analysis' as const,
  }

  test('只接收展示状态并渲染生成态内容', () => {
    render(<GenerationStageH5 state={state} onCancelGeneration={jest.fn()} />)

    expect(screen.getByTestId('create-analysis-stage')).toBeTruthy()
    expect(screen.getByTestId('generation-card')).toBeTruthy()
    for (const label of ['分析简历', '分析 JD', '人岗匹配']) expect(screen.getAllByText(label).length).toBeGreaterThan(0)
    expect(screen.getByText('正在为你的目标岗位量身定做相契简历……')).toBeTruthy()
    expect(screen.getAllByText('我的简历')).toHaveLength(1)
    expect(screen.getByTestId('generation-title-reel-track').getAttribute('data-reel-count')).toBe('4')
  })

  test('标题轮播去重相同文案', () => {
    render(
      <GenerationStageH5
        state={{
          resumeTitle: 'web 前端',
          companyName: 'web 前端',
          positionName: 'web 前端',
          baseLocation: 'web 前端',
          monogram: 'W',
          phase: 'resume_analysis',
        }}
        onCancelGeneration={jest.fn()}
      />,
    )

    expect(screen.getAllByText('web 前端')).toHaveLength(1)
  })

  test('标题轮播运行时不产生反向复位状态', () => {
    jest.useFakeTimers()
    try {
      render(<GenerationStageH5 state={state} onCancelGeneration={jest.fn()} />)
      const track = screen.getByTestId('generation-title-reel-track')

      act(() => { jest.advanceTimersByTime(2400 * 4) })
      expect(track.className).toBe('reffo-create-generation__title-reel-track')

      act(() => { jest.advanceTimersByTime(2400) })
      expect(track.className).toBe('reffo-create-generation__title-reel-track')
    } finally {
      jest.useRealTimers()
    }
  })

  test.each([
    ['resume_analysis', 'generation-progress-resume_analysis', 'active'],
    ['job_analysis', 'generation-progress-job_analysis', 'active'],
    ['matching', 'generation-progress-matching', 'active'],
    ['generation', 'generation-progress-matching', 'done'],
  ] as const)('阶段 %s 由 task phase 驱动进度', (phase, activeStep, status) => {
    render(
      <GenerationStageH5
        state={{...state, phase}}
        onCancelGeneration={jest.fn()}
      />,
    )

    expect(screen.getByTestId(activeStep).getAttribute('data-status')).toBe(status)
    expect(screen.queryByTestId('generation-presentation-analyzing')).toBeNull()
  })

  test('通过 header 插槽承载页面私有头部', () => {
    render(
      <GenerationStageH5
        state={state}
        onCancelGeneration={jest.fn()}
        header={<div data-testid='landing-header'>返回</div>}
      />,
    )

    expect(screen.getByTestId('landing-header')).toBeTruthy()
  })

  test('取消操作只触发回调', () => {
    const onCancelGeneration = jest.fn()
    render(<GenerationStageH5 state={state} onCancelGeneration={onCancelGeneration} />)

    fireEvent.click(screen.getByTestId('analysis-cancel-action'))

    expect(onCancelGeneration).toHaveBeenCalledTimes(1)
  })
})
