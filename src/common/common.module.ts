import { Global, Module } from '@nestjs/common';
import { HttpLoggingInterceptor } from './http/http-logging.interceptor';
import { StructuredLoggerService } from './logging/structured-logger.service';
import { MetricsController } from './metrics/metrics.controller';
import { MetricsService } from './metrics/metrics.service';
import { RateLimitService } from './rate-limit/rate-limit.service';
import { RealtimeEmitterService } from './realtime/realtime-emitter.service';

@Global()
@Module({
  controllers: [MetricsController],
  providers: [
    StructuredLoggerService,
    MetricsService,
    HttpLoggingInterceptor,
    RateLimitService,
    RealtimeEmitterService,
  ],
  exports: [
    StructuredLoggerService,
    MetricsService,
    HttpLoggingInterceptor,
    RateLimitService,
    RealtimeEmitterService,
  ],
})
export class CommonModule {}
