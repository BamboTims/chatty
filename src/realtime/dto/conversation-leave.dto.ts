import { IsMongoId } from 'class-validator';

export class ConversationLeaveDto {
  @IsMongoId()
  conversationId!: string;
}
