import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../auth/schemas/user.schema';
import { ConnectionRegistryService } from '../realtime/connection-registry.service';
import { PresenceService } from './presence.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      {
        name: User.name,
        schema: UserSchema,
      },
    ]),
  ],
  providers: [ConnectionRegistryService, PresenceService],
  exports: [ConnectionRegistryService, PresenceService],
})
export class PresenceModule {}
