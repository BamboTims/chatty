import { Model, Types } from 'mongoose';
import { ConversationMemberDocument } from '../conversations/schemas/conversation-member.schema';
import { ConversationType } from '../conversations/schemas/conversation.schema';
import { ConversationsService } from '../conversations/conversations.service';
import { MessageDocument } from '../messages/schemas/message.schema';
import { MessagesService } from '../messages/messages.service';
import { ReceiptDeliveredDto } from './dto/receipt-delivered.dto';
import { ReceiptReadDto } from './dto/receipt-read.dto';
import { MessageReceiptDocument } from './schemas/message-receipt.schema';
import { ReceiptsService } from './receipts.service';

describe('ReceiptsService', () => {
  let messageReceiptModel: { bulkWrite: jest.Mock; updateOne: jest.Mock };
  let conversationMemberModel: { updateOne: jest.Mock };
  let conversationsService: {
    assertMember: jest.Mock;
    getConversationById: jest.Mock;
  };
  let messagesService: {
    getMessagesByIdsInConversation: jest.Mock;
    findMessageInConversation: jest.Mock;
  };
  let service: ReceiptsService;

  beforeEach(() => {
    messageReceiptModel = {
      bulkWrite: jest.fn(),
      updateOne: jest.fn(),
    };
    conversationMemberModel = {
      updateOne: jest.fn(),
    };
    conversationsService = {
      assertMember: jest.fn(),
      getConversationById: jest.fn(),
    };
    messagesService = {
      getMessagesByIdsInConversation: jest.fn(),
      findMessageInConversation: jest.fn(),
    };

    service = new ReceiptsService(
      messageReceiptModel as unknown as Model<MessageReceiptDocument>,
      conversationMemberModel as unknown as Model<ConversationMemberDocument>,
      conversationsService as unknown as ConversationsService,
      messagesService as unknown as MessagesService,
    );
  });

  it('upserts delivered receipts with setOnInsert (idempotent shape)', async () => {
    const userId = new Types.ObjectId().toString();
    const messageId = new Types.ObjectId();
    const conversationId = new Types.ObjectId().toString();

    conversationsService.assertMember.mockResolvedValue({});
    conversationsService.getConversationById.mockResolvedValue({
      type: ConversationType.DM,
      memberCount: 2,
    });
    messagesService.getMessagesByIdsInConversation.mockResolvedValue([
      {
        _id: messageId,
        id: messageId.toString(),
      } as Partial<MessageDocument>,
    ]);

    const payload: ReceiptDeliveredDto = {
      conversationId,
      messageIds: [messageId.toString()],
    };
    await service.recordDelivered(userId, payload);

    expect(messageReceiptModel.bulkWrite).toHaveBeenCalledTimes(1);
    const calls = messageReceiptModel.bulkWrite.mock.calls as unknown as Array<
      [
        Array<{
          updateOne: {
            update: {
              $setOnInsert: Record<string, unknown>;
            };
          };
        }>,
      ]
    >;
    const operations = calls[0][0];
    expect(operations[0].updateOne.update.$setOnInsert).toHaveProperty(
      'deliveredAt',
    );
  });

  it('does not move read pointer backward', async () => {
    const userId = new Types.ObjectId().toString();
    const conversationId = new Types.ObjectId().toString();
    const currentReadMessageId = new Types.ObjectId();
    const incomingOlderMessageId = new Types.ObjectId();

    const membership = {
      _id: new Types.ObjectId(),
      lastReadMessageId: currentReadMessageId,
    };

    conversationsService.assertMember.mockResolvedValue(membership);
    conversationsService.getConversationById.mockResolvedValue({
      type: ConversationType.GROUP,
      memberCount: 3,
    });

    messagesService.findMessageInConversation.mockImplementation(
      (_conversationId: string, messageId: string) => {
        if (messageId === incomingOlderMessageId.toString()) {
          return {
            _id: incomingOlderMessageId,
            id: incomingOlderMessageId.toString(),
            createdAt: new Date('2025-01-01T00:00:00.000Z'),
          } as Partial<MessageDocument>;
        }

        if (messageId === currentReadMessageId.toString()) {
          return {
            _id: currentReadMessageId,
            id: currentReadMessageId.toString(),
            createdAt: new Date('2025-01-02T00:00:00.000Z'),
          } as Partial<MessageDocument>;
        }

        return null;
      },
    );

    const payload: ReceiptReadDto = {
      conversationId,
      lastReadMessageId: incomingOlderMessageId.toString(),
    };
    const result = await service.recordRead(userId, payload);

    expect(result.pointerAdvanced).toBe(false);
    expect(conversationMemberModel.updateOne).not.toHaveBeenCalled();
  });
});
