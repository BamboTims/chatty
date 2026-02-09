import { Injectable } from '@nestjs/common';

@Injectable()
export class MetricsService {
  private readonly counters = new Map<string, number>();

  increment(metric: string, value = 1): void {
    const current = this.counters.get(metric) ?? 0;
    this.counters.set(metric, current + value);
  }

  set(metric: string, value: number): void {
    this.counters.set(metric, value);
  }

  measure(metric: string): () => void {
    const startedAt = Date.now();
    return () => {
      const elapsed = Date.now() - startedAt;
      this.set(metric, elapsed);
    };
  }

  snapshot(): Record<string, number> {
    return Object.fromEntries(this.counters.entries());
  }
}
