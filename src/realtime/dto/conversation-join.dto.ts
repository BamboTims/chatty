import { IsMongoId } from 'class-validator';

export class ConversationJoinDto {
  @IsMongoId()
  conversationId!: string;
}
