export interface AuthenticatedUser {
  userId: string;
  email: string;
}

export interface SocketAuthenticatedUser extends AuthenticatedUser {
  socketId: string;
  deviceId: string;
}
