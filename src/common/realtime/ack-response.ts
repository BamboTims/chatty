import { ErrorCode } from '../errors/error-code.enum';

export interface AckErrorBody {
  code: ErrorCode | string;
  message: string;
}

export type AckResponse<T> =
  | {
      ok: true;
      data: T;
    }
  | {
      ok: false;
      error: AckErrorBody;
    };

export function ackOk<T>(data: T): AckResponse<T> {
  return { ok: true, data };
}

export function ackError(
  code: ErrorCode | string,
  message: string,
): AckResponse<never> {
  return {
    ok: false,
    error: {
      code,
      message,
    },
  };
}
