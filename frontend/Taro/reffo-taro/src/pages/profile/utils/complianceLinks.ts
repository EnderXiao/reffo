export type ComplianceDocument = 'privacy' | 'terms'

export function getPublishedComplianceUrl(document: ComplianceDocument): string | null {
  const configuredUrl = document === 'privacy'
    ? process.env.REFFO_PRIVACY_POLICY_URL
    : process.env.REFFO_TERMS_URL

  if (!configuredUrl) return null

  try {
    const url = new URL(configuredUrl)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    return url.href
  } catch {
    return null
  }
}

export function isComplianceDraft(markdown: string): boolean {
  return /【待人工补充|待确认|尚未实现|不应面向真实用户/.test(markdown)
}
