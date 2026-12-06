const windowMs = 10_000;
const limits = { mcp: 300, browser: 120 } as const;
type Channel = keyof typeof limits;

export function createRequestBudget(clock: () => number = () => performance.now()) {
  const windows: Record<Channel, { count: number; until: number }> = {
    mcp: { count: 0, until: 0 },
    browser: { count: 0, until: 0 },
  };
  return (channel: Channel): number | null => {
    const now = clock();
    const current = windows[channel];
    if (now >= current.until) {
      current.count = 0;
      current.until = now + windowMs;
    }
    if (current.count >= limits[channel]) return Math.ceil((current.until - now) / 1000);
    current.count++;
    return null;
  };
}
