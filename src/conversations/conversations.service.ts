import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from '../auth/schemas/user.schema';
import { ChatError } from '../common/errors/chat-error';
import { ErrorCode } from '../common/errors/error-code.enum';
import { toObjectId } from '../common/ids/object-id.util';
import { CreateDmConversationDto } from './dto/create-dm-conversation.dto';
import { CreateGroupConversationDto } from './dto/create-group-conversation.dto';
import {
  Conversation,
  ConversationDocument,
  ConversationType,
} from './schemas/conversation.schema';
import {
  ConversationMember,
  ConversationMemberDocument,
  ConversationMemberRole,
} from './schemas/conversation-member.schema';

export interface ConversationSummary {
  id: string;
  type: ConversationType;
  name?: string;
  memberCount: number;
  lastMessageId?: string;
  lastMessageAt?: Date;
  lastReadMessageId?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface JoinConversationCursor {
  conversationId: string;
  lastMessageId?: string;
  lastMessageAt?: Date;
  lastReadMessageId?: string;
  serverTime: string;
}

@Injectable()
export class ConversationsService {
  constructor(
    @InjectModel(Conversation.name)
    private readonly conversationModel: Model<ConversationDocument>,
    @InjectModel(ConversationMember.name)
    private readonly conversationMemberModel: Model<ConversationMemberDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {}

  async createDmConversation(
    requesterUserId: string,
    payload: CreateDmConversationDto,
  ): Promise<ConversationSummary> {
    if (requesterUserId === payload.memberUserId) {
      throw new ChatError(
        ErrorCode.BAD_REQUEST,
        'Cannot create a DM with yourself',
      );
    }

    const requesterObjectId = toObjectId(requesterUserId, 'requesterUserId');
    const otherMemberObjectId = toObjectId(
      payload.memberUserId,
      'memberUserId',
    );

    await this.assertUsersExist([requesterObjectId, otherMemberObjectId]);

    const existingConversation = await this.findExistingDmConversation(
      requesterObjectId,
      otherMemberObjectId,
    );
    if (existingConversation) {
      const member = await this.conversationMemberModel.findOne({
        conversationId: existingConversation._id,
        userId: requesterObjectId,
      });
      return this.toConversationSummary(
        existingConversation,
        member ?? undefined,
      );
    }

    const conversation = await this.conversationModel.create({
      type: ConversationType.DM,
      memberCount: 2,
    });

    await this.conversationMemberModel.insertMany([
      {
        conversationId: conversation._id,
        userId: requesterObjectId,
        role: ConversationMemberRole.OWNER,
      },
      {
        conversationId: conversation._id,
        userId: otherMemberObjectId,
        role: ConversationMemberRole.MEMBER,
      },
    ]);

    return this.toConversationSummary(conversation);
  }

  async createGroupConversation(
    requesterUserId: string,
    payload: CreateGroupConversationDto,
  ): Promise<ConversationSummary> {
    const uniqueMemberIds = new Set<string>(payload.memberUserIds);
    uniqueMemberIds.add(requesterUserId);

    if (uniqueMemberIds.size < 2) {
      throw new ChatError(
        ErrorCode.BAD_REQUEST,
        'A group conversation needs at least 2 members',
      );
    }

    const memberObjectIds = [...uniqueMemberIds].map((id) =>
      toObjectId(id, 'memberUserIds'),
    );
    await this.assertUsersExist(memberObjectIds);

    const requesterObjectId = toObjectId(requesterUserId, 'requesterUserId');

    const conversation = await this.conversationModel.create({
      type: ConversationType.GROUP,
      name: payload.name,
      memberCount: memberObjectIds.length,
    });

    const members = memberObjectIds.map((memberId) => ({
      conversationId: conversation._id,
      userId: memberId,
      role:
        memberId.toString() === requesterObjectId.toString()
          ? ConversationMemberRole.OWNER
          : ConversationMemberRole.MEMBER,
    }));
    await this.conversationMemberModel.insertMany(members);

    return this.toConversationSummary(conversation);
  }

  async listConversationsForUser(
    userId: string,
  ): Promise<ConversationSummary[]> {
    const userObjectId = toObjectId(userId, 'userId');
    const memberships = await this.conversationMemberModel
      .find({ userId: userObjectId })
      .sort({ joinedAt: -1 })
      .lean();
    if (memberships.length === 0) {
      return [];
    }

    const conversationIds = memberships.map(
      (membership) => membership.conversationId,
    );
    const conversations = await this.conversationModel
      .find({ _id: { $in: conversationIds } })
      .sort({ lastMessageAt: -1, updatedAt: -1 })
      .lean();

    const membershipByConversationId = new Map(
      memberships.map((membership) => [
        membership.conversationId.toString(),
        membership,
      ]),
    );

    return conversations.map((conversation) =>
      this.toConversationSummaryLean(
        conversation,
        membershipByConversationId.get(conversation._id.toString()),
      ),
    );
  }

  async assertMember(
    conversationId: string,
    userId: string,
  ): Promise<ConversationMemberDocument> {
    const conversationObjectId = toObjectId(conversationId, 'conversationId');
    const userObjectId = toObjectId(userId, 'userId');

    const membership = await this.conversationMemberModel.findOne({
      conversationId: conversationObjectId,
      userId: userObjectId,
    });

    if (!membership) {
      throw new ChatError(
        ErrorCode.FORBIDDEN,
        'User is not a member of this conversation',
      );
    }

    return membership;
  }

  async getConversationById(
    conversationId: string,
  ): Promise<ConversationDocument> {
    const conversation = await this.conversationModel.findById(
      toObjectId(conversationId, 'conversationId'),
    );
    if (!conversation) {
      throw new ChatError(ErrorCode.NOT_FOUND, 'Conversation not found');
    }
    return conversation;
  }

  async getJoinCursor(
    conversationId: string,
    userId: string,
  ): Promise<JoinConversationCursor> {
    const [conversation, membership] = await Promise.all([
      this.getConversationById(conversationId),
      this.assertMember(conversationId, userId),
    ]);

    return {
      conversationId: conversation.id,
      lastMessageId: conversation.lastMessageId?.toString(),
      lastMessageAt: conversation.lastMessageAt,
      lastReadMessageId: membership.lastReadMessageId?.toString(),
      serverTime: new Date().toISOString(),
    };
  }

  async getMemberUserIds(conversationId: string): Promise<string[]> {
    const conversationObjectId = toObjectId(conversationId, 'conversationId');
    const members = await this.conversationMemberModel
      .find({ conversationId: conversationObjectId })
      .select({ userId: 1 })
      .lean();

    return members.map((member) => member.userId.toString());
  }

  private async assertUsersExist(userIds: Types.ObjectId[]): Promise<void> {
    const existingCount = await this.userModel.countDocuments({
      _id: { $in: userIds },
    });
    if (existingCount !== userIds.length) {
      throw new ChatError(
        ErrorCode.BAD_REQUEST,
        'One or more users do not exist',
      );
    }
  }

  private async findExistingDmConversation(
    userA: Types.ObjectId,
    userB: Types.ObjectId,
  ): Promise<ConversationDocument | null> {
    const memberships = await this.conversationMemberModel
      .find({
        userId: { $in: [userA, userB] },
      })
      .select({ conversationId: 1, userId: 1 })
      .lean();

    const membershipMap = new Map<string, Set<string>>();
    for (const membership of memberships) {
      const conversationId = membership.conversationId.toString();
      const memberSet = membershipMap.get(conversationId) ?? new Set<string>();
      memberSet.add(membership.userId.toString());
      membershipMap.set(conversationId, memberSet);
    }

    const matchingConversationIds: Types.ObjectId[] = [];
    for (const [conversationId, memberSet] of membershipMap.entries()) {
      if (memberSet.has(userA.toString()) && memberSet.has(userB.toString())) {
        matchingConversationIds.push(new Types.ObjectId(conversationId));
      }
    }

    if (matchingConversationIds.length === 0) {
      return null;
    }

    return this.conversationModel.findOne({
      _id: { $in: matchingConversationIds },
      type: ConversationType.DM,
      memberCount: 2,
    });
  }

  private toConversationSummary(
    conversation: ConversationDocument,
    membership?: ConversationMemberDocument,
  ): ConversationSummary {
    return {
      id: conversation.id,
      type: conversation.type,
      name: conversation.name,
      memberCount: conversation.memberCount,
      lastMessageId: conversation.lastMessageId?.toString(),
      lastMessageAt: conversation.lastMessageAt,
      lastReadMessageId: membership?.lastReadMessageId?.toString(),
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
    };
  }

  private toConversationSummaryLean(
    conversation: Conversation & {
      _id: Types.ObjectId;
      createdAt?: Date;
      updatedAt?: Date;
    },
    membership?: ConversationMember & { _id: Types.ObjectId },
  ): ConversationSummary {
    return {
      id: conversation._id.toString(),
      type: conversation.type,
      name: conversation.name,
      memberCount: conversation.memberCount,
      lastMessageId: conversation.lastMessageId?.toString(),
      lastMessageAt: conversation.lastMessageAt,
      lastReadMessageId: membership?.lastReadMessageId?.toString(),
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
    };
  }
}
