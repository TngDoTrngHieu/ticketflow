import {
  applyDecorators,
  createParamDecorator,
  Injectable,
  SetMetadata,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AuthProblem } from './auth-problem';
import { AuthService } from './auth.service';
import type { AuthUser } from './auth.store';

const requiredRolesKey = Symbol('requiredRoles');
type UserRole = AuthUser['role'];
type AuthenticatedRequest = Request & { authUser?: AuthUser };

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = await this.auth.authenticate(request.headers.authorization);
    const roles = this.reflector.getAllAndOverride<readonly UserRole[]>(requiredRolesKey, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (roles && !roles.includes(user.role)) {
      throw new AuthProblem(403, 'FORBIDDEN', 'Role is not allowed');
    }
    request.authUser = user;
    return true;
  }
}

export function RequireRoles(...roles: [UserRole, ...UserRole[]]) {
  return applyDecorators(SetMetadata(requiredRolesKey, roles), UseGuards(AccessGuard));
}

export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext): AuthUser => {
  const { authUser } = context.switchToHttp().getRequest<AuthenticatedRequest>();
  if (!authUser) throw new AuthProblem(401, 'UNAUTHENTICATED', 'Authentication required');
  return authUser;
});
