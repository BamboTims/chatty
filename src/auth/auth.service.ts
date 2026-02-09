import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import bcrypt from 'bcrypt';
import { Model } from 'mongoose';
import { ChatError } from '../common/errors/chat-error';
import { ErrorCode } from '../common/errors/error-code.enum';
import { toObjectId } from '../common/ids/object-id.util';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { AuthenticatedUser } from './interfaces/authenticated-user.interface';
import { User, UserDocument } from './schemas/user.schema';
import { AuthTokenService } from './auth-token.service';

export interface PublicUser {
  id: string;
  email: string;
  name?: string;
  lastSeenAt?: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface AuthResponse {
  accessToken: string;
  user: PublicUser;
}

const PASSWORD_ROUNDS = 10;

@Injectable()
export class AuthService {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly tokenService: AuthTokenService,
  ) {}

  async register(payload: RegisterDto): Promise<AuthResponse> {
    const normalizedEmail = payload.email.toLowerCase();

    const existingUser = await this.userModel.exists({
      email: normalizedEmail,
    });
    if (existingUser) {
      throw new ChatError(ErrorCode.CONFLICT, 'Email already exists');
    }

    const passwordHash = await bcrypt.hash(payload.password, PASSWORD_ROUNDS);
    const user = await this.userModel.create({
      email: normalizedEmail,
      passwordHash,
      name: payload.name,
    });

    return this.toAuthResponse(user);
  }

  async login(payload: LoginDto): Promise<AuthResponse> {
    const normalizedEmail = payload.email.toLowerCase();
    const user = await this.userModel.findOne({ email: normalizedEmail });

    if (!user) {
      throw new ChatError(ErrorCode.UNAUTHORIZED, 'Invalid email or password');
    }

    const isPasswordMatch = await bcrypt.compare(
      payload.password,
      user.passwordHash,
    );
    if (!isPasswordMatch) {
      throw new ChatError(ErrorCode.UNAUTHORIZED, 'Invalid email or password');
    }

    return this.toAuthResponse(user);
  }

  async getMe(user: AuthenticatedUser): Promise<PublicUser> {
    const userDoc = await this.userModel.findById(
      toObjectId(user.userId, 'userId'),
    );
    if (!userDoc) {
      throw new ChatError(ErrorCode.NOT_FOUND, 'User not found');
    }

    return this.toPublicUser(userDoc);
  }

  async findById(userId: string): Promise<UserDocument | null> {
    return this.userModel.findById(toObjectId(userId, 'userId'));
  }

  private toAuthResponse(user: UserDocument): AuthResponse {
    return {
      accessToken: this.tokenService.sign({
        sub: user.id,
        email: user.email,
      }),
      user: this.toPublicUser(user),
    };
  }

  private toPublicUser(user: UserDocument): PublicUser {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      lastSeenAt: user.lastSeenAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }
}
