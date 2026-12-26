"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireActor } from "@/lib/session";
import { createHoldingsSnapshot, verifyHoldingsSnapshot } from "@/lib/services/aquaculture-holdings";

export async function createHoldingsSnapshotAction(formData: FormData) {
  const actor = await requireActor();
  let holdings: unknown;
  try {
    holdings = JSON.parse(String(formData.get("holdings") ?? "[]"));
  } catch {
    redirect("/operations/aquaculture/holdings?error=Invalid%20JSON%20in%20pond%20placements");
  }
  await createHoldingsSnapshot(actor, {
    divisionId: String(formData.get("divisionId") ?? ""),
    asOf: String(formData.get("asOf") ?? ""),
    source: {
      description: String(formData.get("sourceDescription") ?? ""),
      reportedBy: String(formData.get("reportedBy") ?? ""),
      reference: String(formData.get("sourceReference") ?? "")
    },
    holdings
  });
  revalidatePath("/operations/aquaculture/holdings");
  redirect("/operations/aquaculture/holdings?ok=Snapshot%20saved%20as%20UNVERIFIED");
}

export async function verifyHoldingsSnapshotAction(formData: FormData) {
  const actor = await requireActor();
  const snapshotId = String(formData.get("snapshotId") ?? "");
  await verifyHoldingsSnapshot(actor, snapshotId);
  revalidatePath("/operations/aquaculture/holdings");
  redirect("/operations/aquaculture/holdings?ok=Snapshot%20verified");
}
