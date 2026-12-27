import { expect, it } from 'vitest'
import { requestTimeout } from '../types'

it('never waits without an end', () => {
  expect([0, -5000, undefined, NaN].map(requestTimeout)).toEqual([30_000, 30_000, 30_000, 30_000])
  expect(requestTimeout(5000)).toBe(5000)
})
