import { IsInt, IsOptional } from 'class-validator';

export class PresencePingDto {
  @IsOptional()
  @IsInt()
  t?: number;
}
