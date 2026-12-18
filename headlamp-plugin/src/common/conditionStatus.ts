/** Maps Kubernetes condition status to the severity used in OCM tables and the Map. */
export function conditionToStatus(
  status?: string | null,
  reason?: string,
  progressingReason?: string
): 'success' | 'warning' | 'error' | 'unknown' {
  if (status === 'True') return 'success';
  if (status === 'False')
    return progressingReason && reason === progressingReason ? 'warning' : 'error';
  return 'unknown';
}
