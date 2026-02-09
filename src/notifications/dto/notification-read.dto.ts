import { IsMongoId } from 'class-validator';

export class NotificationReadDto {
  @IsMongoId()
  notificationId!: string;
}
