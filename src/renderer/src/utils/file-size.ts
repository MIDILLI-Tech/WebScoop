const MB = 1024 * 1024

/** For a field in MB. Small limits stay above 0, which means "no limit". */
export function bytesToMb(bytes: number): number {
  return bytes > 0 ? Math.max(0.01, Math.round((bytes / MB) * 100) / 100) : 0
}

export function mbToBytes(mb: number): number {
  return Math.round(mb * MB)
}
