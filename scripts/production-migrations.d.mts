export const PRODUCTION_NEON_HOST: string;

export function shouldRunProductionMigrations(env?: NodeJS.ProcessEnv): boolean;

export function validateProductionMigrationUrl(rawUrl: string): URL;

export function main(env?: NodeJS.ProcessEnv): void;
