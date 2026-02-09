import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ChatError } from '../common/errors/chat-error';
import { ErrorCode } from '../common/errors/error-code.enum';
import { toObjectId } from '../common/ids/object-id.util';
import {
  ConversationMember,
  ConversationMemberDocument,
} from '../conversations/schemas/conversation-member.schema';
import { ConversationType } from '../conversations/schemas/conversation.schema';
import { ConversationsService } from '../conversations/conversations.service';
import { MessagesService } from '../messages/messages.service';
import { ReceiptDeliveredDto } from './dto/receipt-delivered.dto';
import { ReceiptReadDto } from './dto/receipt-read.dto';
import {
  MessageReceipt,
  MessageReceiptDocument,
} from './schemas/message-receipt.schema';

export interface DeliveredReceiptResult {
  conversationId: string;
  deliveredMessageIds: string[];
  deliveredAt: string;
  skipped: boolean;
}

export interface ReadReceiptResult {
  conversationId: string;
  lastReadMessageId: string;
  readAt: string;
  pointerAdvanced: boolean;
}

const MAX_GROUP_RECEIPT_MEMBERS = 20;

@Injectable()
export class ReceiptsService {
  constructor(
    @InjectModel(MessageReceipt.name)
    private readonly messageReceiptModel: Model<MessageReceiptDocument>,
    @InjectModel(ConversationMember.name)
    private readonly conversationMemberModel: Model<ConversationMemberDocument>,
    private readonly conversationsService: ConversationsService,
    private readonly messagesService: MessagesService,
  ) {}

  async recordDelivered(
    userId: string,
    payload: ReceiptDeliveredDto,
  ): Promise<DeliveredReceiptResult> {
    await this.conversationsService.assertMember(
      payload.conversationId,
      userId,
    );
    const conversation = await this.conversationsService.getConversationById(
      payload.conversationId,
    );

    if (
      !this.shouldTrackPerMessageReceipts(
        conversation.type,
        conversation.memberCount,
      )
    ) {
      return {
        conversationId: payload.conversationId,
        deliveredMessageIds: [],
        deliveredAt: new Date().toISOString(),
        skipped: true,
      };
    }

    const messages = await this.messagesService.getMessagesByIdsInConversation(
      payload.conversationId,
      payload.messageIds,
    );
    if (messages.length === 0) {
      return {
        conversationId: payload.conversationId,
        deliveredMessageIds: [],
        deliveredAt: new Date().toISOString(),
        skipped: false,
      };
    }

    const deliveredAt = new Date();
    const userObjectId = toObjectId(userId, 'userId');

    await this.messageReceiptModel.bulkWrite(
      messages.map((message) => ({
        updateOne: {
          filter: {
            messageId: message._id,
            userId: userObjectId,
          },
          update: {
            $setOnInsert: {
              messageId: message._id,
              userId: userObjectId,
              deliveredAt,
            },
          },
          upsert: true,
        },
      })),
    );

    return {
      conversationId: payload.conversationId,
      deliveredMessageIds: messages.map((message) => message.id),
      deliveredAt: deliveredAt.toISOString(),
      skipped: false,
    };
  }

  async recordRead(
    userId: string,
    payload: ReceiptReadDto,
  ): Promise<ReadReceiptResult> {
    const membership = await this.conversationsService.assertMember(
      payload.conversationId,
      userId,
    );
    const conversation = await this.conversationsService.getConversationById(
      payload.conversationId,
    );

    const targetMessage = await this.messagesService.findMessageInConversation(
      payload.conversationId,
      payload.lastReadMessageId,
    );
    if (!targetMessage) {
      throw new ChatError(
        ErrorCode.BAD_REQUEST,
        'lastReadMessageId is not in this conversation',
      );
    }

    const currentReadMessageId = membership.lastReadMessageId?.toString();
    const pointerAdvanced = await this.shouldAdvanceReadPointer(
      payload.conversationId,
      currentReadMessageId,
      targetMessage.id,
    );

    if (pointerAdvanced) {
      await this.conversationMemberModel.updateOne(
        { _id: membership._id },
        {
          $set: {
            lastReadMessageId: targetMessage._id,
          },
        },
      );
    }

    const readAt = new Date();

    if (
      this.shouldTrackPerMessageReceipts(
        conversation.type,
        conversation.memberCount,
      )
    ) {
      await this.messageReceiptModel.updateOne(
        {
          messageId: targetMessage._id,
          userId: toObjectId(userId, 'userId'),
        },
        {
          $setOnInsert: {
            messageId: targetMessage._id,
            userId: toObjectId(userId, 'userId'),
          },
          $max: {
            readAt,
          },
        },
        { upsert: true },
      );
    }

    return {
      conversationId: payload.conversationId,
      lastReadMessageId: pointerAdvanced
        ? targetMessage.id
        : (currentReadMessageId ?? targetMessage.id),
      readAt: readAt.toISOString(),
      pointerAdvanced,
    };
  }

  private shouldTrackPerMessageReceipts(
    type: ConversationType,
    memberCount: number,
  ): boolean {
    if (type === ConversationType.DM) {
      return true;
    }

    return (
      type === ConversationType.GROUP &&
      memberCount <= MAX_GROUP_RECEIPT_MEMBERS
    );
  }

  private async shouldAdvanceReadPointer(
    conversationId: string,
    currentMessageId: string | undefined,
    incomingMessageId: string,
  ): Promise<boolean> {
    if (!currentMessageId) {
      return true;
    }

    if (currentMessageId === incomingMessageId) {
      return false;
    }

    const [currentMessage, incomingMessage] = await Promise.all([
      this.messagesService.findMessageInConversation(
        conversationId,
        currentMessageId,
      ),
      this.messagesService.findMessageInConversation(
        conversationId,
        incomingMessageId,
      ),
    ]);

    if (!incomingMessage) {
      throw new ChatError(
        ErrorCode.BAD_REQUEST,
        'Incoming read pointer message does not exist',
      );
    }
    if (!currentMessage) {
      return true;
    }

    if (incomingMessage.createdAt > currentMessage.createdAt) {
      return true;
    }
    if (incomingMessage.createdAt < currentMessage.createdAt) {
      return false;
    }

    return incomingMessage._id.toString() > currentMessage._id.toString();
  }
}
