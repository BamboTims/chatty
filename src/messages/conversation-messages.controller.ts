import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { MessageHistoryQueryDto } from './dto/message-history-query.dto';
import { MessageHistoryResult, MessagesService } from './messages.service';

@UseGuards(JwtAuthGuard)
@Controller('conversations/:conversationId/messages')
export class ConversationMessagesController {
  constructor(private readonly messagesService: MessagesService) {}

  @Get()
  getHistory(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conversationId') conversationId: string,
    @Query() query: MessageHistoryQueryDto,
  ): Promise<MessageHistoryResult> {
    return this.messagesService.getHistory(user.userId, conversationId, query);
  }
}
