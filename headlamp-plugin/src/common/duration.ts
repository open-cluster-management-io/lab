export function elapsedTime(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return '-';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return seconds + 's';
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return Math.floor(hours / 24) + 'd ' + (hours % 24) + 'h';
  return (hours ? hours + 'h ' : '') + (minutes % 60) + 'm';
}

const units: Record<string, number> = { h: 3600000, m: 60000, s: 1000, ms: 1 };
export function durationMs(value?: string) {
  if (!value || !/^(?:\d+(?:\.\d+)?(?:ms|[hms]))+$/.test(value)) return;
  return Array.from(value.matchAll(/(\d+(?:\.\d+)?)(ms|[hms])/g)).reduce(
    (total, m) => total + Number(m[1]) * units[m[2]],
    0
  );
}
