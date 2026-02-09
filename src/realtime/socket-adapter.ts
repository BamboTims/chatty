import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';
import { EnvironmentVariables } from '../common/config/env.config';
import { StructuredLoggerService } from '../common/logging/structured-logger.service';

class RedisIoAdapter extends IoAdapter {
  private adapterConstructor?: ReturnType<typeof createAdapter>;
  private pubClient?: Redis;
  private subClient?: Redis;

  constructor(
    app: INestApplication,
    private readonly redisUrl: string,
    private readonly logger: StructuredLoggerService,
  ) {
    super(app);
  }

  async connectToRedis(): Promise<void> {
    this.pubClient = new Redis(this.redisUrl, { lazyConnect: true });
    this.subClient = this.pubClient.duplicate();

    await Promise.all([this.pubClient.connect(), this.subClient.connect()]);
    this.adapterConstructor = createAdapter(this.pubClient, this.subClient);

    this.logger.log('socket_adapter.redis_connected', {
      redisUrl: this.redisUrl,
    });
  }

  createIOServer(port: number, options?: ServerOptions): Server {
    const server = super.createIOServer(port, options) as Server;
    if (this.adapterConstructor) {
      server.adapter(this.adapterConstructor);
    }
    return server;
  }
}

export async function configureSocketAdapter(
  app: INestApplication,
): Promise<void> {
  const configService =
    app.get<ConfigService<EnvironmentVariables, true>>(ConfigService);
  const logger = app.get(StructuredLoggerService);

  const redisAdapterEnabled = configService.getOrThrow(
    'REDIS_ADAPTER_ENABLED',
    { infer: true },
  );
  const redisUrl = configService.get('REDIS_URL', { infer: true });

  if (!redisAdapterEnabled || !redisUrl) {
    logger.log('socket_adapter.redis_disabled');
    return;
  }

  const redisAdapter = new RedisIoAdapter(app, redisUrl, logger);
  try {
    await redisAdapter.connectToRedis();
    app.useWebSocketAdapter(redisAdapter);
  } catch (error) {
    logger.warn('socket_adapter.redis_failed_fallback', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
