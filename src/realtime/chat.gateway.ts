import { HttpStatus, OnModuleDestroy, UseGuards } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { AuthTokenService } from '../auth/auth-token.service';
import { WsJwtGuard } from '../auth/guards/ws-jwt.guard';
import type { SocketAuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { EnvironmentVariables } from '../common/config/env.config';
import { ChatError } from '../common/errors/chat-error';
import { ErrorCode } from '../common/errors/error-code.enum';
import { StructuredLoggerService } from '../common/logging/structured-logger.service';
import { MetricsService } from '../common/metrics/metrics.service';
import { RateLimitService } from '../common/rate-limit/rate-limit.service';
import { ackError, AckResponse, ackOk } from '../common/realtime/ack-response';
import { RealtimeEmitterService } from '../common/realtime/realtime-emitter.service';
import { ConversationsService } from '../conversations/conversations.service';
import { SendMessageDto } from '../messages/dto/send-message.dto';
import { MessagesService } from '../messages/messages.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PresenceService } from '../presence/presence.service';
import { ReceiptDeliveredDto } from '../receipts/dto/receipt-delivered.dto';
import { ReceiptReadDto } from '../receipts/dto/receipt-read.dto';
import { ReceiptsService } from '../receipts/receipts.service';
import { SyncService } from '../sync/sync.service';
import { ConversationJoinDto } from './dto/conversation-join.dto';
import { ConversationLeaveDto } from './dto/conversation-leave.dto';
import { PresencePingDto } from './dto/presence-ping.dto';
import { TypingDto } from './dto/typing.dto';
import { conversationRoom, userRoom } from './rooms';
import { ConnectionRegistryService } from './connection-registry.service';

interface SocketWithUser extends Socket {
  data: {
    user?: SocketAuthenticatedUser;
  } & Record<string, unknown>;
}

@WebSocketGateway({
  cors: {
    origin: '*',
  },
})
@UseGuards(WsJwtGuard)
export class ChatGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleDestroy
{
  @WebSocketServer()
  private server!: Server;

  private readonly typingTimeouts = new Map<string, NodeJS.Timeout>();
  private staleSweepTimer?: NodeJS.Timeout;

  private readonly typingTtlMs: number;
  private readonly presencePingIntervalMs: number;
  private readonly presenceStaleAfterMs: number;
  private readonly typingRateLimitMax: number;
  private readonly typingRateLimitWindowMs: number;
  private readonly presenceRateLimitMax: number;
  private readonly presenceRateLimitWindowMs: number;
  private readonly messageRateLimitMax: number;
  private readonly messageRateLimitWindowMs: number;

  constructor(
    private readonly configService: ConfigService<EnvironmentVariables, true>,
    private readonly authTokenService: AuthTokenService,
    private readonly conversationsService: ConversationsService,
    private readonly messagesService: MessagesService,
    private readonly notificationsService: NotificationsService,
    private readonly presenceService: PresenceService,
    private readonly receiptsService: ReceiptsService,
    private readonly syncService: SyncService,
    private readonly connectionRegistry: ConnectionRegistryService,
    private readonly logger: StructuredLoggerService,
    private readonly metrics: MetricsService,
    private readonly rateLimitService: RateLimitService,
    private readonly realtimeEmitter: RealtimeEmitterService,
  ) {
    this.typingTtlMs = this.configService.getOrThrow('TYPING_TTL_MS', {
      infer: true,
    });
    this.presencePingIntervalMs = this.configService.getOrThrow(
      'PRESENCE_PING_INTERVAL_MS',
      {
        infer: true,
      },
    );
    this.presenceStaleAfterMs = this.configService.getOrThrow(
      'PRESENCE_STALE_AFTER_MS',
      {
        infer: true,
      },
    );
    this.typingRateLimitMax = this.configService.getOrThrow(
      'WS_TYPING_RATE_LIMIT_MAX',
      {
        infer: true,
      },
    );
    this.typingRateLimitWindowMs = this.configService.getOrThrow(
      'WS_TYPING_RATE_LIMIT_WINDOW_MS',
      {
        infer: true,
      },
    );
    this.presenceRateLimitMax = this.configService.getOrThrow(
      'WS_PRESENCE_RATE_LIMIT_MAX',
      {
        infer: true,
      },
    );
    this.presenceRateLimitWindowMs = this.configService.getOrThrow(
      'WS_PRESENCE_RATE_LIMIT_WINDOW_MS',
      {
        infer: true,
      },
    );
    this.messageRateLimitMax = this.configService.getOrThrow(
      'WS_MESSAGE_RATE_LIMIT_MAX',
      {
        infer: true,
      },
    );
    this.messageRateLimitWindowMs = this.configService.getOrThrow(
      'WS_MESSAGE_RATE_LIMIT_WINDOW_MS',
      {
        infer: true,
      },
    );
  }

  afterInit(server: Server): void {
    this.server = server;
    this.realtimeEmitter.setServer(server);
    this.startStaleSweep();
  }

  onModuleDestroy(): void {
    if (this.staleSweepTimer) {
      clearInterval(this.staleSweepTimer);
      this.staleSweepTimer = undefined;
    }

    for (const timeout of this.typingTimeouts.values()) {
      clearTimeout(timeout);
    }
    this.typingTimeouts.clear();
  }

  async handleConnection(client: SocketWithUser): Promise<void> {
    try {
      const user = this.authenticateSocket(client);
      client.data.user = user;

      await client.join(userRoom(user.userId));
      const presenceResult =
        await this.presenceService.registerConnection(user);

      this.metrics.increment('ws.connected');

      if (presenceResult.becameOnline) {
        this.server.emit('presence:update', {
          userId: user.userId,
          status: 'online',
        });
        this.metrics.increment('ws.emits.total');
      }
    } catch (error) {
      this.logger.warn('ws_connect_rejected', {
        socketId: client.id,
        reason: error instanceof Error ? error.message : String(error),
      });
      client.disconnect(true);
    }
  }

  async handleDisconnect(client: SocketWithUser): Promise<void> {
    const user = this.getSocketUser(client);
    if (!user) {
      return;
    }

    this.clearTypingForUser(user.userId);
    this.clearSocketRateLimitBuckets(client.id);

    const result = await this.presenceService.unregisterConnection(
      user.userId,
      client.id,
    );
    this.metrics.increment('ws.disconnected');

    if (result.becameOffline) {
      this.server.emit('presence:update', {
        userId: user.userId,
        status: 'offline',
        lastSeenAt: result.lastSeenAt?.toISOString(),
      });
      this.metrics.increment('ws.emits.total');
    }
  }

  @SubscribeMessage('conversation:join')
  handleConversationJoin(
    @ConnectedSocket() client: SocketWithUser,
    @MessageBody() payload: ConversationJoinDto,
  ): Promise<AckResponse<{ conversationId: string; sync: unknown }>> {
    return this.toAck('conversation:join', async () => {
      const user = this.requireSocketUser(client);
      await this.conversationsService.assertMember(
        payload.conversationId,
        user.userId,
      );
      await client.join(conversationRoom(payload.conversationId));

      const sync = await this.syncService.getInitialSyncCursor(
        payload.conversationId,
        user.userId,
      );

      return {
        conversationId: payload.conversationId,
        sync,
      };
    });
  }

  @SubscribeMessage('conversation:leave')
  handleConversationLeave(
    @ConnectedSocket() client: SocketWithUser,
    @MessageBody() payload: ConversationLeaveDto,
  ): Promise<AckResponse<{ conversationId: string }>> {
    return this.toAck('conversation:leave', async () => {
      const user = this.requireSocketUser(client);
      await this.conversationsService.assertMember(
        payload.conversationId,
        user.userId,
      );

      this.clearTypingTimeout(payload.conversationId, user.userId);
      await client.leave(conversationRoom(payload.conversationId));
      return { conversationId: payload.conversationId };
    });
  }

  @SubscribeMessage('message:send')
  handleMessageSend(
    @ConnectedSocket() client: SocketWithUser,
    @MessageBody() payload: SendMessageDto,
  ): Promise<
    AckResponse<{ messageId: string; createdAt: Date; idempotent: boolean }>
  > {
    return this.toAck('message:send', async () => {
      const user = this.requireSocketUser(client);
      this.enforceRateLimit(
        client,
        'message:send',
        this.messageRateLimitMax,
        this.messageRateLimitWindowMs,
      );
      const sendResult = await this.messagesService.sendMessage(
        user.userId,
        payload,
      );

      const ackPayload = {
        clientMessageId: payload.clientMessageId,
        messageId: sendResult.message.id,
        createdAt: sendResult.message.createdAt,
      };
      this.server.to(userRoom(user.userId)).emit('message:ack', ackPayload);
      this.metrics.increment('ws.emits.total');

      if (!sendResult.idempotent) {
        this.server
          .to(conversationRoom(payload.conversationId))
          .emit('message:new', {
            message: sendResult.message,
          });
        this.metrics.increment('ws.emits.total');

        const recipientUserIds =
          await this.conversationsService.getMemberUserIds(
            payload.conversationId,
          );
        const notifications =
          await this.notificationsService.createMessageNotifications({
            senderId: user.userId,
            conversationId: payload.conversationId,
            messageId: sendResult.message.id,
            preview: sendResult.message.body.slice(0, 180),
            recipientUserIds,
            mentionUserIds: sendResult.message.mentions,
          });

        for (const notification of notifications) {
          this.server
            .to(userRoom(notification.userId))
            .emit('notification:new', {
              notification,
            });
          this.metrics.increment('ws.emits.total');
        }
      }

      return {
        messageId: sendResult.message.id,
        createdAt: sendResult.message.createdAt,
        idempotent: sendResult.idempotent,
      };
    });
  }

  @SubscribeMessage('typing:start')
  handleTypingStart(
    @ConnectedSocket() client: SocketWithUser,
    @MessageBody() payload: TypingDto,
  ): Promise<
    AckResponse<{
      conversationId: string;
      isTyping: boolean;
      expiresInMs: number;
    }>
  > {
    return this.toAck('typing:start', async () => {
      const user = this.requireSocketUser(client);
      this.enforceRateLimit(
        client,
        'typing:start',
        this.typingRateLimitMax,
        this.typingRateLimitWindowMs,
      );
      await this.conversationsService.assertMember(
        payload.conversationId,
        user.userId,
      );

      this.emitTyping(payload.conversationId, user.userId, true);
      this.scheduleTypingTimeout(payload.conversationId, user.userId);

      return {
        conversationId: payload.conversationId,
        isTyping: true,
        expiresInMs: this.typingTtlMs,
      };
    });
  }

  @SubscribeMessage('typing:stop')
  handleTypingStop(
    @ConnectedSocket() client: SocketWithUser,
    @MessageBody() payload: TypingDto,
  ): Promise<AckResponse<{ conversationId: string; isTyping: boolean }>> {
    return this.toAck('typing:stop', async () => {
      const user = this.requireSocketUser(client);
      this.enforceRateLimit(
        client,
        'typing:stop',
        this.typingRateLimitMax,
        this.typingRateLimitWindowMs,
      );
      await this.conversationsService.assertMember(
        payload.conversationId,
        user.userId,
      );

      this.clearTypingTimeout(payload.conversationId, user.userId);
      this.emitTyping(payload.conversationId, user.userId, false);

      return {
        conversationId: payload.conversationId,
        isTyping: false,
      };
    });
  }

  @SubscribeMessage('presence:ping')
  handlePresencePing(
    @ConnectedSocket() client: SocketWithUser,
    @MessageBody() payload: PresencePingDto,
  ): Promise<AckResponse<{ serverTime: string }>> {
    return this.toAck('presence:ping', async () => {
      void payload;
      this.requireSocketUser(client);
      this.enforceRateLimit(
        client,
        'presence:ping',
        this.presenceRateLimitMax,
        this.presenceRateLimitWindowMs,
      );
      await this.presenceService.recordPing(client.id);

      return {
        serverTime: new Date().toISOString(),
      };
    });
  }

  @SubscribeMessage('receipt:delivered')
  handleReceiptDelivered(
    @ConnectedSocket() client: SocketWithUser,
    @MessageBody() payload: ReceiptDeliveredDto,
  ): Promise<AckResponse<unknown>> {
    return this.toAck('receipt:delivered', async () => {
      const user = this.requireSocketUser(client);
      const result = await this.receiptsService.recordDelivered(
        user.userId,
        payload,
      );

      this.server
        .to(conversationRoom(payload.conversationId))
        .emit('receipt:update', {
          conversationId: payload.conversationId,
          userId: user.userId,
          deliveredAt: result.deliveredAt,
          messageIds: result.deliveredMessageIds,
          skipped: result.skipped,
        });
      this.metrics.increment('ws.emits.total');

      return result;
    });
  }

  @SubscribeMessage('receipt:read')
  handleReceiptRead(
    @ConnectedSocket() client: SocketWithUser,
    @MessageBody() payload: ReceiptReadDto,
  ): Promise<AckResponse<unknown>> {
    return this.toAck('receipt:read', async () => {
      const user = this.requireSocketUser(client);
      const result = await this.receiptsService.recordRead(
        user.userId,
        payload,
      );

      this.server
        .to(conversationRoom(payload.conversationId))
        .emit('receipt:update', {
          conversationId: payload.conversationId,
          userId: user.userId,
          lastReadMessageId: result.lastReadMessageId,
          readAt: result.readAt,
          pointerAdvanced: result.pointerAdvanced,
        });
      this.metrics.increment('ws.emits.total');

      return result;
    });
  }

  private async toAck<T>(
    event: string,
    operation: () => Promise<T>,
  ): Promise<AckResponse<T>> {
    const requestId = randomUUID();
    try {
      const data = await operation();
      this.metrics.increment('ws.events.ok');
      this.logger.log('ws_event_completed', {
        event,
        requestId,
      });
      return ackOk(data);
    } catch (error) {
      const normalized = this.toErrorCodeAndMessage(error);
      this.metrics.increment('ws.events.error');

      this.logger.warn('ws_event_failed', {
        event,
        requestId,
        code: normalized.code,
        message: normalized.message,
      });

      return ackError(normalized.code, normalized.message);
    }
  }

  private toErrorCodeAndMessage(error: unknown): {
    code: ErrorCode | string;
    message: string;
  } {
    if (error instanceof ChatError) {
      return {
        code: error.code,
        message: error.message,
      };
    }

    if (error instanceof Error) {
      return {
        code: ErrorCode.INTERNAL_ERROR,
        message: error.message,
      };
    }

    return {
      code: ErrorCode.INTERNAL_ERROR,
      message: 'Unexpected error',
    };
  }

  private authenticateSocket(client: SocketWithUser): SocketAuthenticatedUser {
    const token = this.authTokenService.extractFromSocketHandshake(client);
    if (!token) {
      throw new ChatError(ErrorCode.UNAUTHORIZED, 'Missing auth token');
    }

    const payload = this.authTokenService.verify(token);
    const authData = client.handshake.auth as
      | Record<string, unknown>
      | undefined;
    const handshakeDeviceId = authData?.deviceId;
    const deviceId =
      typeof handshakeDeviceId === 'string' && handshakeDeviceId.length > 0
        ? handshakeDeviceId
        : client.id;

    return {
      userId: payload.sub,
      email: payload.email,
      socketId: client.id,
      deviceId,
    };
  }

  private getSocketUser(
    client: SocketWithUser,
  ): SocketAuthenticatedUser | undefined {
    return client.data.user;
  }

  private requireSocketUser(client: SocketWithUser): SocketAuthenticatedUser {
    const user = this.getSocketUser(client);
    if (!user) {
      throw new ChatError(
        ErrorCode.UNAUTHORIZED,
        'Socket user context missing',
      );
    }
    return user;
  }

  private typingKey(conversationId: string, userId: string): string {
    return `${conversationId}:${userId}`;
  }

  private scheduleTypingTimeout(conversationId: string, userId: string): void {
    this.clearTypingTimeout(conversationId, userId);

    const key = this.typingKey(conversationId, userId);
    const timeout = setTimeout(() => {
      this.emitTyping(conversationId, userId, false);
      this.typingTimeouts.delete(key);
    }, this.typingTtlMs);

    this.typingTimeouts.set(key, timeout);
  }

  private clearTypingTimeout(conversationId: string, userId: string): void {
    const key = this.typingKey(conversationId, userId);
    const timeout = this.typingTimeouts.get(key);
    if (timeout) {
      clearTimeout(timeout);
      this.typingTimeouts.delete(key);
    }
  }

  private clearTypingForUser(userId: string): void {
    for (const [key, timeout] of this.typingTimeouts.entries()) {
      if (key.endsWith(`:${userId}`)) {
        clearTimeout(timeout);
        this.typingTimeouts.delete(key);
      }
    }
  }

  private emitTyping(
    conversationId: string,
    userId: string,
    isTyping: boolean,
  ): void {
    this.server.to(conversationRoom(conversationId)).emit('typing:update', {
      conversationId,
      userId,
      isTyping,
    });
    this.metrics.increment('ws.emits.total');
  }

  private startStaleSweep(): void {
    if (this.staleSweepTimer) {
      clearInterval(this.staleSweepTimer);
    }

    this.staleSweepTimer = setInterval(() => {
      const staleSocketIds = this.connectionRegistry.getStaleSocketIds(
        this.presenceStaleAfterMs,
      );
      for (const socketId of staleSocketIds) {
        this.server.sockets.sockets.get(socketId)?.disconnect(true);
      }
    }, this.presencePingIntervalMs);
  }

  private enforceRateLimit(
    client: SocketWithUser,
    event: string,
    limit: number,
    windowMs: number,
  ): void {
    const allowed = this.rateLimitService.allow(
      `${client.id}:${event}`,
      limit,
      windowMs,
    );
    if (!allowed) {
      throw new ChatError(
        ErrorCode.TOO_MANY_REQUESTS,
        `Rate limit exceeded for ${event}`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private clearSocketRateLimitBuckets(socketId: string): void {
    this.rateLimitService.clear(`${socketId}:message:send`);
    this.rateLimitService.clear(`${socketId}:typing:start`);
    this.rateLimitService.clear(`${socketId}:typing:stop`);
    this.rateLimitService.clear(`${socketId}:presence:ping`);
  }
}
