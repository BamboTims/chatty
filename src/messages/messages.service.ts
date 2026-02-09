import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { ChatError } from '../common/errors/chat-error';
import { ErrorCode } from '../common/errors/error-code.enum';
import { toObjectId } from '../common/ids/object-id.util';
import { StructuredLoggerService } from '../common/logging/structured-logger.service';
import { MetricsService } from '../common/metrics/metrics.service';
import {
  Conversation,
  ConversationDocument,
} from '../conversations/schemas/conversation.schema';
import { ConversationsService } from '../conversations/conversations.service';
import { MessageHistoryQueryDto } from './dto/message-history-query.dto';
import { SendMessageDto } from './dto/send-message.dto';
import { UpdateMessageDto } from './dto/update-message.dto';
import { Message, MessageDocument } from './schemas/message.schema';

export interface MessagePayload {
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

export interface SendMessageResult {
  message: MessagePayload;
  idempotent: boolean;
}

export interface MessageHistoryResult {
  items: MessagePayload[];
  nextCursor?: string;
}

const DEFAULT_HISTORY_LIMIT = 20;

@Injectable()
export class MessagesService {
  constructor(
    @InjectModel(Message.name)
    private readonly messageModel: Model<MessageDocument>,
    @InjectModel(Conversation.name)
    private readonly conversationModel: Model<ConversationDocument>,
    @InjectConnection()
    private readonly connection: Connection,
    private readonly conversationsService: ConversationsService,
    private readonly logger: StructuredLoggerService,
    private readonly metrics: MetricsService,
  ) {}

  async sendMessage(
    userId: string,
    payload: SendMessageDto,
  ): Promise<SendMessageResult> {
    await this.conversationsService.assertMember(
      payload.conversationId,
      userId,
    );

    const conversationId = toObjectId(payload.conversationId, 'conversationId');
    const senderId = toObjectId(userId, 'userId');

    const existingMessage = await this.messageModel.findOne({
      conversationId,
      senderId,
      clientMessageId: payload.clientMessageId,
    });
    if (existingMessage) {
      return {
        message: this.toMessagePayload(existingMessage),
        idempotent: true,
      };
    }

    const stopTimer = this.metrics.measure('messages.send.latency_ms');

    try {
      const message = await this.withOptionalTransaction(async (session) =>
        this.persistMessage(conversationId, senderId, payload, session),
      );

      this.logger.log('message_send', {
        userId,
        conversationId: payload.conversationId,
        messageId: message.id,
        idempotent: false,
      });

      return {
        message,
        idempotent: false,
      };
    } catch (error) {
      if (this.isDuplicateKeyError(error)) {
        const duplicate = await this.messageModel.findOne({
          conversationId,
          senderId,
          clientMessageId: payload.clientMessageId,
        });
        if (duplicate) {
          return {
            message: this.toMessagePayload(duplicate),
            idempotent: true,
          };
        }
      }

      throw error;
    } finally {
      stopTimer();
    }
  }

  async getHistory(
    userId: string,
    conversationId: string,
    query: MessageHistoryQueryDto,
  ): Promise<MessageHistoryResult> {
    await this.conversationsService.assertMember(conversationId, userId);

    const limit = query.limit ?? DEFAULT_HISTORY_LIMIT;
    const conversationObjectId = toObjectId(conversationId, 'conversationId');

    const findQuery: Record<string, unknown> = {
      conversationId: conversationObjectId,
    };

    if (query.cursor) {
      const cursor = this.decodeCursor(query.cursor);
      findQuery.$or = [
        { createdAt: { $lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, _id: { $lt: cursor.id } },
      ];
    }

    const docs = await this.messageModel
      .find(findQuery)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .lean();

    const hasMore = docs.length > limit;
    const items = hasMore ? docs.slice(0, limit) : docs;

    const historyItems = items.map((item) => this.toMessagePayloadLean(item));
    const nextCursor = hasMore
      ? this.encodeCursor(
          items[items.length - 1].createdAt,
          items[items.length - 1]._id,
        )
      : undefined;

    return {
      items: historyItems,
      nextCursor,
    };
  }

  async editMessage(
    userId: string,
    messageId: string,
    payload: UpdateMessageDto,
  ): Promise<MessagePayload> {
    const message = await this.messageModel.findById(
      toObjectId(messageId, 'messageId'),
    );
    if (!message) {
      throw new ChatError(ErrorCode.NOT_FOUND, 'Message not found');
    }

    if (message.senderId.toString() !== userId) {
      throw new ChatError(
        ErrorCode.FORBIDDEN,
        'Cannot edit another user message',
      );
    }

    if (message.deletedAt) {
      throw new ChatError(ErrorCode.CONFLICT, 'Cannot edit a deleted message');
    }

    message.body = payload.body;
    message.editedAt = new Date();
    await message.save();

    return this.toMessagePayload(message);
  }

  async deleteMessage(
    userId: string,
    messageId: string,
  ): Promise<MessagePayload> {
    const message = await this.messageModel.findById(
      toObjectId(messageId, 'messageId'),
    );
    if (!message) {
      throw new ChatError(ErrorCode.NOT_FOUND, 'Message not found');
    }

    if (message.senderId.toString() !== userId) {
      throw new ChatError(
        ErrorCode.FORBIDDEN,
        'Cannot delete another user message',
      );
    }

    if (!message.deletedAt) {
      message.deletedAt = new Date();
      await message.save();
    }

    return this.toMessagePayload(message);
  }

  async findMessageInConversation(
    conversationId: string,
    messageId: string,
  ): Promise<MessageDocument | null> {
    return this.messageModel.findOne({
      _id: toObjectId(messageId, 'messageId'),
      conversationId: toObjectId(conversationId, 'conversationId'),
    });
  }

  async getMessagesByIdsInConversation(
    conversationId: string,
    messageIds: string[],
  ): Promise<MessageDocument[]> {
    if (messageIds.length === 0) {
      return [];
    }

    const objectIds = messageIds.map((id) => toObjectId(id, 'messageIds'));
    return this.messageModel.find({
      _id: { $in: objectIds },
      conversationId: toObjectId(conversationId, 'conversationId'),
    });
  }

  private async persistMessage(
    conversationId: Types.ObjectId,
    senderId: Types.ObjectId,
    payload: SendMessageDto,
    session: ClientSession | null,
  ): Promise<MessagePayload> {
    const createOptions = session ? { session } : undefined;
    const [createdMessage] = await this.messageModel.create(
      [
        {
          conversationId,
          senderId,
          clientMessageId: payload.clientMessageId,
          body: payload.body,
          attachments: payload.attachments ?? [],
          mentions: (payload.mentions ?? []).map((mentionId) =>
            toObjectId(mentionId, 'mentions'),
          ),
        },
      ],
      createOptions,
    );

    await this.conversationModel.updateOne(
      { _id: conversationId },
      {
        $set: {
          lastMessageAt: createdMessage.createdAt,
          lastMessageId: createdMessage._id,
          updatedAt: new Date(),
        },
      },
      createOptions,
    );

    return this.toMessagePayload(createdMessage);
  }

  private async withOptionalTransaction<T>(
    operation: (session: ClientSession | null) => Promise<T>,
  ): Promise<T> {
    const session = await this.connection.startSession();

    try {
      let result: T | null = null;

      try {
        await session.withTransaction(async () => {
          result = await operation(session);
        });
      } catch (error) {
        if (this.isTransactionUnsupportedError(error)) {
          return operation(null);
        }
        throw error;
      }

      if (result === null) {
        throw new Error('Transaction operation returned no result');
      }

      return result;
    } finally {
      await session.endSession();
    }
  }

  private encodeCursor(createdAt: Date, id: Types.ObjectId): string {
    return `${createdAt.toISOString()},${id.toString()}`;
  }

  private decodeCursor(cursor: string): {
    createdAt: Date;
    id: Types.ObjectId;
  } {
    const [createdAtRaw, idRaw] = cursor.split(',');
    if (!createdAtRaw || !idRaw) {
      throw new ChatError(ErrorCode.BAD_REQUEST, 'Invalid cursor');
    }

    const createdAt = new Date(createdAtRaw);
    if (Number.isNaN(createdAt.valueOf())) {
      throw new ChatError(
        ErrorCode.BAD_REQUEST,
        'Invalid cursor createdAt value',
      );
    }

    return {
      createdAt,
      id: toObjectId(idRaw, 'cursor id'),
    };
  }

  private isDuplicateKeyError(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      typeof (error as { code: unknown }).code === 'number' &&
      (error as { code: number }).code === 11000
    );
  }

  private isTransactionUnsupportedError(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false;
    }

    return (
      error.message.includes(
        'Transaction numbers are only allowed on a replica set member or mongos',
      ) ||
      error.message.includes('Current topology does not support sessions') ||
      error.message.includes('Transaction support is not enabled')
    );
  }

  private toMessagePayload(message: MessageDocument): MessagePayload {
    return {
      id: message.id,
      conversationId: message.conversationId.toString(),
      senderId: message.senderId.toString(),
      clientMessageId: message.clientMessageId,
      body: message.body,
      attachments: message.attachments ?? [],
      mentions:
        message.mentions?.map((mentionId) => mentionId.toString()) ?? [],
      createdAt: message.createdAt,
      editedAt: message.editedAt,
      deletedAt: message.deletedAt,
    };
  }

  private toMessagePayloadLean(
    message: Message & {
      _id: Types.ObjectId;
      conversationId: Types.ObjectId;
      senderId: Types.ObjectId;
    },
  ): MessagePayload {
    return {
      id: message._id.toString(),
      conversationId: message.conversationId.toString(),
      senderId: message.senderId.toString(),
      clientMessageId: message.clientMessageId,
      body: message.body,
      attachments: message.attachments ?? [],
      mentions:
        message.mentions?.map((mentionId) => mentionId.toString()) ?? [],
      createdAt: message.createdAt,
      editedAt: message.editedAt,
      deletedAt: message.deletedAt,
    };
  }
}
