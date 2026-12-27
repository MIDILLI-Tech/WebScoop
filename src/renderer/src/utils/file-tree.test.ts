import { describe, expect, it } from 'vitest'
import { filterTree, type TreeNode } from './file-tree'

const file = (path: string): TreeNode => ({ name: path.split('/').pop()!, path, isDir: false, size: 1 })
const dir = (path: string, children: TreeNode[]): TreeNode => ({ ...file(path), isDir: true, children })
const tree = [
  dir('site', [dir('site/docs', [dir('site/docs/intro', [file('site/docs/intro/index.html')])]), file('site/s.css')])
]
const paths = (nodes: TreeNode[]): string[] =>
  nodes.flatMap((node) => [node.path, ...paths(node.children ?? [])])

describe('filterTree', () => {
  it('finds folders by name and keeps their files', () => {
    expect(paths(filterTree(tree, 'INTRO'))).toEqual([
      'site', 'site/docs', 'site/docs/intro', 'site/docs/intro/index.html'
    ])
  })

  it('finds files and drops branches without a match', () => {
    expect(paths(filterTree(tree, '.css'))).toEqual(['site', 'site/s.css'])
    expect(filterTree(tree, 'missing')).toEqual([])
    expect(filterTree([file('İletişim.html')], 'iletisim')).toHaveLength(1)
  })
})
