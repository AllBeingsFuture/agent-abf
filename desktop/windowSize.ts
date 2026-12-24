// Work areas are already in DIP. Allow for the resize frame and fractional DPI rounding.
export function windowSize(workArea?: { width: number; height: number }) {
  const width = workArea ? Math.min(1180, Math.max(1, workArea.width - 16)) : 1030
  const height = workArea ? Math.min(780, Math.max(1, workArea.height - 16)) : 650
  return { width, height, minWidth: Math.min(width, 1030), minHeight: Math.min(height, 650) }
}
