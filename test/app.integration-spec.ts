/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-argument */

import { INestApplication } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import type { Connection } from 'mongoose';
import { AddressInfo } from 'net';
import request from 'supertest';
import { io, Socket } from 'socket.io-client';

interface AckResponse<T> {
  ok: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
  };
}

interface AuthBody {
  accessToken: string;
  user: {
    id: string;
    email: string;
  };
}

const hasIntegrationEnv = Boolean(
  process.env.MONGO_URI && process.env.JWT_SECRET,
);
const describeIntegration = hasIntegrationEnv ? describe : describe.skip;

describeIntegration('Chatty Integration (Mongo + optional Redis)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let connection: Connection;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    process.env.REDIS_ADAPTER_ENABLED = process.env.REDIS_URL
      ? 'true'
      : 'false';
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const appModuleImport = require('../src/app.module') as {
      AppModule: unknown;
    };
    const { AppModule } = appModuleImport;

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    await app.listen(0);

    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
    connection = app.get<Connection>(getConnectionToken());
  });

  beforeEach(async () => {
    const collections = await connection.db.collections();
    await Promise.all(
      collections.map(async (collection) => collection.deleteMany({})),
    );
  });

  afterAll(async () => {
    for (const socket of sockets) {
      socket.disconnect();
    }
    if (app) {
      await app.close();
    }
  });

  it('persists idempotent messages, receipts, and notifications over real infrastructure', async () => {
    const userA = await register(
      'infra-a@example.com',
      'password123',
      'Infra A',
    );
    const userB = await register(
      'infra-b@example.com',
      'password123',
      'Infra B',
    );

    const conversation = await request(app.getHttpServer())
      .post('/conversations/dm')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .send({ memberUserId: userB.user.id })
      .expect(201);
    const conversationId = conversation.body.id as string;

    const socketA = connectSocket(userA.accessToken, 'integration-device-a');
    const socketB = connectSocket(userB.accessToken, 'integration-device-b');
    sockets.push(socketA, socketB);
    await Promise.all([waitForConnection(socketA), waitForConnection(socketB)]);

    await Promise.all([
      emitWithAck(socketA, 'conversation:join', { conversationId }),
      emitWithAck(socketB, 'conversation:join', { conversationId }),
    ]);

    const messageEvent = waitForEvent<{
      message: { id: string; body: string };
    }>(socketB, 'message:new');
    const notificationEvent = waitForEvent<{
      notification: { payload: { messageId: string } };
    }>(socketB, 'notification:new');
    const sendOne = await emitWithAck<{
      messageId: string;
      idempotent: boolean;
    }>(socketA, 'message:send', {
      conversationId,
      clientMessageId: 'infra-client-1',
      body: `Hello @${userB.user.id}`,
      mentions: [userB.user.id],
    });
    expect(sendOne.ok).toBe(true);
    expect(sendOne.data?.idempotent).toBe(false);

    const deliveredMessage = await messageEvent;
    const notification = await notificationEvent;
    expect(notification.notification.payload.messageId).toBe(
      deliveredMessage.message.id,
    );

    const sendDuplicate = await emitWithAck<{
      messageId: string;
      idempotent: boolean;
    }>(socketA, 'message:send', {
      conversationId,
      clientMessageId: 'infra-client-1',
      body: `Hello @${userB.user.id}`,
      mentions: [userB.user.id],
    });
    expect(sendDuplicate.ok).toBe(true);
    expect(sendDuplicate.data?.idempotent).toBe(true);
    expect(sendDuplicate.data?.messageId).toBe(sendOne.data?.messageId);

    const readAck = await emitWithAck<{ lastReadMessageId: string }>(
      socketB,
      'receipt:read',
      {
        conversationId,
        lastReadMessageId: sendOne.data?.messageId,
      },
    );
    expect(readAck.ok).toBe(true);

    const history = await request(app.getHttpServer())
      .get(`/conversations/${conversationId}/messages`)
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .query({ limit: 25 })
      .expect(200);
    expect(history.body.items).toHaveLength(1);

    const notifications = await request(app.getHttpServer())
      .get('/notifications?limit=10')
      .set('Authorization', `Bearer ${userB.accessToken}`)
      .expect(200);
    expect(notifications.body.items.length).toBeGreaterThan(0);

    const firstNotificationId = notifications.body.items[0].id as string;
    await request(app.getHttpServer())
      .patch(`/notifications/${firstNotificationId}/read`)
      .set('Authorization', `Bearer ${userB.accessToken}`)
      .expect(200);
  });

  async function register(
    email: string,
    password: string,
    name: string,
  ): Promise<AuthBody> {
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password, name })
      .expect(201);
    return response.body as AuthBody;
  }

  function connectSocket(token: string, deviceId: string): Socket {
    return io(baseUrl, {
      transports: ['websocket'],
      auth: { token, deviceId },
      timeout: 7000,
      reconnection: false,
    });
  }

  async function waitForConnection(socket: Socket): Promise<void> {
    if (socket.connected) {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('Socket connection timeout'));
      }, 7000);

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
      const timeout = setTimeout(
        () => reject(new Error(`Ack timeout for ${event}`)),
        7000,
      );

      socket.emit(event, payload, (response: AckResponse<T>) => {
        clearTimeout(timeout);
        resolve(response);
      });
    });
  }

  async function waitForEvent<T>(socket: Socket, event: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`Event timeout for ${event}`)),
        7000,
      );

      socket.once(event, (payload: T) => {
        clearTimeout(timeout);
        resolve(payload);
      });
    });
  }
});

if (!hasIntegrationEnv) {
  console.warn(
    '[integration] Skipping app.integration-spec.ts. Set MONGO_URI and JWT_SECRET to run real infra tests.',
  );
}
