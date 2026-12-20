export type Role = "ADMIN" | "EXECUTIVE" | "OPERATIONS_MANAGER" | "MARKETING";

export type Actor = {
  id: string;
  name: string;
  role: Role;
  canAccessRecipes: boolean;
  canAccessFinance: boolean;
  /** Present for real sessions and AI principals; omitted only by narrow unit fixtures. */
  orgId?: string;
};

export type Capability =
  | "org:manage"
  | "user:manage"
  | "division:manage"
  | "ops:read"
  | "ops:write"
  | "sales:read"
  | "sales:write"
  | "finance:read"
  | "finance:write"
  | "asset:write"
  | "asset:verify"
  | "recipe:read"
  | "recipe:write"
  | "audit:read"
  | "reports:read:all";

const ROLE_CAPABILITIES: Record<Role, Capability[]> = {
  ADMIN: [
    "org:manage",
    "user:manage",
    "division:manage",
    "ops:read",
    "ops:write",
    "sales:read",
    "sales:write",
    "asset:write",
    "asset:verify",
    "audit:read",
    "reports:read:all"
  ],
  EXECUTIVE: [
    "ops:read",
    "sales:read",
    "asset:verify",
    "audit:read",
    "reports:read:all"
  ],
  OPERATIONS_MANAGER: ["ops:read", "ops:write", "sales:read", "sales:write", "asset:write"],
  MARKETING: ["ops:read", "sales:read", "sales:write"]
};

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: "Business Administrator",
  EXECUTIVE: "Executive",
  OPERATIONS_MANAGER: "Operations Manager",
  MARKETING: "Marketing & Customer Administration"
};

export function hasCapability(actor: Actor, capability: Capability): boolean {
  if (isReadOnly(actor) && (capability === "finance:write" || capability === "recipe:write")) {
    return false;
  }
  switch (capability) {
    case "recipe:read":
      return actor.role === "ADMIN" || actor.canAccessRecipes;
    case "recipe:write":
      return actor.role === "ADMIN" || actor.canAccessRecipes;
    case "finance:read":
      return actor.role === "ADMIN" || actor.role === "EXECUTIVE" || actor.canAccessFinance;
    case "finance:write":
      return actor.role === "ADMIN" || actor.canAccessFinance;
    default:
      return ROLE_CAPABILITIES[actor.role].includes(capability);
  }
}

export function isReadOnly(actor: Actor): boolean {
  return actor.role === "EXECUTIVE";
}
