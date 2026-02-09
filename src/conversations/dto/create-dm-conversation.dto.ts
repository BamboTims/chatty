import { IsMongoId } from 'class-validator';

export class CreateDmConversationDto {
  @IsMongoId()
  memberUserId!: string;
}
