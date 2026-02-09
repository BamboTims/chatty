/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/require-await */

import {
  CanActivate,
  ExecutionContext,
  Injectable,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';
import { io, Socket } from 'socket.io-client';
import { AuthController } from '../src/auth/auth.controller';
import { AuthService } from '../src/auth/auth.service';
import { AuthTokenService } from '../src/auth/auth-token.service';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { WsJwtGuard } from '../src/auth/guards/ws-jwt.guard';
import { ConversationsController } from '../src/conversations/conversations.controller';
import { ConversationType } from '../src/conversations/schemas/conversation.schema';
import { ConversationsService } from '../src/conversations/conversations.service';
import { ConversationMessagesController } from '../src/messages/conversation-messages.controller';
import { MessagesController } from '../src/messages/messages.controller';
import { SendMessageDto } from '../src/messages/dto/send-message.dto';
import { MessagesService } from '../src/messages/messages.service';
import { NotificationsService } from '../src/notifications/notifications.service';
import { PresenceService } from '../src/presence/presence.service';
import { RateLimitService } from '../src/common/rate-limit/rate-limit.service';
import { RealtimeEmitterService } from '../src/common/realtime/realtime-emitter.service';
import { ChatGateway } from '../src/realtime/chat.gateway';
import { ConnectionRegistryService } from '../src/realtime/connection-registry.service';
import { ReceiptsService } from '../src/receipts/receipts.service';
import { SyncService } from '../src/sync/sync.service';
import { StructuredLoggerService } from '../src/common/logging/structured-logger.service';
import { MetricsService } from '../src/common/metrics/metrics.service';

interface StoredUser {
  id: string;
  email: string;
  password: string;
  name?: string;
  lastSeenAt?: Date;
}

interface StoredConversation {
  id: string;
  type: ConversationType;
  name?: string;
  memberIds: Set<string>;
  memberCount: number;
  lastMessageId?: string;
  lastMessageAt?: Date;
  lastReadByUserId: Map<string, string>;
}

interface StoredMessage {
  id: string;
  conversationId: string;
  senderId: string;
  clientMessageId: string;
  body: string;
  attachments: Record<string, unknown>[];
  mentions: string[];
  createdAt: Date;
  editedAt?: Date;
  deletedAt?: Date;
}

interface AckResponse<T> {
  ok: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
  };
}

@Injectable()
class TestJwtAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string>; user?: unknown }>();
    const authorization = request.headers?.authorization;
    if (!authorization?.toLowerCase().startsWith('bearer token-')) {
      return false;
    }

    const userId = authorization.replace(/bearer token-/i, '');
    request.user = {
      userId,
      email: `${userId}@example.com`,
    };

    return true;
  }
}

@Injectable()
class TestWsJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const socket = context.switchToWs().getClient<Socket>();
    if (socket.data.user) {
      return true;
    }

    const token = socket.handshake.auth?.token;
    if (typeof token !== 'string' || !token.startsWith('token-')) {
      return false;
    }

    const userId = token.replace('token-', '');
    socket.data.user = {
      userId,
      email: `${userId}@example.com`,
      socketId: socket.id,
      deviceId:
        typeof socket.handshake.auth?.deviceId === 'string'
          ? socket.handshake.auth.deviceId
          : socket.id,
    };

    return true;
  }
}

describe('Chatty transport contracts (e2e)', () => {
  let app: INestApplication;
  let socketA: Socket;
  let socketB: Socket;
  let baseUrl: string;

  const usersByEmail = new Map<string, StoredUser>();
  const usersById = new Map<string, StoredUser>();
  const conversationsById = new Map<string, StoredConversation>();
  const messagesByConversationId = new Map<string, StoredMessage[]>();
  const messagesById = new Map<string, StoredMessage>();
  const idempotency = new Map<string, string>();
  const activeConnectionsByUserId = new Map<string, number>();

  const authServiceMock = {
    register: jest.fn(
      async (payload: { email: string; password: string; name?: string }) => {
        const normalizedEmail = payload.email.toLowerCase();
        const existing = usersByEmail.get(normalizedEmail);
        if (existing) {
          throw new Error('email already exists');
        }

        const user: StoredUser = {
          id: new Types.ObjectId().toString(),
          email: normalizedEmail,
          password: payload.password,
          name: payload.name,
        };
        usersByEmail.set(normalizedEmail, user);
        usersById.set(user.id, user);

        return {
          accessToken: `token-${user.id}`,
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            lastSeenAt: user.lastSeenAt,
          },
        };
      },
    ),
    login: jest.fn(async (payload: { email: string; password: string }) => {
      const user = usersByEmail.get(payload.email.toLowerCase());
      if (!user || user.password !== payload.password) {
        throw new Error('invalid credentials');
      }

      return {
        accessToken: `token-${user.id}`,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          lastSeenAt: user.lastSeenAt,
        },
      };
    }),
    getMe: jest.fn(async (requestUser: { userId: string }) => {
      const user = usersById.get(requestUser.userId);
      if (!user) {
        throw new Error('not found');
      }

      return {
        id: user.id,
        email: user.email,
        name: user.name,
        lastSeenAt: user.lastSeenAt,
      };
    }),
  };

  const conversationsServiceMock = {
    createDmConversation: jest.fn(
      async (requesterUserId: string, payload: { memberUserId: string }) => {
        const conversationId = new Types.ObjectId().toString();
        const memberIds = new Set([requesterUserId, payload.memberUserId]);
        const conversation: StoredConversation = {
          id: conversationId,
          type: ConversationType.DM,
          memberIds,
          memberCount: memberIds.size,
          lastReadByUserId: new Map(),
        };
        conversationsById.set(conversationId, conversation);
        messagesByConversationId.set(conversationId, []);

        return {
          id: conversation.id,
          type: conversation.type,
          memberCount: conversation.memberCount,
          lastMessageId: conversation.lastMessageId,
          lastMessageAt: conversation.lastMessageAt,
        };
      },
    ),
    createGroupConversation: jest.fn(
      async (
        requesterUserId: string,
        payload: { name?: string; memberUserIds: string[] },
      ) => {
        const conversationId = new Types.ObjectId().toString();
        const memberIds = new Set([requesterUserId, ...payload.memberUserIds]);
        const conversation: StoredConversation = {
          id: conversationId,
          type: ConversationType.GROUP,
          name: payload.name,
          memberIds,
          memberCount: memberIds.size,
          lastReadByUserId: new Map(),
        };
        conversationsById.set(conversationId, conversation);
        messagesByConversationId.set(conversationId, []);

        return {
          id: conversation.id,
          type: conversation.type,
          memberCount: conversation.memberCount,
          name: conversation.name,
        };
      },
    ),
    listConversationsForUser: jest.fn(async (userId: string) => {
      return [...conversationsById.values()]
        .filter((conversation) => conversation.memberIds.has(userId))
        .map((conversation) => ({
          id: conversation.id,
          type: conversation.type,
          name: conversation.name,
          memberCount: conversation.memberCount,
          lastMessageId: conversation.lastMessageId,
          lastMessageAt: conversation.lastMessageAt,
          lastReadMessageId: conversation.lastReadByUserId.get(userId),
        }));
    }),
    assertMember: jest.fn(async (conversationId: string, userId: string) => {
      const conversation = conversationsById.get(conversationId);
      if (!conversation || !conversation.memberIds.has(userId)) {
        throw new Error('forbidden');
      }
      return {
        conversationId,
        userId,
        lastReadMessageId: conversation.lastReadByUserId.get(userId),
      };
    }),
    getConversationById: jest.fn(async (conversationId: string) => {
      const conversation = conversationsById.get(conversationId);
      if (!conversation) {
        throw new Error('not found');
      }
      return {
        id: conversation.id,
        type: conversation.type,
        memberCount: conversation.memberCount,
        lastMessageId: conversation.lastMessageId,
        lastMessageAt: conversation.lastMessageAt,
      };
    }),
    getJoinCursor: jest.fn(async (conversationId: string, userId: string) => {
      const conversation = conversationsById.get(conversationId);
      if (!conversation || !conversation.memberIds.has(userId)) {
        throw new Error('forbidden');
      }
      return {
        conversationId,
        lastMessageId: conversation.lastMessageId,
        lastMessageAt: conversation.lastMessageAt,
        lastReadMessageId: conversation.lastReadByUserId.get(userId),
        serverTime: new Date().toISOString(),
      };
    }),
    getMemberUserIds: jest.fn(async (conversationId: string) => {
      const conversation = conversationsById.get(conversationId);
      if (!conversation) {
        throw new Error('not found');
      }
      return [...conversation.memberIds];
    }),
  };

  const messagesServiceMock = {
    sendMessage: jest.fn(async (userId: string, payload: SendMessageDto) => {
      const conversation = conversationsById.get(payload.conversationId);
      if (!conversation || !conversation.memberIds.has(userId)) {
        throw new Error('forbidden');
      }

      const key = `${payload.conversationId}:${userId}:${payload.clientMessageId}`;
      const existingMessageId = idempotency.get(key);
      if (existingMessageId) {
        const existingMessage = messagesById.get(existingMessageId);
        if (!existingMessage) {
          throw new Error('missing idempotent message');
        }

        return {
          message: {
            ...existingMessage,
          },
          idempotent: true,
        };
      }

      const message: StoredMessage = {
        id: new Types.ObjectId().toString(),
        conversationId: payload.conversationId,
        senderId: userId,
        clientMessageId: payload.clientMessageId,
        body: payload.body,
        attachments: payload.attachments ?? [],
        mentions: payload.mentions ?? [],
        createdAt: new Date(),
      };

      const existingMessages =
        messagesByConversationId.get(payload.conversationId) ?? [];
      existingMessages.push(message);
      messagesByConversationId.set(payload.conversationId, existingMessages);
      messagesById.set(message.id, message);
      idempotency.set(key, message.id);

      conversation.lastMessageId = message.id;
      conversation.lastMessageAt = message.createdAt;

      return {
        message: {
          ...message,
        },
        idempotent: false,
      };
    }),
    getHistory: jest.fn(
      async (
        userId: string,
        conversationId: string,
        query: { limit?: number },
      ) => {
        const conversation = conversationsById.get(conversationId);
        if (!conversation || !conversation.memberIds.has(userId)) {
          throw new Error('forbidden');
        }

        const limit = query.limit ?? 20;
        const allMessages = [
          ...(messagesByConversationId.get(conversationId) ?? []),
        ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return {
          items: allMessages.slice(0, limit),
          nextCursor: undefined,
        };
      },
    ),
    editMessage: jest.fn(
      async (userId: string, messageId: string, payload: { body: string }) => {
        const message = messagesById.get(messageId);
        if (!message) {
          throw new Error('not found');
        }
        if (message.senderId !== userId) {
          throw new Error('forbidden');
        }
        message.body = payload.body;
        message.editedAt = new Date();
        return { ...message };
      },
    ),
    deleteMessage: jest.fn(async (userId: string, messageId: string) => {
      const message = messagesById.get(messageId);
      if (!message) {
        throw new Error('not found');
      }
      if (message.senderId !== userId) {
        throw new Error('forbidden');
      }
      message.deletedAt = new Date();
      return { ...message };
    }),
  };

  const presenceServiceMock = {
    registerConnection: jest.fn(async (user: { userId: string }) => {
      const current = activeConnectionsByUserId.get(user.userId) ?? 0;
      activeConnectionsByUserId.set(user.userId, current + 1);
      return { becameOnline: current === 0 };
    }),
    unregisterConnection: jest.fn(async (userId: string) => {
      const current = activeConnectionsByUserId.get(userId) ?? 0;
      const next = Math.max(0, current - 1);
      activeConnectionsByUserId.set(userId, next);

      if (next === 0) {
        const user = usersById.get(userId);
        if (user) {
          user.lastSeenAt = new Date();
        }
        return {
          becameOffline: true,
          lastSeenAt: user?.lastSeenAt,
        };
      }

      return { becameOffline: false };
    }),
    recordPing: jest.fn(async () => {}),
    isOnline: jest.fn(
      (userId: string) => (activeConnectionsByUserId.get(userId) ?? 0) > 0,
    ),
  };

  const receiptsServiceMock = {
    recordDelivered: jest.fn(
      async (
        _userId: string,
        payload: { conversationId: string; messageIds: string[] },
      ) => ({
        conversationId: payload.conversationId,
        deliveredMessageIds: payload.messageIds,
        deliveredAt: new Date().toISOString(),
        skipped: false,
      }),
    ),
    recordRead: jest.fn(
      async (
        _userId: string,
        payload: { conversationId: string; lastReadMessageId: string },
      ) => ({
        conversationId: payload.conversationId,
        lastReadMessageId: payload.lastReadMessageId,
        readAt: new Date().toISOString(),
        pointerAdvanced: true,
      }),
    ),
  };

  const notificationsServiceMock = {
    createMessageNotifications: jest.fn(async () => []),
    listUserNotifications: jest.fn(async () => ({
      items: [],
      nextCursor: undefined,
    })),
    markAsRead: jest.fn(async () => {
      throw new Error('not implemented in this test');
    }),
  };

  const rateLimitServiceMock = {
    allow: jest.fn(() => true),
    clear: jest.fn(() => {}),
  };

  const syncServiceMock = {
    getInitialSyncCursor: jest.fn(
      async (conversationId: string, userId: string) => {
        const conversation = conversationsById.get(conversationId);
        return {
          conversationId,
          lastMessageId: conversation?.lastMessageId,
          lastMessageAt: conversation?.lastMessageAt,
          lastReadMessageId: conversation?.lastReadByUserId.get(userId),
          serverTime: new Date().toISOString(),
        };
      },
    ),
  };

  const authTokenServiceMock = {
    sign: jest.fn((payload: { sub: string }) => `token-${payload.sub}`),
    verify: jest.fn((token: string) => {
      const userId = token.replace('token-', '');
      return {
        sub: userId,
        email: `${userId}@example.com`,
      };
    }),
    extractFromAuthorizationHeader: jest.fn((header?: string) => {
      if (!header?.toLowerCase().startsWith('bearer ')) {
        return undefined;
      }
      return header.split(' ')[1];
    }),
    extractFromSocketHandshake: jest.fn((client: Socket) => {
      const token = client.handshake.auth?.token;
      return typeof token === 'string' ? token : undefined;
    }),
  };

  const configServiceMock = {
    getOrThrow: jest.fn((key: string) => {
      const defaults: Record<string, unknown> = {
        TYPING_TTL_MS: 5_000,
        PRESENCE_PING_INTERVAL_MS: 30_000,
        PRESENCE_STALE_AFTER_MS: 90_000,
        WS_TYPING_RATE_LIMIT_MAX: 20,
        WS_TYPING_RATE_LIMIT_WINDOW_MS: 10_000,
        WS_PRESENCE_RATE_LIMIT_MAX: 60,
        WS_PRESENCE_RATE_LIMIT_WINDOW_MS: 60_000,
        WS_MESSAGE_RATE_LIMIT_MAX: 30,
        WS_MESSAGE_RATE_LIMIT_WINDOW_MS: 10_000,
      };
      return defaults[key];
    }),
  };

  beforeAll(async () => {
    const moduleBuilder = Test.createTestingModule({
      controllers: [
        AuthController,
        ConversationsController,
        ConversationMessagesController,
        MessagesController,
      ],
      providers: [
        ChatGateway,
        StructuredLoggerService,
        MetricsService,
        { provide: AuthService, useValue: authServiceMock },
        { provide: ConversationsService, useValue: conversationsServiceMock },
        { provide: MessagesService, useValue: messagesServiceMock },
        { provide: NotificationsService, useValue: notificationsServiceMock },
        { provide: PresenceService, useValue: presenceServiceMock },
        { provide: ReceiptsService, useValue: receiptsServiceMock },
        { provide: SyncService, useValue: syncServiceMock },
        { provide: RateLimitService, useValue: rateLimitServiceMock },
        { provide: AuthTokenService, useValue: authTokenServiceMock },
        {
          provide: RealtimeEmitterService,
          useValue: {
            emitToRoom: jest.fn(),
            emitToAll: jest.fn(),
            setServer: jest.fn(),
          },
        },
        { provide: ConfigService, useValue: configServiceMock },
        {
          provide: ConnectionRegistryService,
          useValue: { getStaleSocketIds: () => [] },
        },
      ],
    });

    moduleBuilder.overrideGuard(JwtAuthGuard).useValue(new TestJwtAuthGuard());
    moduleBuilder.overrideGuard(WsJwtGuard).useValue(new TestWsJwtGuard());

    const moduleFixture: TestingModule = await moduleBuilder.compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
        transformOptions: {
          enableImplicitConversion: true,
        },
      }),
    );

    await app.init();
    await app.listen(0);

    const server = app.getHttpServer();
    const address = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    socketA?.disconnect();
    socketB?.disconnect();
    await app.close();
  });

  it('covers REST auth and realtime message flow contracts', async () => {
    const registerA = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email: 'a@example.com', password: 'password123', name: 'A' })
      .expect(201);
    const registerB = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email: 'b@example.com', password: 'password123', name: 'B' })
      .expect(201);

    const tokenA = registerA.body.accessToken as string;
    const tokenB = registerB.body.accessToken as string;
    const userAId = registerA.body.user.id as string;
    const userBId = registerB.body.user.id as string;

    const meA = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    expect(meA.body.id).toBe(userAId);

    const dmConversation = await request(app.getHttpServer())
      .post('/conversations/dm')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ memberUserId: userBId })
      .expect(201);
    const conversationId = dmConversation.body.id as string;

    socketA = io(baseUrl, {
      transports: ['websocket'],
      auth: { token: tokenA, deviceId: 'device-a' },
      reconnection: false,
    });
    socketB = io(baseUrl, {
      transports: ['websocket'],
      auth: { token: tokenB, deviceId: 'device-b' },
      reconnection: false,
    });

    await Promise.all([waitForConnection(socketA), waitForConnection(socketB)]);

    const joinA = await emitWithAck<{ conversationId: string }>(
      socketA,
      'conversation:join',
      {
        conversationId,
      },
    );
    const joinB = await emitWithAck<{ conversationId: string }>(
      socketB,
      'conversation:join',
      {
        conversationId,
      },
    );
    expect(joinA.ok).toBe(true);
    expect(joinB.ok).toBe(true);

    const messageNewPromise = waitForEvent<{ message: { id: string } }>(
      socketB,
      'message:new',
    );
    const sendAck = await emitWithAck<{
      messageId: string;
      idempotent: boolean;
    }>(socketA, 'message:send', {
      conversationId,
      clientMessageId: 'client-1',
      body: 'hello',
    });

    expect(sendAck.ok).toBe(true);
    expect(sendAck.data?.idempotent).toBe(false);
    const messageNew = await messageNewPromise;
    const messageId = messageNew.message.id;

    const duplicateAck = await emitWithAck<{
      messageId: string;
      idempotent: boolean;
    }>(socketA, 'message:send', {
      conversationId,
      clientMessageId: 'client-1',
      body: 'hello',
    });
    expect(duplicateAck.ok).toBe(true);
    expect(duplicateAck.data?.idempotent).toBe(true);
    expect(duplicateAck.data?.messageId).toBe(messageId);

    const typingStartUpdate = waitForEvent<{ isTyping: boolean }>(
      socketB,
      'typing:update',
      (payload) => payload.isTyping,
    );
    const typingStartAck = await emitWithAck(socketA, 'typing:start', {
      conversationId,
    });
    expect(typingStartAck.ok).toBe(true);
    expect((await typingStartUpdate).isTyping).toBe(true);

    const typingStopUpdate = waitForEvent<{ isTyping: boolean }>(
      socketB,
      'typing:update',
      (payload) => !payload.isTyping,
    );
    const typingStopAck = await emitWithAck(socketA, 'typing:stop', {
      conversationId,
    });
    expect(typingStopAck.ok).toBe(true);
    expect((await typingStopUpdate).isTyping).toBe(false);

    const deliveredAck = await emitWithAck<{ deliveredMessageIds: string[] }>(
      socketB,
      'receipt:delivered',
      {
        conversationId,
        messageIds: [messageId],
      },
    );
    expect(deliveredAck.ok).toBe(true);
    expect(deliveredAck.data?.deliveredMessageIds).toContain(messageId);

    const readAck = await emitWithAck<{ lastReadMessageId: string }>(
      socketB,
      'receipt:read',
      {
        conversationId,
        lastReadMessageId: messageId,
      },
    );
    expect(readAck.ok).toBe(true);
    expect(readAck.data?.lastReadMessageId).toBe(messageId);

    const historyResponse = await request(app.getHttpServer())
      .get(`/conversations/${conversationId}/messages`)
      .set('Authorization', `Bearer ${tokenA}`)
      .query({ limit: 10 })
      .expect(200);
    expect(historyResponse.body.items[0].id).toBe(messageId);

    await request(app.getHttpServer())
      .patch(`/messages/${messageId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ body: 'updated' })
      .expect(200);
    await request(app.getHttpServer())
      .delete(`/messages/${messageId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);

    const offlinePresence = waitForEvent<{
      userId: string;
      status: string;
      lastSeenAt?: string;
    }>(
      socketA,
      'presence:update',
      (payload) => payload.userId === userBId && payload.status === 'offline',
    );
    socketB.disconnect();
    expect((await offlinePresence).lastSeenAt).toBeDefined();

    const loginB = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: 'b@example.com', password: 'password123' })
      .expect(201);
    const meB = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${loginB.body.accessToken as string}`)
      .expect(200);
    expect(meB.body.lastSeenAt).toBeDefined();
  });

  async function waitForConnection(socket: Socket): Promise<void> {
    if (socket.connected) {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('socket connect timeout'));
      }, 5_000);

      socket.once('connect', () => {
        clearTimeout(timeout);
        resolve();
      });

      socket.once('connect_error', (error: Error) => {
        clearTimeout(timeout);
        reject(error);
      });
    });
  }

  async function emitWithAck<T>(
    socket: Socket,
    event: string,
    payload: unknown,
  ): Promise<AckResponse<T>> {
    return new Promise<AckResponse<T>>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error(`ack timeout for ${event}`));
      }, 5_000);

      socket.emit(event, payload, (response: AckResponse<T>) => {
        clearTimeout(timeout);
        resolve(response);
      });
    });
  }

  async function waitForEvent<T>(
    socket: Socket,
    event: string,
    predicate: (payload: T) => boolean = () => true,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        socket.off(event, handler);
        reject(new Error(`timeout waiting for ${event}`));
      }, 5_000);

      const handler = (payload: T) => {
        if (!predicate(payload)) {
          return;
        }

        clearTimeout(timeout);
        socket.off(event, handler);
        resolve(payload);
      };

      socket.on(event, handler);
    });
  }
});
