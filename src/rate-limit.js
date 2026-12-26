export function createRateLimiter({ limit, windowMs, now = Date.now }) {
  if (!Number.isInteger(limit) || limit < 1 || !Number.isFinite(windowMs) || windowMs < 1) {
    throw new Error("Rate limiter requires a positive limit and window.");
  }

  const buckets = new Map();
  let requestCount = 0;

  return {
    check(key) {
      const currentTime = now();
      let bucket = buckets.get(key);
      if (!bucket || currentTime - bucket.startedAt >= windowMs) {
        bucket = { startedAt: currentTime, count: 0 };
        buckets.set(key, bucket);
      }

      requestCount += 1;
      if (requestCount % 1000 === 0) {
        for (const [bucketKey, candidate] of buckets) {
          if (currentTime - candidate.startedAt >= windowMs) {
            buckets.delete(bucketKey);
          }
        }
      }

      if (bucket.count >= limit) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(
            1,
            Math.ceil((bucket.startedAt + windowMs - currentTime) / 1000),
          ),
        };
      }

      bucket.count += 1;
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
}
