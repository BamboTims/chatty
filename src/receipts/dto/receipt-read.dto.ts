import { IsMongoId } from 'class-validator';

export class ReceiptReadDto {
  @IsMongoId()
  conversationId!: string;

  @IsMongoId()
  lastReadMessageId!: string;
}
