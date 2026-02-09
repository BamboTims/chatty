import { Injectable } from '@nestjs/common';
import type { Server } from 'socket.io';

@Injectable()
export class RealtimeEmitterService {
  private server?: Server;

  setServer(server: Server): void {
    this.server = server;
  }

  emitToRoom(room: string, event: string, payload: unknown): void {
    this.server?.to(room).emit(event, payload);
  }

  emitToAll(event: string, payload: unknown): void {
    this.server?.emit(event, payload);
  }
}
