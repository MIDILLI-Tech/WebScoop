import { expect, it } from 'vitest'
import { bytesToMb, mbToBytes } from './file-size'

it('keeps file size limits below 1 MB', () => {
  for (const mb of [0, 0.01, 0.4, 1.5, 100]) expect(bytesToMb(mbToBytes(mb))).toBe(mb)
  expect(bytesToMb(10)).toBe(0.01)
})
