import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export enum ConversationType {
  DM = 'dm',
  GROUP = 'group',
}

@Schema({ collection: 'conversations', timestamps: true })
export class Conversation {
  @Prop({ required: true, enum: ConversationType })
  type!: ConversationType;

  @Prop({ trim: true, maxlength: 120 })
  name?: string;

  @Prop()
  lastMessageAt?: Date;

  @Prop({ type: Types.ObjectId })
  lastMessageId?: Types.ObjectId;

  @Prop({ required: true, default: 0, min: 0 })
  memberCount!: number;

  createdAt?: Date;
  updatedAt?: Date;
}

export type ConversationDocument = HydratedDocument<Conversation>;
export const ConversationSchema = SchemaFactory.createForClass(Conversation);

ConversationSchema.index({ lastMessageAt: -1 });
