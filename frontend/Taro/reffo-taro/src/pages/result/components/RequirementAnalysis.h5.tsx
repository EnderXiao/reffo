import {Image, Text, View} from '@tarojs/components'
import quoteIcon from '@/assets/result/quote.svg'
import {normalizeRequirementAnalysis} from '@/utils/requirement-analysis'
import './requirement-analysis.h5.scss'

export function RequirementAnalysisPanel({value, complete = true}: {value: unknown; complete?: boolean}) {
  const analysis = normalizeRequirementAnalysis(value)
  const portrait = analysis?.portrait?.text
  const message = analysis?.portraitStatus === 'insufficient_job'
    ? '当前岗位描述未提供足够的核心职责，暂时无法形成候选人画像'
    : analysis?.portraitStatus === 'legacy_basis_missing'
      ? '这条历史记录缺少可核对的岗位描述，暂时无法恢复画像'
      : '暂时无法获取岗位画像，请联网后重新打开这条结果'

  if (!complete) return null

  return (
    <View className='reffo-requirements' role='region' aria-label='岗位理想候选人画像'>
      <View className='reffo-requirements__header'>
        <Image className='reffo-requirements__quote' src={quoteIcon} mode='aspectFit' aria-hidden='true' />
        <Text className='reffo-requirements__title'>岗位理想候选人画像</Text>
      </View>
      <Text className='reffo-requirements__text'>{portrait || message}</Text>
    </View>
  )
}
