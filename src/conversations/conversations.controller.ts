import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CreateDmConversationDto } from './dto/create-dm-conversation.dto';
import { CreateGroupConversationDto } from './dto/create-group-conversation.dto';
import {
  ConversationSummary,
  ConversationsService,
} from './conversations.service';

@UseGuards(JwtAuthGuard)
@Controller('conversations')
export class ConversationsController {
  constructor(private readonly conversationsService: ConversationsService) {}

  @Post('dm')
  createDm(
    @CurrentUser() user: AuthenticatedUser,
    @Body() payload: CreateDmConversationDto,
  ): Promise<ConversationSummary> {
    return this.conversationsService.createDmConversation(user.userId, payload);
  }

  @Post('group')
  createGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Body() payload: CreateGroupConversationDto,
  ): Promise<ConversationSummary> {
    return this.conversationsService.createGroupConversation(
      user.userId,
      payload,
    );
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser): Promise<ConversationSummary[]> {
    return this.conversationsService.listConversationsForUser(user.userId);
  }
}
