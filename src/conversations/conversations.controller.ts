import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RealtimeEmitterService } from '../common/realtime/realtime-emitter.service';
import { userRoom } from '../realtime/rooms';
import { CreateDmConversationDto } from './dto/create-dm-conversation.dto';
import { CreateGroupConversationDto } from './dto/create-group-conversation.dto';
import {
  ConversationSummary,
  ConversationsService,
} from './conversations.service';

@UseGuards(JwtAuthGuard)
@Controller('conversations')
export class ConversationsController {
  constructor(
    private readonly conversationsService: ConversationsService,
    private readonly realtimeEmitter: RealtimeEmitterService,
  ) {}

  @Post('dm')
  async createDm(
    @CurrentUser() user: AuthenticatedUser,
    @Body() payload: CreateDmConversationDto,
  ): Promise<ConversationSummary> {
    const conversation = await this.conversationsService.createDmConversation(
      user.userId,
      payload,
    );

    this.realtimeEmitter.emitToRoom(
      userRoom(payload.memberUserId),
      'conversation:new',
      {
        conversation,
      },
    );

    return conversation;
  }

  @Post('group')
  async createGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Body() payload: CreateGroupConversationDto,
  ): Promise<ConversationSummary> {
    const conversation =
      await this.conversationsService.createGroupConversation(
        user.userId,
        payload,
      );

    const memberIds = new Set([...payload.memberUserIds, user.userId]);
    for (const memberUserId of memberIds) {
      if (memberUserId === user.userId) {
        continue;
      }

      this.realtimeEmitter.emitToRoom(
        userRoom(memberUserId),
        'conversation:new',
        {
          conversation,
        },
      );
    }

    return conversation;
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser): Promise<ConversationSummary[]> {
    return this.conversationsService.listConversationsForUser(user.userId);
  }
}
