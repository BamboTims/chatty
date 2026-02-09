import { Request } from 'express';

export interface RequestContext {
  requestId: string;
  startedAt: number;
}

export interface RequestWithContext extends Request {
  context?: RequestContext;
}
