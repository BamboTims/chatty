import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { SocketAuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { EnvironmentVariables } from '../common/config/env.config';
import { StructuredLoggerService } from '../common/logging/structured-logger.service';

interface ConnectionMeta {
  userId: string;
  deviceId: string;
  lastPingAt: number;
}

interface UnregisterConnectionResult {
  remainingConnections: number;
  lastPingAt?: number;
}

@Injectable()
export class ConnectionRegistryService implements OnModuleDestroy {
  private readonly connectionsByUserId = new Map<string, Set<string>>();
  private readonly metadataBySocketId = new Map<string, ConnectionMeta>();
  private readonly redis?: Redis;

  constructor(
    private readonly configService: ConfigService<EnvironmentVariables, true>,
    private readonly logger: StructuredLoggerService,
  ) {
    const redisUrl = this.configService.get('REDIS_URL', { infer: true });
    if (redisUrl) {
      this.redis = new Redis(redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
      });

      this.redis.on('error', (error) => {
        this.logger.warn('connection_registry.redis_error', {
          error: error.message,
        });
      });

      void this.redis.connect().catch((error: unknown) => {
        this.logger.warn('connection_registry.redis_connect_failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }

  async registerConnection(user: SocketAuthenticatedUser): Promise<boolean> {
    const existingConnections = this.connectionsByUserId.get(user.userId);
    const isFirstConnection =
      !existingConnections || existingConnections.size === 0;

    const socketIds = existingConnections ?? new Set<string>();
    socketIds.add(user.socketId);
    this.connectionsByUserId.set(user.userId, socketIds);

    this.metadataBySocketId.set(user.socketId, {
      userId: user.userId,
      deviceId: user.deviceId,
      lastPingAt: Date.now(),
    });

    await this.persistRegister(user);
    return isFirstConnection;
  }

  async unregisterConnection(
    userId: string,
    socketId: string,
  ): Promise<UnregisterConnectionResult> {
    const sockets = this.connectionsByUserId.get(userId);
    const metadata = this.metadataBySocketId.get(socketId);

    if (sockets) {
      sockets.delete(socketId);
      if (sockets.size === 0) {
        this.connectionsByUserId.delete(userId);
      } else {
        this.connectionsByUserId.set(userId, sockets);
      }
    }

    this.metadataBySocketId.delete(socketId);
    await this.persistUnregister(userId, socketId);

    return {
      remainingConnections: sockets?.size ?? 0,
      lastPingAt: metadata?.lastPingAt,
    };
  }

  async recordPing(socketId: string): Promise<void> {
    const metadata = this.metadataBySocketId.get(socketId);
    if (!metadata) {
      return;
    }

    metadata.lastPingAt = Date.now();
    this.metadataBySocketId.set(socketId, metadata);
    await this.persistPing(socketId, metadata.userId);
  }

  getActiveConnectionCount(userId: string): number {
    return this.connectionsByUserId.get(userId)?.size ?? 0;
  }

  isUserOnline(userId: string): boolean {
    return this.getActiveConnectionCount(userId) > 0;
  }

  getUserBySocketId(socketId: string): ConnectionMeta | undefined {
    return this.metadataBySocketId.get(socketId);
  }

  getStaleSocketIds(staleAfterMs: number): string[] {
    const threshold = Date.now() - staleAfterMs;
    return [...this.metadataBySocketId.entries()]
      .filter(([, metadata]) => metadata.lastPingAt < threshold)
      .map(([socketId]) => socketId);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      try {
        await this.redis.quit();
      } catch (error) {
        this.logger.warn('connection_registry.redis_quit_failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private async persistRegister(user: SocketAuthenticatedUser): Promise<void> {
    if (!this.redis) {
      return;
    }

    const presenceKey = this.userPresenceKey(user.userId);
    const socketKey = this.socketKey(user.socketId);
    try {
      await this.redis
        .multi()
        .sadd(presenceKey, user.socketId)
        .expire(presenceKey, 120)
        .hset(socketKey, {
          userId: user.userId,
          deviceId: user.deviceId,
          lastPingAt: Date.now().toString(),
        })
        .expire(socketKey, 120)
        .exec();
    } catch (error) {
      this.logger.warn('connection_registry.persist_register_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async persistUnregister(
    userId: string,
    socketId: string,
  ): Promise<void> {
    if (!this.redis) {
      return;
    }

    const presenceKey = this.userPresenceKey(userId);
    const socketKey = this.socketKey(socketId);
    try {
      await this.redis
        .multi()
        .srem(presenceKey, socketId)
        .del(socketKey)
        .exec();
    } catch (error) {
      this.logger.warn('connection_registry.persist_unregister_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async persistPing(socketId: string, userId: string): Promise<void> {
    if (!this.redis) {
      return;
    }

    const socketKey = this.socketKey(socketId);
    const presenceKey = this.userPresenceKey(userId);
    try {
      await this.redis
        .multi()
        .hset(socketKey, {
          lastPingAt: Date.now().toString(),
        })
        .expire(socketKey, 120)
        .expire(presenceKey, 120)
        .exec();
    } catch (error) {
      this.logger.warn('connection_registry.persist_ping_failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private userPresenceKey(userId: string): string {
    return `presence:user:${userId}:sockets`;
  }

  private socketKey(socketId: string): string {
    return `presence:socket:${socketId}`;
  }
}
