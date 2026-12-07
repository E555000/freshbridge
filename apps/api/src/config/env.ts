import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(3000),
  APP_ORIGIN: z.string().default('http://localhost:5173'),
  PUBLIC_BASE_URL: z.string().default('http://localhost'),
  DATABASE_URL: z
    .string()
    .default('postgres://freshbridge:freshbridge_dev_password@localhost:5432/freshbridge'),

  JWT_ISSUER: z.string().default('http://localhost'),
  JWT_API_AUDIENCE: z.string().default('freshbridge-api'),
  JWT_MCP_AUDIENCE: z.string().default('freshbridge-mcp'),
  JWT_KEY_ID: z.string().default('key-2026-01'),
  JWT_PRIVATE_KEY_PATH: z.string().optional(),
  JWT_PUBLIC_KEY_PATH: z.string().optional(),
  JWT_PREVIOUS_KEY_ID: z.string().optional(),
  JWT_PREVIOUS_PUBLIC_KEY_PATH: z.string().optional(),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().max(600).default(600),

  REFRESH_TOKEN_IDLE_TTL_SECONDS: z.coerce.number().int().positive().default(1800),
  REFRESH_TOKEN_ABSOLUTE_TTL_SECONDS: z.coerce.number().int().positive().default(43200),
  REFRESH_COOKIE_NAME: z.string().optional(),
  CSRF_COOKIE_NAME: z.string().optional(),
  COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
});

export type ApiEnv = Omit<z.infer<typeof EnvSchema>, 'COOKIE_SECURE' | 'REFRESH_COOKIE_NAME' | 'CSRF_COOKIE_NAME'> & {
  COOKIE_SECURE: boolean;
  REFRESH_COOKIE_NAME: string;
  CSRF_COOKIE_NAME: string;
};

export function loadEnv(source: NodeJS.ProcessEnv = process.env): ApiEnv {
  const parsed = EnvSchema.parse(source);
  const cookieSecure = parsed.COOKIE_SECURE ?? parsed.NODE_ENV === 'production';
  const cookiePrefix = cookieSecure ? '__Host-fb.' : 'fb.';
  return {
    ...parsed,
    COOKIE_SECURE: cookieSecure,
    REFRESH_COOKIE_NAME: parsed.REFRESH_COOKIE_NAME || `${cookiePrefix}refresh`,
    CSRF_COOKIE_NAME: parsed.CSRF_COOKIE_NAME || `${cookiePrefix}csrf`,
  };
}
