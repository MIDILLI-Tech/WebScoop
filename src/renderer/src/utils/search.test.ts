import { expect, it } from 'vitest'
import { searchText } from './search'

it.each([
  ['İstanbul', 'istanbul'],
  ['İstanbul', 'İSTANBUL'],
  ['ISPARTA', 'ısparta'],
  ['Café', 'CAFE'],
  ['Привет', 'привет'],
  ['中文', '中文']
])('finds %s with %s', (name, query) => {
  expect(searchText(name)).toContain(searchText(query))
})

it('keeps different names apart', () => {
  expect(searchText('Ankara')).not.toContain(searchText('izmir'))
})
