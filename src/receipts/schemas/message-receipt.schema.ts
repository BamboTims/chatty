import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

@Schema({ collection: 'message_receipts', timestamps: false })
export class MessageReceipt {
  @Prop({ required: true, type: Types.ObjectId, ref: 'Message' })
  messageId!: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  userId!: Types.ObjectId;

  @Prop()
  deliveredAt?: Date;

  @Prop()
  readAt?: Date;
}

export type MessageReceiptDocument = HydratedDocument<MessageReceipt>;
export const MessageReceiptSchema =
  SchemaFactory.createForClass(MessageReceipt);

MessageReceiptSchema.index({ messageId: 1, userId: 1 }, { unique: true });
