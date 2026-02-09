import { Model, Types } from 'mongoose';
import { UserDocument } from '../auth/schemas/user.schema';
import { StructuredLoggerService } from '../common/logging/structured-logger.service';
import { SocketAuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ConnectionRegistryService } from '../realtime/connection-registry.service';
import { PresenceService } from './presence.service';

describe('PresenceService', () => {
  let userModel: { updateOne: jest.Mock };
  let registry: {
    registerConnection: jest.Mock;
    unregisterConnection: jest.Mock;
  };
  let service: PresenceService;

  beforeEach(() => {
    userModel = {
      updateOne: jest.fn(),
    };
    registry = {
      registerConnection: jest.fn(),
      unregisterConnection: jest.fn(),
    };
    service = new PresenceService(
      userModel as unknown as Model<UserDocument>,
      registry as unknown as ConnectionRegistryService,
      new StructuredLoggerService(),
    );
  });

  it('does not persist lastSeenAt while user still has active sockets', async () => {
    const userId = new Types.ObjectId().toString();
    registry.unregisterConnection.mockResolvedValue({
      remainingConnections: 1,
    });

    const result = await service.unregisterConnection(userId, 'socket-a');

    expect(result.becameOffline).toBe(false);
    expect(userModel.updateOne).not.toHaveBeenCalled();
  });

  it('persists lastSeenAt when final socket disconnects', async () => {
    const userId = new Types.ObjectId().toString();
    registry.unregisterConnection.mockResolvedValue({
      remainingConnections: 0,
    });

    const result = await service.unregisterConnection(userId, 'socket-a');

    expect(result.becameOffline).toBe(true);
    expect(result.lastSeenAt).toBeInstanceOf(Date);
    expect(userModel.updateOne).toHaveBeenCalledTimes(1);
  });

  it('marks first connection as online transition', async () => {
    const user: SocketAuthenticatedUser = {
      userId: new Types.ObjectId().toString(),
      email: 'a@example.com',
      socketId: 'socket-a',
      deviceId: 'device-a',
    };
    registry.registerConnection.mockResolvedValue(true);

    const result = await service.registerConnection(user);

    expect(result.becameOnline).toBe(true);
  });
});
