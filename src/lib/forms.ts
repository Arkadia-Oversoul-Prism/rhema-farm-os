import { ApiError } from "./errors";

const TRUE_VALUES = new Set(["yes", "true", "on"]);
const FALSE_VALUES = new Set(["no", "false"]);

/**
 * Parses a checkbox or tri-state select into an explicit boolean. An empty or
 * absent value stays undefined ("not checked") and an unknown value is
 * rejected instead of being silently coerced to false.
 */
export function parseBooleanFlag(value: FormDataEntryValue | null | undefined): boolean | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== "string") throw new ApiError(400, "Choose a valid yes or no value.");
  const raw = value.trim().toLowerCase();
  if (raw === "") return undefined;
  if (TRUE_VALUES.has(raw)) return true;
  if (FALSE_VALUES.has(raw)) return false;
  throw new ApiError(400, "Choose a valid yes or no value.");
}
