import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "./db";
import { ApiError } from "./errors";
import { hasCapability, type Actor, type Capability } from "./permissions";

export async function currentActor(): Promise<Actor | null> {
  const session = await auth();
  const id = session?.user?.id;
  if (!id) return null;

  const user = await prisma.user.findUnique({ where: { id } });
  if (!user || !user.isActive) return null;

  return {
    id: user.id,
    name: user.name,
    role: user.role,
    canAccessRecipes: user.canAccessRecipes,
    canAccessFinance: user.canAccessFinance,
    orgId: user.orgId
  };
}

export async function requireActor(): Promise<Actor> {
  const actor = await currentActor();
  if (!actor) throw new ApiError(401, "Sign in is required.");
  return actor;
}

export async function requireCapability(capability: Capability): Promise<Actor> {
  const actor = await requireActor();
  if (!hasCapability(actor, capability)) {
    throw new ApiError(403, "You are not allowed to perform this action.");
  }
  return actor;
}

/** For pages: unauthenticated visitors go to the sign-in screen. */
export async function requirePageActor(capability?: Capability): Promise<Actor> {
  const actor = await currentActor();
  if (!actor) redirect("/login");
  if (capability && !hasCapability(actor, capability)) redirect("/");
  return actor;
}
