import { plainToInstance } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
  validateSync,
} from 'class-validator';

class EnvironmentVariablesInput {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT?: number;

  @IsString()
  @IsNotEmpty()
  MONGO_URI!: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  REDIS_URL?: string;

  @IsString()
  @IsNotEmpty()
  JWT_SECRET!: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  JWT_EXPIRES_IN?: string;

  @IsOptional()
  @IsInt()
  @Min(1000)
  @Max(60000)
  TYPING_TTL_MS?: number;

  @IsOptional()
  @IsInt()
  @Min(5000)
  @Max(120000)
  PRESENCE_PING_INTERVAL_MS?: number;

  @IsOptional()
  @IsInt()
  @Min(10000)
  @Max(300000)
  PRESENCE_STALE_AFTER_MS?: number;

  @IsOptional()
  @IsBoolean()
  REDIS_ADAPTER_ENABLED?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  WS_TYPING_RATE_LIMIT_MAX?: number;

  @IsOptional()
  @IsInt()
  @Min(1000)
  @Max(120000)
  WS_TYPING_RATE_LIMIT_WINDOW_MS?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  WS_PRESENCE_RATE_LIMIT_MAX?: number;

  @IsOptional()
  @IsInt()
  @Min(1000)
  @Max(120000)
  WS_PRESENCE_RATE_LIMIT_WINDOW_MS?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  WS_MESSAGE_RATE_LIMIT_MAX?: number;

  @IsOptional()
  @IsInt()
  @Min(1000)
  @Max(120000)
  WS_MESSAGE_RATE_LIMIT_WINDOW_MS?: number;
}

export interface EnvironmentVariables {
  PORT: number;
  MONGO_URI: string;
  REDIS_URL?: string;
  JWT_SECRET: string;
  JWT_EXPIRES_IN: string;
  TYPING_TTL_MS: number;
  PRESENCE_PING_INTERVAL_MS: number;
  PRESENCE_STALE_AFTER_MS: number;
  REDIS_ADAPTER_ENABLED: boolean;
  WS_TYPING_RATE_LIMIT_MAX: number;
  WS_TYPING_RATE_LIMIT_WINDOW_MS: number;
  WS_PRESENCE_RATE_LIMIT_MAX: number;
  WS_PRESENCE_RATE_LIMIT_WINDOW_MS: number;
  WS_MESSAGE_RATE_LIMIT_MAX: number;
  WS_MESSAGE_RATE_LIMIT_WINDOW_MS: number;
}

const DEFAULT_PORT = 3000;
const DEFAULT_JWT_EXPIRES_IN = '1d';
const DEFAULT_TYPING_TTL_MS = 5_000;
const DEFAULT_PRESENCE_PING_INTERVAL_MS = 30_000;
const DEFAULT_PRESENCE_STALE_AFTER_MS = 90_000;
const DEFAULT_WS_TYPING_RATE_LIMIT_MAX = 20;
const DEFAULT_WS_TYPING_RATE_LIMIT_WINDOW_MS = 10_000;
const DEFAULT_WS_PRESENCE_RATE_LIMIT_MAX = 60;
const DEFAULT_WS_PRESENCE_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_WS_MESSAGE_RATE_LIMIT_MAX = 30;
const DEFAULT_WS_MESSAGE_RATE_LIMIT_WINDOW_MS = 10_000;

export function validateEnvironment(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const normalized = {
    ...config,
    PORT: toNumber(config.PORT, DEFAULT_PORT),
    TYPING_TTL_MS: toNumber(config.TYPING_TTL_MS, DEFAULT_TYPING_TTL_MS),
    PRESENCE_PING_INTERVAL_MS: toNumber(
      config.PRESENCE_PING_INTERVAL_MS,
      DEFAULT_PRESENCE_PING_INTERVAL_MS,
    ),
    PRESENCE_STALE_AFTER_MS: toNumber(
      config.PRESENCE_STALE_AFTER_MS,
      DEFAULT_PRESENCE_STALE_AFTER_MS,
    ),
    WS_TYPING_RATE_LIMIT_MAX: toNumber(
      config.WS_TYPING_RATE_LIMIT_MAX,
      DEFAULT_WS_TYPING_RATE_LIMIT_MAX,
    ),
    WS_TYPING_RATE_LIMIT_WINDOW_MS: toNumber(
      config.WS_TYPING_RATE_LIMIT_WINDOW_MS,
      DEFAULT_WS_TYPING_RATE_LIMIT_WINDOW_MS,
    ),
    WS_PRESENCE_RATE_LIMIT_MAX: toNumber(
      config.WS_PRESENCE_RATE_LIMIT_MAX,
      DEFAULT_WS_PRESENCE_RATE_LIMIT_MAX,
    ),
    WS_PRESENCE_RATE_LIMIT_WINDOW_MS: toNumber(
      config.WS_PRESENCE_RATE_LIMIT_WINDOW_MS,
      DEFAULT_WS_PRESENCE_RATE_LIMIT_WINDOW_MS,
    ),
    WS_MESSAGE_RATE_LIMIT_MAX: toNumber(
      config.WS_MESSAGE_RATE_LIMIT_MAX,
      DEFAULT_WS_MESSAGE_RATE_LIMIT_MAX,
    ),
    WS_MESSAGE_RATE_LIMIT_WINDOW_MS: toNumber(
      config.WS_MESSAGE_RATE_LIMIT_WINDOW_MS,
      DEFAULT_WS_MESSAGE_RATE_LIMIT_WINDOW_MS,
    ),
    JWT_EXPIRES_IN:
      (config.JWT_EXPIRES_IN as string | undefined) ?? DEFAULT_JWT_EXPIRES_IN,
    REDIS_ADAPTER_ENABLED: resolveRedisAdapterEnabled(config),
  };

  const validated = plainToInstance(EnvironmentVariablesInput, normalized, {
    enableImplicitConversion: true,
  });
  const errors = validateSync(validated, {
    skipMissingProperties: false,
  });

  if (errors.length > 0) {
    const message = errors
      .map(
        (error) =>
          `${error.property}: ${Object.values(error.constraints ?? {}).join(', ')}`,
      )
      .join('; ');
    throw new Error(`Invalid environment configuration: ${message}`);
  }

  return {
    PORT: normalized.PORT,
    MONGO_URI: validated.MONGO_URI,
    REDIS_URL: validated.REDIS_URL,
    JWT_SECRET: validated.JWT_SECRET,
    JWT_EXPIRES_IN: validated.JWT_EXPIRES_IN ?? DEFAULT_JWT_EXPIRES_IN,
    TYPING_TTL_MS: normalized.TYPING_TTL_MS,
    PRESENCE_PING_INTERVAL_MS: normalized.PRESENCE_PING_INTERVAL_MS,
    PRESENCE_STALE_AFTER_MS: normalized.PRESENCE_STALE_AFTER_MS,
    REDIS_ADAPTER_ENABLED: normalized.REDIS_ADAPTER_ENABLED,
    WS_TYPING_RATE_LIMIT_MAX: normalized.WS_TYPING_RATE_LIMIT_MAX,
    WS_TYPING_RATE_LIMIT_WINDOW_MS: normalized.WS_TYPING_RATE_LIMIT_WINDOW_MS,
    WS_PRESENCE_RATE_LIMIT_MAX: normalized.WS_PRESENCE_RATE_LIMIT_MAX,
    WS_PRESENCE_RATE_LIMIT_WINDOW_MS:
      normalized.WS_PRESENCE_RATE_LIMIT_WINDOW_MS,
    WS_MESSAGE_RATE_LIMIT_MAX: normalized.WS_MESSAGE_RATE_LIMIT_MAX,
    WS_MESSAGE_RATE_LIMIT_WINDOW_MS: normalized.WS_MESSAGE_RATE_LIMIT_WINDOW_MS,
  };
}

function toNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number.parseInt(value, 10);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return fallback;
}

function resolveRedisAdapterEnabled(config: Record<string, unknown>): boolean {
  if (typeof config.REDIS_ADAPTER_ENABLED === 'string') {
    return config.REDIS_ADAPTER_ENABLED.toLowerCase() === 'true';
  }
  return typeof config.REDIS_URL === 'string' && config.REDIS_URL.length > 0;
}
