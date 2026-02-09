import {
  IsArray,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class SendMessageDto {
  @IsMongoId()
  conversationId!: string;

  @IsString()
  @MaxLength(128)
  clientMessageId!: string;

  @IsString()
  @MaxLength(8_000)
  body!: string;

  @IsOptional()
  @IsArray()
  attachments?: Record<string, unknown>[];

  @IsOptional()
  @IsArray()
  @IsMongoId({ each: true })
  mentions?: string[];
}
