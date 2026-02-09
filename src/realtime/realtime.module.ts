import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ConversationsModule } from '../conversations/conversations.module';
import { MessagesModule } from '../messages/messages.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PresenceModule } from '../presence/presence.module';
import { ReceiptsModule } from '../receipts/receipts.module';
import { SyncModule } from '../sync/sync.module';
import { ChatGateway } from './chat.gateway';

@Module({
  imports: [
    AuthModule,
    ConversationsModule,
    MessagesModule,
    NotificationsModule,
    PresenceModule,
    ReceiptsModule,
    SyncModule,
  ],
  providers: [ChatGateway],
})
export class RealtimeModule {}
