import { Connection, Model, Types } from 'mongoose';
import { ChatError } from '../common/errors/chat-error';
import { ErrorCode } from '../common/errors/error-code.enum';
import { StructuredLoggerService } from '../common/logging/structured-logger.service';
import { MetricsService } from '../common/metrics/metrics.service';
import { ConversationDocument } from '../conversations/schemas/conversation.schema';
import { ConversationsService } from '../conversations/conversations.service';
import { SendMessageDto } from './dto/send-message.dto';
import { MessageDocument } from './schemas/message.schema';
import { MessagesService } from './messages.service';

function createMessageDocument(
  overrides: Partial<MessageDocument> = {},
): MessageDocument {
  const messageId = new Types.ObjectId();
  const conversationId = new Types.ObjectId();
  const senderId = new Types.ObjectId();
  const createdAt = new Date('2025-01-01T00:00:00.000Z');

  return {
    _id: messageId,
    id: messageId.toString(),
    conversationId,
    senderId,
    clientMessageId: 'client-1',
    body: 'Hello',
    attachments: [],
    createdAt,
    save: jest.fn(),
    ...overrides,
  } as unknown as MessageDocument;
}

describe('MessagesService', () => {
  let messageModel: {
    findOne: jest.Mock;
    create: jest.Mock;
    find: jest.Mock;
    findById: jest.Mock;
    updateOne: jest.Mock;
  };
  let conversationModel: { updateOne: jest.Mock };
  let connection: { startSession: jest.Mock };
  let conversationsService: { assertMember: jest.Mock };
  let logger: StructuredLoggerService;
  let metrics: MetricsService;
  let service: MessagesService;

  beforeEach(() => {
    messageModel = {
      findOne: jest.fn(),
      create: jest.fn(),
      find: jest.fn(),
      findById: jest.fn(),
      updateOne: jest.fn(),
    };
    conversationModel = {
      updateOne: jest.fn(),
    };
    connection = {
      startSession: jest.fn(),
    };
    conversationsService = {
      assertMember: jest.fn(),
    };

    logger = new StructuredLoggerService();
    metrics = new MetricsService();

    service = new MessagesService(
      messageModel as unknown as Model<MessageDocument>,
      conversationModel as unknown as Model<ConversationDocument>,
      connection as unknown as Connection,
      conversationsService as unknown as ConversationsService,
      logger,
      metrics,
    );
  });

  it('returns idempotent=true when the same clientMessageId already exists', async () => {
    const existingMessage = createMessageDocument();
    conversationsService.assertMember.mockResolvedValue({});
    messageModel.findOne.mockResolvedValue(existingMessage);

    const payload: SendMessageDto = {
      conversationId: existingMessage.conversationId.toString(),
      clientMessageId: existingMessage.clientMessageId,
      body: 'ignored',
    };

    const result = await service.sendMessage(
      existingMessage.senderId.toString(),
      payload,
    );

    expect(result.idempotent).toBe(true);
    expect(result.message.id).toBe(existingMessage.id);
    expect(messageModel.create).not.toHaveBeenCalled();
    expect(conversationModel.updateOne).not.toHaveBeenCalled();
  });

  it('blocks send when user is not a member', async () => {
    const payload: SendMessageDto = {
      conversationId: new Types.ObjectId().toString(),
      clientMessageId: 'abc',
      body: 'Hello',
    };
    conversationsService.assertMember.mockRejectedValue(
      new ChatError(ErrorCode.FORBIDDEN, 'not a member', 403),
    );

    await expect(
      service.sendMessage(new Types.ObjectId().toString(), payload),
    ).rejects.toBeInstanceOf(ChatError);
  });
});
