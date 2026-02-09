import { Module } from '@nestjs/common';
import { ConversationsModule } from '../conversations/conversations.module';
import { SyncService } from './sync.service';

@Module({
  imports: [ConversationsModule],
  providers: [SyncService],
  exports: [SyncService],
})
export class SyncModule {}
