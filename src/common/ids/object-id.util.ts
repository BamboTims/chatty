import { Types } from 'mongoose';
import { ChatError } from '../errors/chat-error';
import { ErrorCode } from '../errors/error-code.enum';

export function toObjectId(value: string, fieldName = 'id'): Types.ObjectId {
  if (!Types.ObjectId.isValid(value)) {
    throw new ChatError(ErrorCode.BAD_REQUEST, `Invalid ${fieldName}`);
  }

  return new Types.ObjectId(value);
}
