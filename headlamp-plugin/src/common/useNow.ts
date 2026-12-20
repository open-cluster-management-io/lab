import { useEffect, useState } from 'react';

/** Re-renders every 10 seconds while enabled, for comparisons against a deadline. */
export function useNow(enabled = true) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setNow(Date.now()), 10000);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}
