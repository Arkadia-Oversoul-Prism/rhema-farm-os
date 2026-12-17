"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ApiError } from "@/lib/errors";
import { requireActor } from "@/lib/session";
import {
  cancelPendingOperation,
  confirmPendingOperation,
  grantAiAuthorization,
  revokeAiAuthorization,
  revokeOAuthGrant
} from "@/lib/services/ai";

function message(error: unknown): string {
  return error instanceof ApiError ? error.message : "The action could not be completed.";
}

export async function confirmAiOperationAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const id = String(formData.get("id") ?? "");
  const path = `/ai/pending/${encodeURIComponent(id)}`;
  try {
    await confirmPendingOperation(actor, id);
  } catch (error) {
    redirect(`${path}?error=${encodeURIComponent(message(error))}`);
  }
  revalidatePath(path);
  redirect(`${path}?ok=confirmed`);
}

export async function cancelAiOperationAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const id = String(formData.get("id") ?? "");
  const path = `/ai/pending/${encodeURIComponent(id)}`;
  try {
    await cancelPendingOperation(actor, id);
  } catch (error) {
    redirect(`${path}?error=${encodeURIComponent(message(error))}`);
  }
  revalidatePath(path);
  redirect(`${path}?ok=cancelled`);
}

export async function revokeAiConnectionAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const grantId = String(formData.get("grantId") ?? "");
  try {
    await revokeOAuthGrant(actor, grantId);
  } catch (error) {
    redirect(`/admin/ai?error=${encodeURIComponent(message(error))}`);
  }
  revalidatePath("/admin/ai");
  redirect("/admin/ai?ok=connection-revoked");
}

export async function grantAiAccessAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const userId = String(formData.get("userId") ?? "");
  const write = formData.get("write") === "on";
  try {
    await grantAiAuthorization(actor, {
      userId,
      scopes: write ? ["ai:data:read", "ai:data:write"] : ["ai:data:read"],
      note: String(formData.get("note") ?? "") || undefined
    });
  } catch (error) {
    redirect(`/admin/ai?error=${encodeURIComponent(message(error))}`);
  }
  revalidatePath("/admin/ai");
  redirect("/admin/ai?ok=granted");
}

export async function revokeAiAccessAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const userId = String(formData.get("userId") ?? "");
  try {
    await revokeAiAuthorization(actor, {
      userId,
      revokeConnections: formData.get("revokeConnections") === "on"
    });
  } catch (error) {
    redirect(`/admin/ai?error=${encodeURIComponent(message(error))}`);
  }
  revalidatePath("/admin/ai");
  redirect("/admin/ai?ok=revoked");
}
