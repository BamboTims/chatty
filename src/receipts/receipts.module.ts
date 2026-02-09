import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ConversationsModule } from '../conversations/conversations.module';
import {
  ConversationMember,
  ConversationMemberSchema,
} from '../conversations/schemas/conversation-member.schema';
import { MessagesModule } from '../messages/messages.module';
import {
  MessageReceipt,
  MessageReceiptSchema,
} from './schemas/message-receipt.schema';
import { ReceiptsService } from './receipts.service';

@Module({
  imports: [
    ConversationsModule,
    MessagesModule,
    MongooseModule.forFeature([
      { name: MessageReceipt.name, schema: MessageReceiptSchema },
      { name: ConversationMember.name, schema: ConversationMemberSchema },
    ]),
  ],
  providers: [ReceiptsService],
  exports: [ReceiptsService],
})
export class ReceiptsModule {}
