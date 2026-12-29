/**
 * Production wiring for the Arkadia integration surface.
 *
 * Kept apart from `handler.ts` and `discovery.ts` so that the mapping rules and
 * the orchestration can be exercised without a database or a network, and so the
 * only place that reads configuration is this file plus `lib/env`-style access
 * below.
 */
import { createArkadiaClient } from "./client";
import type { DiscoveryDependencies } from "./discovery";
import { prismaFarmReadPort } from "./repository";

/**
 * The platform origin. Read at call time, not at module load, so a process that
 * starts before configuration exists is not permanently unconfigured.
 */
export function arkadiaPlatformBaseUrl(): string {
  return (process.env.ARKADIA_PLATFORM_BASE_URL ?? "").trim();
}

export function integrationDependencies(): DiscoveryDependencies {
  return {
    client: createArkadiaClient({ baseUrl: arkadiaPlatformBaseUrl() }),
    port: prismaFarmReadPort
  };
}
