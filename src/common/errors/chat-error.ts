import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCode } from './error-code.enum';

export class ChatError extends HttpException {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    status: number = HttpStatus.BAD_REQUEST,
  ) {
    super(
      {
        code,
        message,
      },
      status,
    );
  }
}
