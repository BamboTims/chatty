import { ArrayMinSize, IsArray, IsMongoId } from 'class-validator';

export class ReceiptDeliveredDto {
  @IsMongoId()
  conversationId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @IsMongoId({ each: true })
  messageIds!: string[];
}
