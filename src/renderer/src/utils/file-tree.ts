export interface TreeNode {
  name: string
  path: string
  isDir: boolean
  size: number
  children?: TreeNode[]
}

/** Keep matching files and folders; a matching folder keeps all its content. */
export function filterTree(nodes: TreeNode[], search: string): TreeNode[] {
  const query = search.toLowerCase()
  return nodes.reduce<TreeNode[]>((result, node) => {
    if (node.name.toLowerCase().includes(query)) {
      result.push(node)
    } else if (node.isDir) {
      const children = filterTree(node.children || [], query)
      if (children.length > 0) result.push({ ...node, children })
    }
    return result
  }, [])
}
