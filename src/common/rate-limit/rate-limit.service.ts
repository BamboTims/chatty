import { Injectable } from '@nestjs/common';

interface SlidingWindowBucket {
  timestamps: number[];
}

@Injectable()
export class RateLimitService {
  private readonly buckets = new Map<string, SlidingWindowBucket>();

  allow(
    key: string,
    limit: number,
    windowMs: number,
    now = Date.now(),
  ): boolean {
    const bucket = this.buckets.get(key) ?? { timestamps: [] };
    const threshold = now - windowMs;
    bucket.timestamps = bucket.timestamps.filter(
      (timestamp) => timestamp > threshold,
    );

    if (bucket.timestamps.length >= limit) {
      this.buckets.set(key, bucket);
      return false;
    }

    bucket.timestamps.push(now);
    this.buckets.set(key, bucket);
    return true;
  }

  clear(key: string): void {
    this.buckets.delete(key);
  }

  clearAll(): void {
    this.buckets.clear();
  }
}
