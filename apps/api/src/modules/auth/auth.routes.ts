import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import type { Pool } from 'pg';
import { LoginRequestSchema, type AuthTokenResponse, type MeResponse } from '@freshbridge/contracts';
import type { ApiEnv } from '../../config/env.js';
import type { JwtConfig } from '../../infrastructure/jwt/tokens.js';
import { requireAuth, requireCsrfAndOrigin } from '../../middleware/auth.js';
import { AuthError, createAuthService } from './auth.service.js';

export function createAuthRouter(deps: {
  pool: Pool;
  env: ApiEnv;
  jwtConfig: JwtConfig;
}): Router {
  const router = Router();
  const authService = createAuthService(deps);

  const authRateLimit = rateLimit({
    windowMs: 60_000,
    max: deps.env.NODE_ENV === 'test' ? 1000 : 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
  });

  const setAuthCookies = (res: Response, refreshToken: string, csrfToken: string) => {
    res.cookie(deps.env.REFRESH_COOKIE_NAME, refreshToken, {
      httpOnly: true,
      secure: deps.env.COOKIE_SECURE,
      sameSite: 'lax',
      path: '/',
      maxAge: deps.env.REFRESH_TOKEN_ABSOLUTE_TTL_SECONDS * 1000,
    });
    res.cookie(deps.env.CSRF_COOKIE_NAME, csrfToken, {
      httpOnly: false,
      secure: deps.env.COOKIE_SECURE,
      sameSite: 'lax',
      path: '/',
      maxAge: deps.env.REFRESH_TOKEN_ABSOLUTE_TTL_SECONDS * 1000,
    });
  };

  const clearAuthCookies = (res: Response) => {
    res.clearCookie(deps.env.REFRESH_COOKIE_NAME, {
      httpOnly: true,
      secure: deps.env.COOKIE_SECURE,
      sameSite: 'lax',
      path: '/',
    });
    res.clearCookie(deps.env.CSRF_COOKIE_NAME, {
      httpOnly: false,
      secure: deps.env.COOKIE_SECURE,
      sameSite: 'lax',
      path: '/',
    });
  };

  router.post('/login', authRateLimit, async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const parsed = LoginRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid login payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    try {
      const result = await authService.login({
        email: parsed.data.email,
        password: parsed.data.password,
        userAgent: req.header('user-agent'),
      });

      setAuthCookies(res, result.refreshToken, result.csrfToken);

      const body: AuthTokenResponse = {
        accessToken: result.accessToken,
        tokenType: 'Bearer',
        expiresIn: result.expiresIn,
        csrfToken: result.csrfToken,
        user: result.user,
        activeOrganization: result.activeOrganization,
      };
      res.status(200).json(body);
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.status).json({
          error: { code: err.code, message: err.message, requestId },
        });
        return;
      }
      throw err;
    }
  });

  router.post(
    '/refresh',
    authRateLimit,
    requireCsrfAndOrigin(deps.env),
    async (req: Request, res: Response) => {
      const requestId = String(res.locals['requestId'] ?? 'unknown');
      const rawRefreshToken = req.cookies?.[deps.env.REFRESH_COOKIE_NAME] as string | undefined;

      if (!rawRefreshToken) {
        res.status(401).json({
          error: {
            code: 'MISSING_REFRESH_TOKEN',
            message: 'Refresh cookie is missing',
            requestId,
          },
        });
        return;
      }

      try {
        const result = await authService.refresh({ rawRefreshToken });
        setAuthCookies(res, result.refreshToken, result.csrfToken);

        const body: AuthTokenResponse = {
          accessToken: result.accessToken,
          tokenType: 'Bearer',
          expiresIn: result.expiresIn,
          csrfToken: result.csrfToken,
          user: result.user,
          activeOrganization: result.activeOrganization,
        };
        res.status(200).json(body);
      } catch (err) {
        if (err instanceof AuthError) {
          clearAuthCookies(res);
          res.status(err.status).json({
            error: { code: err.code, message: err.message, requestId },
          });
          return;
        }
        throw err;
      }
    },
  );

  router.post(
    '/logout',
    requireCsrfAndOrigin(deps.env),
    requireAuth(deps),
    async (req: Request, res: Response) => {
      const rawRefreshToken = req.cookies?.[deps.env.REFRESH_COOKIE_NAME] as string | undefined;
      await authService.logout({ rawRefreshToken });
      clearAuthCookies(res);
      res.status(204).send();
    },
  );

  router.get('/me', requireAuth(deps), (req: Request, res: Response) => {
    const auth = req.auth!;
    const body: MeResponse = {
      user: auth.user,
      activeOrganization: auth.activeOrganization,
      sessionId: auth.sessionId,
    };
    res.status(200).json(body);
  });

  return router;
}
