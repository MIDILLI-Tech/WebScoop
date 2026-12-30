import { posix } from 'node:path'

const PLACEHOLDER_DIR = '_webscoop'
const PLACEHOLDER_FILE = 'placeholder.svg'
const ORIGINAL_ADDRESS = /(?:^|\/)_webscoop\/placeholder\.svg#(\S+)$/

/** Output-root path of the placeholder inside the folder of `hostFolder`. */
export function imagePlaceholderPath(hostFolder: string): string {
  return posix.join(hostFolder, PLACEHOLDER_DIR, PLACEHOLDER_FILE)
}

/**
 * Link to the placeholder that remembers the address of the picture, so a later
 * download can still use it: "../_webscoop/placeholder.svg#https%3A%2F%2F…".
 */
export function withOriginalAddress(placeholderLink: string, imageUrl: string): string {
  const encoded = encodeURIComponent(imageUrl).replace(
    /['()*!]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  )
  return `${placeholderLink}#${encoded}`
}

/** Address of the picture that a placeholder link stands for; null for other links. */
export function originalImageAddress(link: string): string | null {
  const encoded = ORIGINAL_ADDRESS.exec(link)?.[1]
  if (!encoded) return null
  try {
    const address = decodeURIComponent(encoded)
    return /^https?:/i.test(address) && URL.canParse(address) ? address : null
  } catch {
    return null
  }
}

/** A soft gray picture frame, so the page shows an image offline. */
export const IMAGE_PLACEHOLDER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
  <rect width="640" height="360" fill="#e8edf0"/>
  <g fill="none" stroke="#9aa8b0" stroke-width="10" stroke-linecap="round" stroke-linejoin="round">
    <rect x="170" y="96" width="300" height="168" rx="14"/>
    <circle cx="242" cy="150" r="22"/>
    <path d="M190 242l84-82 58 54 44-38 74 66"/>
  </g>
</svg>
`
