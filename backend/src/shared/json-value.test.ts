import {expect, test} from 'bun:test'
import {stableJsonStringify} from './json-value'

test('JSON 对象字段排列和未持久化的 undefined 不影响内容相等性', () => {
  const left = {blocks: [{kind: 'text', origin: 'user', markdown: '示例', unused: undefined}], revision: 3}
  const right = {revision: 3, blocks: [{markdown: '示例', origin: 'user', kind: 'text'}]}
  expect(stableJsonStringify(left)).toBe(stableJsonStringify(right))
  expect(stableJsonStringify({fill: null})).not.toBe(stableJsonStringify({}))
  expect(stableJsonStringify({revision: 3})).not.toBe(stableJsonStringify({revision: '3'}))
})

test('JSON 数组保留位置和重复元素，隐藏字段仍参与比较', () => {
  expect(stableJsonStringify(['a', 'b'])).not.toBe(stableJsonStringify(['b', 'a']))
  expect(stableJsonStringify(['a', 'a'])).not.toBe(stableJsonStringify(['a']))
  expect(stableJsonStringify({origin: 'generated'})).not.toBe(stableJsonStringify({origin: 'user'}))
  expect(stableJsonStringify([undefined, , null])).toBe('[null,null,null]')
})
