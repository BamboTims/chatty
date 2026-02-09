import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { User, UserDocument } from '../auth/schemas/user.schema';
import { toObjectId } from '../common/ids/object-id.util';
import { StructuredLoggerService } from '../common/logging/structured-logger.service';
import { SocketAuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ConnectionRegistryService } from '../realtime/connection-registry.service';

export interface PresenceUpdatePayload {
  userId: string;
  status: 'online' | 'offline';
  lastSeenAt?: string;
}

export interface RegisterPresenceResult {
  becameOnline: boolean;
}

export interface UnregisterPresenceResult {
  becameOffline: boolean;
  lastSeenAt?: Date;
}

@Injectable()
export class PresenceService {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly connectionRegistry: ConnectionRegistryService,
    private readonly logger: StructuredLoggerService,
  ) {}

  async registerConnection(
    user: SocketAuthenticatedUser,
  ): Promise<RegisterPresenceResult> {
    const becameOnline = await this.connectionRegistry.registerConnection(user);

    this.logger.log('presence_connected', {
      userId: user.userId,
      socketId: user.socketId,
      becameOnline,
    });

    return { becameOnline };
  }

  async unregisterConnection(
    userId: string,
    socketId: string,
  ): Promise<UnregisterPresenceResult> {
    const result = await this.connectionRegistry.unregisterConnection(
      userId,
      socketId,
    );

    if (result.remainingConnections > 0) {
      return { becameOffline: false };
    }

    const lastSeenAt = new Date();
    await this.userModel.updateOne(
      { _id: toObjectId(userId, 'userId') },
      {
        $set: {
          lastSeenAt,
        },
      },
    );

    this.logger.log('presence_disconnected', {
      userId,
      socketId,
      becameOffline: true,
      lastSeenAt: lastSeenAt.toISOString(),
    });

    return {
      becameOffline: true,
      lastSeenAt,
    };
  }

  async recordPing(socketId: string): Promise<void> {
    await this.connectionRegistry.recordPing(socketId);
  }

  isOnline(userId: string): boolean {
    return this.connectionRegistry.isUserOnline(userId);
  }
}
