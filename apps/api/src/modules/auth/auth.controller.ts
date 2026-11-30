import { Body, Controller, Get, Header, Headers, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { parse } from 'cookie';
import type { CookieOptions, Request, Response } from 'express';
import { AccessGuard, CurrentUser } from './access.guard';
import { AuthService } from './auth.service';
import type { AuthUser } from './auth.store';

const cookieName = 'ticketflow_refresh';

function cookieOptions(secure: boolean): CookieOptions {
  return { httpOnly: true, secure, sameSite: 'lax', path: '/api/v1/auth' };
}

function readRefreshCookie(header: string | undefined) {
  const token = parse(header ?? '')[cookieName];
  return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : undefined;
}

@Controller('api/v1')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('auth/register')
  register(@Body() body: unknown) {
    return this.auth.register(body);
  }

  @Post('auth/login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async login(
    @Body() body: unknown, @Headers('origin') origin: string | undefined,
    @Req() request: Request, @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.auth.login(body, origin, request.ip ?? request.socket.remoteAddress ?? 'unknown');
    response.cookie(cookieName, result.refreshToken, { ...cookieOptions(result.secure), expires: result.expiresAt });
    return result.body;
  }

  @Post('auth/refresh')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async refresh(@Headers('cookie') cookie: string | undefined, @Headers('origin') origin: string | undefined, @Res({ passthrough: true }) response: Response) {
    const result = await this.auth.refresh(readRefreshCookie(cookie), origin);
    response.cookie(cookieName, result.refreshToken, { ...cookieOptions(result.secure), expires: result.expiresAt });
    return result.body;
  }

  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Headers('cookie') cookie: string | undefined, @Headers('origin') origin: string | undefined, @Res({ passthrough: true }) response: Response) {
    const secure = await this.auth.logout(readRefreshCookie(cookie), origin);
    response.clearCookie(cookieName, cookieOptions(secure));
  }

  @Get('me')
  @UseGuards(AccessGuard)
  @Header('Cache-Control', 'no-store')
  me(@CurrentUser() user: AuthUser) {
    return user;
  }
}
