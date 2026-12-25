export const PRODUCTION_NEON_HOST: string;

export interface MigrationEnvironment {
  VERCEL_ENV?: string;
  MIGRATION_DATABASE_URL?: string;
}

export function shouldRunProductionMigrations(env?: MigrationEnvironment): boolean;

export function validateProductionMigrationUrl(rawUrl: string): URL;

export function main(env?: MigrationEnvironment): void;
