export const APP_NAME = 'FreshBridge';
export const API_VERSION = 'v1';

export const SECURITY_CONSTANTS = {
  JWT_ALGORITHM: 'RS256',
  JWT_API_AUDIENCE: 'freshbridge-api',
  JWT_MCP_AUDIENCE: 'freshbridge-mcp',
  ACCESS_TTL_SECONDS: 600,
  AGENT_TTL_SECONDS: 180,
  REFRESH_IDLE_TTL_SECONDS: 1800,
  REFRESH_ABSOLUTE_TTL_SECONDS: 43200,
  REFRESH_COOKIE_NAME: '__Host-fb.refresh',
} as const;
