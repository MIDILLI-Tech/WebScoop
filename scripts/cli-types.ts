export interface UrlStatusRow {
  status: string
  parentUrl: string | null
  depth: number
  pageDepth?: number
  finalUrl?: string
  error?: string
  localPath?: string
  contentType?: string
  /** True once the links inside the saved file point to local paths. */
  rewritten?: boolean
  /** Original text encoding of the saved file, used by update runs. */
  pageCharset?: string
}
