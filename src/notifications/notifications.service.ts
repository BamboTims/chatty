import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ChatError } from '../common/errors/chat-error';
import { ErrorCode } from '../common/errors/error-code.enum';
import { toObjectId } from '../common/ids/object-id.util';
import { NotificationsQueryDto } from './dto/notifications-query.dto';
import {
  Notification,
  NotificationDocument,
  NotificationType,
} from './schemas/notification.schema';

export interface NotificationPayload {
  id: string;
  userId: string;
  type: NotificationType;
  payload: Record<string, unknown>;
  createdAt: Date;
  readAt?: Date;
}

export interface NotificationListResult {
  items: NotificationPayload[];
  nextCursor?: string;
}

export interface CreateMessageNotificationsInput {
  senderId: string;
  conversationId: string;
  messageId: string;
  preview: string;
  recipientUserIds: string[];
  mentionUserIds?: string[];
}

const DEFAULT_NOTIFICATIONS_LIMIT = 20;

@Injectable()
export class NotificationsService {
  constructor(
    @InjectModel(Notification.name)
    private readonly notificationModel: Model<NotificationDocument>,
  ) {}

  async createMessageNotifications(
    input: CreateMessageNotificationsInput,
  ): Promise<NotificationPayload[]> {
    const recipients = new Set<string>(input.recipientUserIds);
    recipients.delete(input.senderId);

    if (recipients.size === 0) {
      return [];
    }

    const mentionSet = new Set(input.mentionUserIds ?? []);
    const notificationRows = [...recipients].map((userId) => ({
      userId: toObjectId(userId, 'userId'),
      type: mentionSet.has(userId)
        ? NotificationType.MENTION
        : NotificationType.MESSAGE,
      payload: {
        conversationId: input.conversationId,
        messageId: input.messageId,
        senderId: input.senderId,
        preview: input.preview,
      },
    }));

    const created = await this.notificationModel.insertMany(notificationRows);
    return created.map((notification) =>
      this.toNotificationPayload(notification),
    );
  }

  async listUserNotifications(
    userId: string,
    query: NotificationsQueryDto,
  ): Promise<NotificationListResult> {
    const limit = query.limit ?? DEFAULT_NOTIFICATIONS_LIMIT;
    const userObjectId = toObjectId(userId, 'userId');

    const findQuery: Record<string, unknown> = {
      userId: userObjectId,
    };

    if (query.cursor) {
      const cursor = this.decodeCursor(query.cursor);
      findQuery.$or = [
        { createdAt: { $lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, _id: { $lt: cursor.id } },
      ];
    }

    const docs = await this.notificationModel
      .find(findQuery)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .lean();

    const hasMore = docs.length > limit;
    const items = hasMore ? docs.slice(0, limit) : docs;

    return {
      items: items.map((doc) => this.toNotificationPayloadLean(doc)),
      nextCursor: hasMore
        ? this.encodeCursor(
            items[items.length - 1].createdAt,
            items[items.length - 1]._id,
          )
        : undefined,
    };
  }

  async markAsRead(
    userId: string,
    notificationId: string,
  ): Promise<NotificationPayload> {
    const userObjectId = toObjectId(userId, 'userId');
    const notificationObjectId = toObjectId(notificationId, 'notificationId');

    const notification = await this.notificationModel.findOne({
      _id: notificationObjectId,
      userId: userObjectId,
    });
    if (!notification) {
      throw new ChatError(ErrorCode.NOT_FOUND, 'Notification not found');
    }

    if (!notification.readAt) {
      notification.readAt = new Date();
      await notification.save();
    }

    return this.toNotificationPayload(notification);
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

  private toNotificationPayload(
    notification: NotificationDocument,
  ): NotificationPayload {
    return {
      id: notification.id,
      userId: notification.userId.toString(),
      type: notification.type,
      payload: notification.payload,
      createdAt: notification.createdAt,
      readAt: notification.readAt,
    };
  }

  private toNotificationPayloadLean(
    notification: Notification & {
      _id: Types.ObjectId;
      userId: Types.ObjectId;
    },
  ): NotificationPayload {
    return {
      id: notification._id.toString(),
      userId: notification.userId.toString(),
      type: notification.type,
      payload: notification.payload,
      createdAt: notification.createdAt,
      readAt: notification.readAt,
    };
  }
}
