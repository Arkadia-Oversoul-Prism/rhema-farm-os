/**
 * Canonical revision-metadata semantics for this product's deployment identity.
 *
 * Mirrors `Arkadia-Oversoul-Prism/Arkadia`, `kernel/revision_identity.py`, and the
 * Media OS implementation of the same contract (`arkadia.product.version/v1`), so
 * the platform and its products cannot disagree about what "absent" means. One
 * definition of absent / placeholder / invalid / genuine revision is stated here
 * and is consumed by `src/app/api/version/route.ts` and by any reconciliation
 * script that compares a deployed revision to a source revision.
 *
 * Deliberate boundaries, matching the platform's:
 *
 * - Only *revision* variables are inspected. Nothing reads or echoes the
 *   environment wholesale, so no credential, token or arbitrary configuration can
 *   leak through the probe.
 * - Reporting a revision is **necessary** evidence of source-to-runtime
 *   consistency. It is **not** proof that the application functions correctly and
 *   it is **not** product acceptance; acceptance remains human.
 * - Absence, placeholders, invalid values and disagreement between revision
 *   sources are reported explicitly and are never smoothed into a revision.
 *   `absent`/`placeholder`/`invalid` are all *unavailable evidence*: none may ever
 *   be scored as a match.
 *
 * Precedence is not authority. Several provider-injected variables are consulted
 * because the probe must report the truth wherever the process actually runs; the
 * presence of a variable here grants no deployment any canonical standing.
 */

/** Candidate environment variables, in precedence order. The first valid one wins. */
export const REVISION_ENV_VARS = [
  "RHEMA_FARM_OS_SOURCE_REVISION",
  "RENDER_GIT_COMMIT",
  "VERCEL_GIT_COMMIT_SHA",
  "GIT_COMMIT",
  "GIT_SHA",
  "SOURCE_VERSION"
] as const;

/**
 * The two sources whose disagreement is a diagnosable conflict rather than a
 * precedence decision. A baked build argument and a provider-injected commit
 * describe the same build; if both are valid and differ, one of them describes a
 * revision that was not built.
 */
export const CONFLICT_SOURCE_PAIR = ["RHEMA_FARM_OS_SOURCE_REVISION", "RENDER_GIT_COMMIT"] as const;

/** The single canonical "no usable revision metadata" value. */
export const ABSENT_REVISION = "unknown";

/**
 * Values that mean "no revision recorded", regardless of case or surrounding
 * whitespace. This set *is* the definition of absence: widening it is a contract
 * change, not a convenience.
 */
export const PLACEHOLDER_TOKENS: ReadonlySet<string> = new Set([
  "",
  "unknown",
  "none",
  "null",
  "nil",
  "n/a",
  "na",
  "not available",
  "notavailable",
  "unset",
  "undefined",
  "-",
  "--",
  "?",
  "tbd",
  "placeholder"
]);

/** Git abbreviations are 7..40 hexadecimal characters; a full object name is 40. */
const SHA_PATTERN = /^[0-9a-f]{7,40}$/;

export type RevisionClass = "revision" | "placeholder" | "invalid" | "absent";

/** Leading/trailing whitespace trimmed, internal runs collapsed, case folded. */
export function normalize(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.split(/\s+/).filter(Boolean).join(" ").toLowerCase();
}

/** True when `value` denotes absent metadata rather than a revision. */
export function isPlaceholder(value: unknown): boolean {
  return PLACEHOLDER_TOKENS.has(normalize(value));
}

/** True only for a genuine Git revision identifier (7-40 hexadecimal characters). */
export function isRevision(value: unknown): boolean {
  return SHA_PATTERN.test(normalize(value));
}

/**
 * Classify a raw revision candidate.
 *
 * `absent` means nothing was supplied, `placeholder` an explicitly documented
 * "no value" token, `invalid` something supplied that is not a Git identifier
 * (a tag, a branch name, a truncated or padded SHA), `revision` a usable value.
 */
export function classify(value: unknown): RevisionClass {
  const token = normalize(value);
  if (PLACEHOLDER_TOKENS.has(token)) return token === "" ? "absent" : "placeholder";
  return SHA_PATTERN.test(token) ? "revision" : "invalid";
}

/**
 * Human-readable reason a value is unusable, for operator diagnostics.
 *
 * Never echoes the raw value: an unusable value may be a misconfiguration, and
 * only its shape is needed to diagnose it.
 */
export function describe(value: unknown): string {
  switch (classify(value)) {
    case "revision":
      return "valid revision identifier";
    case "absent":
      return "absent (no value supplied)";
    case "placeholder":
      return "placeholder (explicitly no revision recorded)";
    default:
      return "invalid (not 7-40 hexadecimal characters)";
  }
}

export type RevisionSourceReport = {
  classification: RevisionClass;
  /** Populated only for a validated Git identifier, so a misconfiguration is never echoed. */
  value: string | null;
  description: string;
};

export type RevisionIdentity = {
  /** The normalized revision, or `ABSENT_REVISION`. */
  source_revision: string;
  /** The variable that supplied `source_revision`, or `null`. */
  revision_source: string | null;
  /** True only when two valid revision sources disagree. */
  revision_conflict: boolean;
  revision_sources: Record<string, RevisionSourceReport>;
  /** True only when a genuine revision was found. Absence is reported, never inferred. */
  metadata_present: boolean;
};

export type EnvReader = (name: string) => string | undefined;

function sourceReport(raw: string | undefined): RevisionSourceReport {
  const classification = classify(raw);
  return {
    classification,
    value: classification === "revision" ? normalize(raw) : null,
    description: describe(raw)
  };
}

/**
 * Resolve this process's revision identity from an explicit reader.
 *
 * `read` is injected rather than read from `process.env` directly so resolution is
 * a pure function of its input and can be exercised without mutating global state.
 */
export function resolveRevisionIdentity(read: EnvReader): RevisionIdentity {
  const sources: Record<string, RevisionSourceReport> = Object.fromEntries(
    CONFLICT_SOURCE_PAIR.map((name) => [name, sourceReport(read(name))])
  );

  let resolved: { revision: string; source: string } | null = null;
  for (const name of REVISION_ENV_VARS) {
    const report = sources[name] ?? sourceReport(read(name));
    if (report.classification === "revision" && report.value !== null) {
      resolved = { revision: report.value, source: name };
      break;
    }
  }

  const pairValues = CONFLICT_SOURCE_PAIR.map((name) => sources[name].value);
  const revisionConflict =
    pairValues.every((value) => value !== null) && new Set(pairValues).size > 1;

  return {
    source_revision: resolved?.revision ?? ABSENT_REVISION,
    revision_source: resolved?.source ?? null,
    revision_conflict: revisionConflict,
    revision_sources: sources,
    metadata_present: resolved !== null
  };
}
