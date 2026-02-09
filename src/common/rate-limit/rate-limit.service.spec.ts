import { RateLimitService } from './rate-limit.service';

describe('RateLimitService', () => {
  let service: RateLimitService;

  beforeEach(() => {
    service = new RateLimitService();
  });

  it('allows requests under the limit and blocks when exceeded', () => {
    const key = 'socket:event';
    expect(service.allow(key, 2, 1000, 1)).toBe(true);
    expect(service.allow(key, 2, 1000, 2)).toBe(true);
    expect(service.allow(key, 2, 1000, 3)).toBe(false);
  });

  it('allows again after the time window expires', () => {
    const key = 'socket:event';
    expect(service.allow(key, 1, 1000, 1)).toBe(true);
    expect(service.allow(key, 1, 1000, 500)).toBe(false);
    expect(service.allow(key, 1, 1000, 1200)).toBe(true);
  });
});
