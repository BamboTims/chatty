import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export enum ConversationMemberRole {
  OWNER = 'owner',
  MEMBER = 'member',
}

@Schema({ collection: 'conversation_members', timestamps: false })
export class ConversationMember {
  @Prop({ required: true, type: Types.ObjectId, ref: 'Conversation' })
  conversationId!: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  userId!: Types.ObjectId;

  @Prop({
    required: true,
    enum: ConversationMemberRole,
    default: ConversationMemberRole.MEMBER,
  })
  role!: ConversationMemberRole;

  @Prop({ required: true, default: () => new Date() })
  joinedAt!: Date;

  @Prop({ type: Types.ObjectId })
  lastReadMessageId?: Types.ObjectId;

  @Prop()
  mutedUntil?: Date;
}

export type ConversationMemberDocument = HydratedDocument<ConversationMember>;
export const ConversationMemberSchema =
  SchemaFactory.createForClass(ConversationMember);

ConversationMemberSchema.index(
  { conversationId: 1, userId: 1 },
  { unique: true },
);
ConversationMemberSchema.index({ userId: 1, conversationId: 1 });
