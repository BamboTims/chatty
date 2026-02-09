import { Injectable, Logger } from '@nestjs/common';

type LogContext = Record<string, unknown>;

@Injectable()
export class StructuredLoggerService {
  private readonly logger = new Logger('Chatty');

  log(event: string, context: LogContext = {}): void {
    this.logger.log(JSON.stringify({ level: 'info', event, ...context }));
  }

  warn(event: string, context: LogContext = {}): void {
    this.logger.warn(JSON.stringify({ level: 'warn', event, ...context }));
  }

  error(event: string, error: unknown, context: LogContext = {}): void {
    this.logger.error(
      JSON.stringify({
        level: 'error',
        event,
        error: this.serializeError(error),
        ...context,
      }),
    );
  }

  private serializeError(error: unknown): Record<string, unknown> {
    if (error instanceof Error) {
      return {
        name: error.name,
        message: error.message,
        stack: error.stack,
      };
    }

    if (typeof error === 'object' && error !== null) {
      return error as Record<string, unknown>;
    }

    return { message: String(error) };
  }
}
