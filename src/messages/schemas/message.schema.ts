import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

@Schema({
  collection: 'messages',
  timestamps: { createdAt: true, updatedAt: false },
})
export class Message {
  @Prop({ required: true, type: Types.ObjectId, ref: 'Conversation' })
  conversationId!: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  senderId!: Types.ObjectId;

  @Prop({ required: true })
  clientMessageId!: string;

  @Prop({ required: true, maxlength: 8_000 })
  body!: string;

  @Prop({ type: [Object], default: [] })
  attachments!: Record<string, unknown>[];

  @Prop({ type: [Types.ObjectId], default: [] })
  mentions!: Types.ObjectId[];

  @Prop()
  editedAt?: Date;

  @Prop()
  deletedAt?: Date;

  @Prop({ type: Types.ObjectId })
  replyToMessageId?: Types.ObjectId;

  @Prop({ required: true, default: () => new Date() })
  createdAt!: Date;
}

export type MessageDocument = HydratedDocument<Message>;
export const MessageSchema = SchemaFactory.createForClass(Message);

MessageSchema.index({ conversationId: 1, createdAt: -1, _id: -1 });
MessageSchema.index(
  { conversationId: 1, senderId: 1, clientMessageId: 1 },
  { unique: true },
);
