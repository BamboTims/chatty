import { Controller, Get, Header } from '@nestjs/common';
import { MetricsService } from './metrics.service';

@Controller('metrics')
export class MetricsController {
  constructor(private readonly metricsService: MetricsService) {}

  @Get()
  @Header('Content-Type', 'text/plain; version=0.0.4')
  getMetrics(): string {
    const snapshot = this.metricsService.snapshot();
    const lines = [
      '# TYPE chatty_process_uptime_seconds gauge',
      `chatty_process_uptime_seconds ${Math.floor(process.uptime())}`,
    ];

    for (const [metric, value] of Object.entries(snapshot)) {
      const normalized = metric.replace(/[^a-zA-Z0-9_]/g, '_');
      lines.push(`# TYPE ${normalized} gauge`);
      lines.push(`${normalized} ${value}`);
    }

    return `${lines.join('\n')}\n`;
  }
}
