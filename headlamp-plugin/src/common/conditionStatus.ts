/** One line per condition set: type, status, reason and message, separated for scanning. */
export function conditionSummary(
  conditions: Array<{ type: string; status: string; reason?: string; message?: string }>
) {
  return (
    conditions
      .map(c => [c.type, c.status, c.reason, c.message].filter(Boolean).join(' · '))
      .join(' / ') || '-'
  );
}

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
