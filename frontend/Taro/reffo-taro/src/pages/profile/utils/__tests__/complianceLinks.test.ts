import {getPublishedComplianceUrl, isComplianceDraft} from '../complianceLinks'

describe('complianceLinks', () => {
  const originalPrivacyUrl = process.env.REFFO_PRIVACY_POLICY_URL
  const originalTermsUrl = process.env.REFFO_TERMS_URL

  afterEach(() => {
    if (originalPrivacyUrl === undefined) delete process.env.REFFO_PRIVACY_POLICY_URL
    else process.env.REFFO_PRIVACY_POLICY_URL = originalPrivacyUrl
    if (originalTermsUrl === undefined) delete process.env.REFFO_TERMS_URL
    else process.env.REFFO_TERMS_URL = originalTermsUrl
  })

  test('只有公开 HTTPS 地址可作为已发布文件链接', () => {
    process.env.REFFO_PRIVACY_POLICY_URL = 'https://example.com/privacy'
    process.env.REFFO_TERMS_URL = 'http://example.com/terms'

    expect(getPublishedComplianceUrl('privacy')).toBe('https://example.com/privacy')
    expect(getPublishedComplianceUrl('terms')).toBeNull()
  })

  test('工作草案中的待确认信息会触发未发布状态', () => {
    expect(isComplianceDraft('主体：【待人工补充】')).toBe(true)
    expect(isComplianceDraft('Reffo 服务规则全文')).toBe(false)
  })
})
