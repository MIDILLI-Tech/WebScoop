import { describe, expect, it } from 'vitest'
import { formatDateTime, formatLogTime, logTimestamp, projectDate, regionalLocale } from './datetime'

// Local time without a zone, so the result does not depend on the machine.
const value = '2026-03-09T14:05:00'
const plain = (text: string): string => text.replace(/\s/g, ' ')

describe('formatDateTime', () => {
  it.each([
    ['tr', [], '09.03.2026 14:05'],
    ['de', [], '09.03.2026, 14:05'],
    ['en', ['en-US'], '03/09/2026, 02:05 PM'],
    ['en', ['en-GB'], '09/03/2026, 14:05'],
    ['fr', [], '09/03/2026 14:05']
  ])('writes day, month, year, hour and minute for %s %j', (language, system, expected) => {
    expect(plain(formatDateTime(value, language, system))).toBe(expected)
  })

  it('returns nothing for missing or broken dates', () => {
    expect(formatDateTime('', 'tr', [])).toBe('')
    expect(formatDateTime(null, 'tr', [])).toBe('')
    expect(formatDateTime('gestern', 'tr', [])).toBe('')
  })
})

describe('regionalLocale', () => {
  it('uses the system region only for the same language', () => {
    expect(regionalLocale('de', ['en-US', 'de-AT'])).toBe('de-AT')
    expect(regionalLocale('tr', ['de-DE', 'en-US'])).toBe('tr')
  })
})

describe('projectDate', () => {
  const updatedAt = '2026-03-10T00:00:00Z'
  const stats = { endTime: '2026-03-09T00:00:00Z' }

  it('is the finish time only for completed projects', () => {
    expect(projectDate({ status: 'completed', updatedAt, stats })).toBe(stats.endTime)
    expect(projectDate({ status: 'completed', updatedAt })).toBe(updatedAt)
    expect(projectDate({ status: 'crawling', updatedAt, stats })).toBe(updatedAt)
  })
})

describe('log times', () => {
  const time = new Date(2026, 2, 9, 14, 5, 7).getTime()

  it('shows the time in the language of the app', () => {
    expect(formatLogTime(time, 'tr', [])).toBe('14:05:07')
    expect(plain(formatLogTime(time, 'en', ['en-US']))).toBe('2:05:07 PM')
  })

  it('writes the day into copied logs', () => {
    expect(logTimestamp(time)).toBe('2026-03-09 14:05:07')
  })
})
