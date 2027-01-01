/**
 * The directive's Farm OS domain list, as an executable contract.
 *
 * Each domain declares the evidence it requires. `measure()` decides the observed state from that
 * evidence, so a state is never a claim about prose: it is resolved from `prisma/schema.prisma`,
 * `src/app/api/**\/route.ts` and the test tree at test time.
 *
 * A missing declared model/route/test is how a gap is expressed. That makes the gap list mechanical:
 * a `PARTIAL` domain is one whose required evidence does not all resolve, and the unresolved items
 * are exactly what is absent.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export type DomainState = "PRESENT" | "PARTIAL" | "ABSENT";

const STATE_RANK: Record<DomainState, number> = { ABSENT: 0, PARTIAL: 1, PRESENT: 2 };

export type EvidenceSpec = {
  models: string[];
  routes: string[];
  tests: string[];
};

export type DomainClaim = {
  id: number;
  title: string;
  /** State measured at the base revision. A floor: improvement is allowed, regression is not. */
  state: DomainState;
  requires: EvidenceSpec;
  /** What a `PARTIAL`/`ABSENT` domain still lacks, in prose, for the programme register. */
  gap: string[];
};

export type Corpus = {
  models: Set<string>;
  routes: Set<string>;
  testExists: (path: string) => boolean;
};

export type Measurement = {
  measured: DomainState;
  resolved: EvidenceSpec;
  missing: EvidenceSpec;
  /** Total declared evidence items, and how many resolved. */
  declared: number;
  found: number;
};

const API_ROOT = join(process.cwd(), "src/app/api");

function routePaths(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name === "route.ts") {
      out.push(prefix);
    } else if (entry.isDirectory()) {
      out.push(...routePaths(join(dir, entry.name), prefix ? `${prefix}/${entry.name}` : entry.name));
    }
  }
  return out;
}

export function loadCorpus(): Corpus {
  const schema = readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8");
  const models = new Set([...schema.matchAll(/^model\s+(\w+)\s*\{/gm)].map((match) => match[1]));
  return {
    models,
    routes: new Set(routePaths(API_ROOT)),
    testExists: (path) => existsSync(join(process.cwd(), path))
  };
}

export function measure(claim: DomainClaim, corpus: Corpus): Measurement {
  const resolved: EvidenceSpec = { models: [], routes: [], tests: [] };
  const missing: EvidenceSpec = { models: [], routes: [], tests: [] };

  for (const model of claim.requires.models) (corpus.models.has(model) ? resolved : missing).models.push(model);
  for (const route of claim.requires.routes) (corpus.routes.has(route) ? resolved : missing).routes.push(route);
  for (const test of claim.requires.tests) (corpus.testExists(test) ? resolved : missing).tests.push(test);

  const declared = claim.requires.models.length + claim.requires.routes.length + claim.requires.tests.length;
  const found = resolved.models.length + resolved.routes.length + resolved.tests.length;

  const measured: DomainState = declared > 0 && found === declared ? "PRESENT" : found === 0 ? "ABSENT" : "PARTIAL";
  return { measured, resolved, missing, declared, found };
}

/** Violations of the domain contract. Empty means the declaration still describes the repository. */
export function findings(claims: DomainClaim[], corpus: Corpus): string[] {
  const problems: string[] = [];
  const seen = new Set<number>();

  for (const claim of claims) {
    if (seen.has(claim.id)) problems.push(`domain ${claim.id} is declared more than once`);
    seen.add(claim.id);

    const result = measure(claim, corpus);
    if (STATE_RANK[result.measured] < STATE_RANK[claim.state]) {
      problems.push(
        `domain ${claim.id} (${claim.title}) is declared ${claim.state} but measures ${result.measured}: ` +
          `evidence no longer resolves -> ${describe(result.missing)}`
      );
    }
    if (claim.state === "PRESENT" && claim.gap.length > 0) {
      problems.push(`domain ${claim.id} (${claim.title}) is PRESENT but still records a gap`);
    }
    if (claim.state !== "PRESENT" && claim.gap.length === 0) {
      problems.push(`domain ${claim.id} (${claim.title}) is ${claim.state} but records no gap`);
    }
    if (result.declared === 0) {
      problems.push(`domain ${claim.id} (${claim.title}) declares no evidence, so nothing can be measured`);
    }
  }
  return problems;
}

export function describe(spec: EvidenceSpec): string {
  const parts = [
    spec.models.length ? `models=${spec.models.join(",")}` : "",
    spec.routes.length ? `routes=${spec.routes.join(",")}` : "",
    spec.tests.length ? `tests=${spec.tests.join(",")}` : ""
  ].filter(Boolean);
  return parts.length ? parts.join(" ") : "none";
}

const E2E = "tests/e2e/workflows.test.mjs";

/**
 * The fifteen domains the directive requires of Farm OS, in its order.
 *
 * The declared state is the floor measured at `3fccbad`, re-derived from evidence at that
 * revision rather than carried forward: the facilities register (PR #11) had closed domain 2
 * while this table still declared it ABSENT with a gap nobody could action, domain 11
 * (production and harvest records) had no primary-source record at all, and domain 7
 * (inventory and stock) had no item register outside feed ingredients and assets.
 */
export const FARM_DOMAINS: DomainClaim[] = [
  {
    id: 1,
    title: "Farm organisation and divisions",
    state: "PRESENT",
    requires: {
      models: ["Organisation", "Division", "DivisionAccess"],
      routes: ["divisions", "users/access"],
      tests: ["tests/unit/permissions.test.ts"]
    },
    gap: []
  },
  {
    id: 2,
    title: "Land, facilities and infrastructure",
    state: "PRESENT",
    requires: {
      models: ["FacilityMaintenance"],
      routes: ["facilities"],
      tests: ["tests/atomicity/facilities.test.ts"]
    },
    gap: []
  },
  {
    id: 3,
    title: "Aquaculture",
    state: "PRESENT",
    requires: {
      models: ["AquacultureUnit", "AquacultureCycle", "AquacultureStockCohort", "AquacultureFeedingEvent"],
      routes: ["aquaculture/units", "aquaculture/cycles", "aquaculture/feeding"],
      tests: ["tests/unit/aquaculture-holdings.test.ts"]
    },
    gap: []
  },
  {
    id: 4,
    title: "Rabbitry",
    state: "PRESENT",
    requires: {
      models: ["Animal", "AnimalGroup", "Breed", "BreedingEvent", "Litter"],
      routes: ["breedings", "litters", "animals/groups"],
      tests: [E2E]
    },
    gap: []
  },
  {
    id: 5,
    title: "Canine operations",
    state: "PRESENT",
    requires: {
      models: ["Breed", "Litter", "AnimalCertificate"],
      routes: ["animals", "animals/[id]/certificates", "animals/[id]/certificates/[certificateId]/verify", "animals/[id]/canine-profile"],
      tests: [E2E, "tests/unit/canine-certificates.test.ts", "tests/atomicity/canine-certificates.test.ts"]
    },
    gap: []
  },
  {
    id: 6,
    title: "Feed mill",
    state: "PRESENT",
    requires: {
      models: ["Supplier", "Ingredient", "Recipe", "ProductionBatch", "QualityRecord", "FinishedGood"],
      routes: ["feed/ingredients", "feed/recipes", "feed/batches"],
      tests: [E2E]
    },
    gap: []
  },
  {
    id: 7,
    title: "Inventory and stock",
    state: "PRESENT",
    requires: {
      models: ["StockMovement", "Ingredient", "InventoryItem", "InventoryMovement"],
      routes: ["feed/stock-movements", "feed/ingredients/stock", "inventory"],
      tests: ["tests/atomicity/inventory.test.ts", "tests/unit/inventory-stock.test.ts"]
    },
    gap: []
  },
  {
    id: 8,
    title: "Procurement and suppliers",
    state: "PRESENT",
    requires: {
      models: ["Supplier", "PurchaseOrder"],
      routes: ["feed/suppliers", "procurement/purchase-orders"],
      tests: ["tests/atomicity/procurement.test.ts", "tests/unit/procurement-derivation.test.ts"]
    },
    gap: []
  },
  {
    id: 9,
    title: "Workforce and operational responsibilities",
    state: "PRESENT",
    requires: {
      models: [
        "User",
        "DivisionAccess",
        "Task",
        "Shift",
        "ShiftAssignment",
        "Competency",
        "WorkerCompetency",
        "TrainingRecord",
        "OperationalResponsibility"
      ],
      routes: ["tasks", "users", "shifts", "roster", "competencies", "training-records", "responsibilities"],
      tests: [
        "tests/unit/permissions.test.ts",
        "tests/unit/workforce-rules.test.ts",
        "tests/acceptance/workforce-authority.test.ts",
        "tests/atomicity/workforce.test.ts"
      ]
    },
    gap: []
  },
  {
    id: 10,
    title: "Finance and costing",
    state: "PRESENT",
    requires: {
      models: ["FinancialAccount", "FinancialCategory", "Transaction"],
      routes: ["finance/accounts", "finance/transactions", "finance/transactions/[id]/reverse"],
      tests: [E2E]
    },
    gap: []
  },
  {
    id: 11,
    title: "Production and harvest records",
    state: "PRESENT",
    requires: {
      models: ["AquacultureCycle", "HarvestRecord"],
      routes: ["aquaculture/cycles", "harvests"],
      tests: ["tests/atomicity/harvests.test.ts", "tests/unit/harvest-records.test.ts"]
    },
    gap: []
  },
  {
    id: 12,
    title: "Historical data and traceability",
    state: "PRESENT",
    requires: {
      models: ["HistoricalImportBatch", "HistoricalImportItem", "HistoricalReconstructionRecord"],
      routes: ["historical-import/batches", "archive/records"],
      tests: ["tests/atomicity/historical-import.test.ts", "tests/unit/historical-import-classification.test.ts"]
    },
    gap: []
  },
  {
    id: 13,
    title: "Reporting and forecasting",
    state: "PRESENT",
    requires: {
      models: ["DailyReport", "Forecast"],
      routes: ["daily-reports", "summary", "forecasts"],
      tests: [E2E, "tests/unit/forecast-rules.test.ts", "tests/atomicity/forecasts.test.ts"]
    },
    gap: []
  },
  {
    id: 14,
    title: "AI-assisted knowledge capture with human verification",
    state: "PRESENT",
    requires: {
      models: ["HistoricalImportItem", "AICaptureSuggestion", "AICaptureRun", "KnowledgeCapture"],
      routes: [
        "historical-import/batches/[id]/approve",
        "ai-capture/runs",
        "ai-capture/suggestions/[id]/review",
        "knowledge-captures"
      ],
      tests: [
        "tests/unit/historical-import-classification.test.ts",
        "tests/unit/ai-capture-proposal.test.ts",
        "tests/atomicity/ai-capture.test.ts"
      ]
    },
    gap: []
  },
  {
    id: 15,
    title: "Auditability and data provenance",
    state: "PRESENT",
    requires: {
      models: ["AuditEvent"],
      routes: ["audit"],
      tests: ["tests/unit/audit-coverage.test.ts", "tests/atomicity/audit.test.ts"]
    },
    gap: []
  }
];

export function tally(claims: DomainClaim[], corpus: Corpus): Record<DomainState, number> {
  const counts: Record<DomainState, number> = { PRESENT: 0, PARTIAL: 0, ABSENT: 0 };
  for (const claim of claims) counts[measure(claim, corpus).measured] += 1;
  return counts;
}
