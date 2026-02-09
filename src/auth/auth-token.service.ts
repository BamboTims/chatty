import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import jwt from 'jsonwebtoken';
import type { SignOptions } from 'jsonwebtoken';
import type { Socket } from 'socket.io';
import { EnvironmentVariables } from '../common/config/env.config';
import { ChatError } from '../common/errors/chat-error';
import { ErrorCode } from '../common/errors/error-code.enum';
import { JwtPayload } from './interfaces/jwt-payload.interface';

@Injectable()
export class AuthTokenService {
  constructor(
    private readonly configService: ConfigService<EnvironmentVariables, true>,
  ) {}

  sign(payload: JwtPayload): string {
    const secret = this.configService.getOrThrow('JWT_SECRET', { infer: true });
    const expiresIn = this.configService.getOrThrow('JWT_EXPIRES_IN', {
      infer: true,
    });

    const signOptions: SignOptions = {
      expiresIn: expiresIn as SignOptions['expiresIn'],
    };

    return jwt.sign(payload, secret, signOptions);
  }

  verify(token: string): JwtPayload {
    const secret = this.configService.getOrThrow('JWT_SECRET', { infer: true });

    try {
      const decoded = jwt.verify(token, secret) as JwtPayload;
      if (!decoded.sub || !decoded.email) {
        throw new Error('Invalid JWT payload');
      }
      return decoded;
    } catch {
      throw new ChatError(ErrorCode.UNAUTHORIZED, 'Invalid auth token');
    }
  }

  extractFromAuthorizationHeader(header?: string): string | undefined {
    if (!header) {
      return undefined;
    }

    const [scheme, token] = header.split(' ');
    if (!scheme || !token || scheme.toLowerCase() !== 'bearer') {
      return undefined;
    }

    return token;
  }

  extractFromSocketHandshake(client: Socket): string | undefined {
    const authData = client.handshake.auth as
      | Record<string, unknown>
      | undefined;
    const authToken = authData?.token;
    if (typeof authToken === 'string' && authToken.length > 0) {
      return authToken;
    }

    const authorization = client.handshake.headers.authorization;
    if (typeof authorization === 'string') {
      return this.extractFromAuthorizationHeader(authorization);
    }

    return undefined;
  }
}
