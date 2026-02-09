import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import { ErrorCode } from '../../common/errors/error-code.enum';
import { AuthTokenService } from '../auth-token.service';
import type { SocketAuthenticatedUser } from '../interfaces/authenticated-user.interface';

interface SocketWithUser extends Socket {
  data: {
    user?: SocketAuthenticatedUser;
  } & Record<string, unknown>;
}

@Injectable()
export class WsJwtGuard implements CanActivate {
  constructor(private readonly authTokenService: AuthTokenService) {}

  canActivate(context: ExecutionContext): boolean {
    const client = context.switchToWs().getClient<SocketWithUser>();

    if (client?.data?.user) {
      return true;
    }

    const token = this.authTokenService.extractFromSocketHandshake(client);
    if (!token) {
      throw new WsException({
        code: ErrorCode.UNAUTHORIZED,
        message: 'Missing auth token',
      });
    }

    const payload = this.authTokenService.verify(token);
    const authData = client.handshake.auth as
      | Record<string, unknown>
      | undefined;
    const handshakeDeviceId = authData?.deviceId;
    const deviceId =
      typeof handshakeDeviceId === 'string' && handshakeDeviceId.length > 0
        ? handshakeDeviceId
        : client.id;

    const user: SocketAuthenticatedUser = {
      userId: payload.sub,
      email: payload.email,
      socketId: client.id,
      deviceId,
    };
    client.data.user = user;

    return true;
  }
}
