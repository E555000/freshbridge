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
  JWT_AGENT_TTL_SECONDS: z.coerce.number().int().positive().max(600).default(180),

  REFRESH_TOKEN_IDLE_TTL_SECONDS: z.coerce.number().int().positive().default(1800),
  REFRESH_TOKEN_ABSOLUTE_TTL_SECONDS: z.coerce.number().int().positive().default(43200),
  REFRESH_COOKIE_NAME: z.string().optional(),
  CSRF_COOKIE_NAME: z.string().optional(),
  COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),

  AWS_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default('freshbridge-dev-placeholder'),
  S3_OBJECT_PREFIX: z.string().default('freshbridge/'),
  S3_ENDPOINT: z.string().optional(),
  S3_FORCE_PATH_STYLE: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  S3_STORAGE_MODE: z.enum(['memory', 'aws']).default('memory'),
  MEDIA_MAX_BYTES: z.coerce.number().int().positive().default(5 * 1024 * 1024),
  S3_PRESIGN_TTL_SECONDS: z.coerce.number().int().positive().max(120).default(120),
  MCP_TOKEN_HASH_PEPPER: z.string().default('freshbridge-dev-mcp-pepper'),
  MCP_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(30 * 24 * 60 * 60),
  MCP_CONFIRMATION_TTL_SECONDS: z.coerce.number().int().positive().default(180),
  MCP_INTERNAL_URL: z.string().default('http://localhost:4000/mcp'),

  LLM_PROVIDER: z.enum(['mock', 'openai-compatible']).default('mock'),
  LLM_MODEL: z.string().default('mock-model'),
  LLM_API_KEY: z.string().optional(),
  LLM_BASE_URL: z.string().optional(),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
  AGENT_MAX_STEPS: z.coerce.number().int().positive().max(6).default(6),
});

export type ApiEnv = Omit<
  z.infer<typeof EnvSchema>,
  'COOKIE_SECURE' | 'REFRESH_COOKIE_NAME' | 'CSRF_COOKIE_NAME' | 'S3_FORCE_PATH_STYLE'
> & {
  COOKIE_SECURE: boolean;
  REFRESH_COOKIE_NAME: string;
  CSRF_COOKIE_NAME: string;
  S3_FORCE_PATH_STYLE: boolean;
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
    S3_FORCE_PATH_STYLE: parsed.S3_FORCE_PATH_STYLE ?? true,
  };
}
