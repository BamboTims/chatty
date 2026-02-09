import { Injectable } from '@nestjs/common';
import {
  ConversationsService,
  JoinConversationCursor,
} from '../conversations/conversations.service';

@Injectable()
export class SyncService {
  constructor(private readonly conversationsService: ConversationsService) {}

  getInitialSyncCursor(
    conversationId: string,
    userId: string,
  ): Promise<JoinConversationCursor> {
    return this.conversationsService.getJoinCursor(conversationId, userId);
  }
}
