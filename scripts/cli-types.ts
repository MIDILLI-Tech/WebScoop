export interface UrlStatusRow {
  status: string
  parentUrl: string | null
  depth: number
  error?: string
  localPath?: string
  contentType?: string
  /** True once the links inside the saved file point to local paths. */
  rewritten?: boolean
}
