import { expect, test } from 'bun:test'
import { APP_NAME } from './index'

test('shared package is importable', () => {
  expect(APP_NAME).toBe('gsa')
})
