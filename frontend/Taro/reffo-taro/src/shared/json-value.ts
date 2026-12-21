// 由 shared/sync-resume-completion.mjs 生成，请修改 shared/json-value.ts 后重新同步。
/** JSON 内容的稳定表示。对象键顺序不影响相等性，数组顺序和所有可持久化字段仍参与比较。 */
export function stableJsonStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${Array.from(value, stableJsonStringify).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort()
    .filter(key => (value as Record<string, unknown>)[key] !== undefined)
    .map(key => `${JSON.stringify(key)}:${stableJsonStringify((value as Record<string, unknown>)[key])}`).join(',')}}`
  return JSON.stringify(value) ?? 'null'
}
