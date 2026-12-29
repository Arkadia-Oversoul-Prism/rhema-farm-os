"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { signIn } from "@/auth";
import { ApiError } from "@/lib/errors";
import { requireActor } from "@/lib/session";
import * as org from "@/lib/services/organisation";
import * as reports from "@/lib/services/reports";
import * as animals from "@/lib/services/animals";
import * as aqua from "@/lib/services/aquaculture";
import * as feed from "@/lib/services/feed";
import * as sales from "@/lib/services/sales";
import * as finance from "@/lib/services/finance";
import * as assets from "@/lib/services/assets";
import * as historical from "@/lib/services/historical-import";
import * as facilities from "@/lib/services/facilities";
import { createMedia } from "@/lib/services/media";
import { parseBooleanFlag } from "@/lib/forms";

function text(form: FormData, key: string): string | undefined {
  const value = form.get(key);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function number(form: FormData, key: string): number | undefined {
  const value = text(form, key);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function flag(form: FormData, key: string): boolean | undefined {
  return parseBooleanFlag(form.get(key));
}

function message(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof ZodError) return error.issues[0]?.message ?? "Check the values you entered.";
  console.error("Form action failed:", error);
  return "The change could not be saved. Please try again.";
}

const SAFE_RETURN = /^\/(?:operations|sales|records|finance|archive)(?:\/|$)/;

/** Accepts a return path only inside the application's own record sections. */
function returnPath(formData: FormData, fallback: string): string {
  const raw = text(formData, "returnTo");
  if (raw && SAFE_RETURN.test(raw)) return raw;
  return fallback;
}

function isRedirect(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "digest" in error &&
    String((error as { digest?: string }).digest).startsWith("NEXT_REDIRECT")
  );
}

async function submit(path: string, work: () => Promise<unknown>): Promise<never> {
  try {
    await work();
  } catch (error) {
    if (isRedirect(error)) throw error;
    redirect(`${path}?error=${encodeURIComponent(message(error))}`);
  }
  revalidatePath(path);
  redirect(`${path}?ok=1`);
}

export async function loginAction(formData: FormData): Promise<void> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  try {
    await signIn("credentials", { email, password, redirectTo: "/" });
  } catch (error) {
    if (isRedirect(error)) throw error;
    redirect(`/login?error=${encodeURIComponent("Email or password is incorrect.")}`);
  }
}

// --- Organisation -----------------------------------------------------------

export async function addDivisionAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/admin", () =>
    org.createDivision(actor, {
      name: text(formData, "name"),
      code: text(formData, "code"),
      description: text(formData, "description")
    })
  );
}

export async function addLocationAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/admin", () =>
    org.createLocation(actor, {
      divisionId: text(formData, "divisionId"),
      name: text(formData, "name"),
      kind: text(formData, "kind")
    })
  );
}

export async function addUserAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/admin", () =>
    org.createUser(actor, {
      name: text(formData, "name"),
      email: text(formData, "email"),
      password: text(formData, "password"),
      role: text(formData, "role"),
      canAccessRecipes: flag(formData, "canAccessRecipes"),
      canAccessFinance: flag(formData, "canAccessFinance"),
      divisionIds: formData.getAll("divisionIds").filter((value): value is string => typeof value === "string")
    })
  );
}

export async function grantAccessAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/admin", () =>
    org.grantDivisionAccess(actor, {
      userId: text(formData, "userId"),
      divisionId: text(formData, "divisionId"),
      level: text(formData, "level")
    })
  );
}

// --- Daily operations -------------------------------------------------------

export async function submitDailyReportAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const path = "/operations/daily-report";
  return submit(path, async () => {
    const divisionId = text(formData, "divisionId");
    const file = formData.get("photo");
    const mediaIds: string[] = [];
    if (file instanceof File && file.size > 0) {
      const media = await createMedia(actor, file, divisionId ?? null);
      mediaIds.push(media.id);
    }
    await reports.createDailyReport(actor, {
      divisionId,
      locationId: text(formData, "locationId"),
      reportDate: text(formData, "reportDate"),
      workCompleted: text(formData, "workCompleted"),
      productionNotes: text(formData, "productionNotes"),
      births: number(formData, "births"),
      mortality: number(formData, "mortality"),
      healthIssues: text(formData, "healthIssues"),
      waterPowerIncidents: text(formData, "waterPowerIncidents"),
      ordersDeliveries: text(formData, "ordersDeliveries"),
      suppliesRequired: text(formData, "suppliesRequired"),
      outstandingProblems: text(formData, "outstandingProblems"),
      notes: text(formData, "notes"),
      mediaIds
    });
  });
}

export async function reviewReportAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/records", () => reports.reviewDailyReport(actor, text(formData, "id") ?? ""));
}

export async function addTaskAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/operations", () =>
    reports.createTask(actor, {
      divisionId: text(formData, "divisionId"),
      title: text(formData, "title"),
      description: text(formData, "description"),
      dueAt: text(formData, "dueAt")
    })
  );
}

export async function completeTaskAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/operations", () => reports.completeTask(actor, text(formData, "id") ?? ""));
}

// --- Animals ----------------------------------------------------------------

export async function addAnimalAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const path = text(formData, "returnTo") ?? "/operations";
  return submit(path, () =>
    animals.createAnimal(actor, {
      divisionId: text(formData, "divisionId"),
      locationId: text(formData, "locationId"),
      species: text(formData, "species"),
      tag: text(formData, "tag"),
      name: text(formData, "name"),
      breedName: text(formData, "breedName"),
      sex: text(formData, "sex"),
      dateOfBirth: text(formData, "dateOfBirth"),
      status: text(formData, "status"),
      isBreedingStock: flag(formData, "isBreedingStock"),
      forSale: flag(formData, "forSale"),
      price: number(formData, "price"),
      ownerType: text(formData, "ownerType"),
      ownerName: text(formData, "ownerName"),
      custodianName: text(formData, "custodianName"),
      sireId: text(formData, "sireId"),
      damId: text(formData, "damId"),
      notes: text(formData, "notes")
    })
  );
}

export async function addHealthAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const path = text(formData, "returnTo") ?? "/operations";
  return submit(path, () =>
    animals.recordHealthEvent(actor, text(formData, "animalId") ?? "", {
      type: text(formData, "type"),
      occurredAt: text(formData, "occurredAt") ?? new Date().toISOString(),
      description: text(formData, "description"),
      treatment: text(formData, "treatment"),
      vetName: text(formData, "vetName"),
      cost: number(formData, "cost")
    })
  );
}

export async function addBreedingAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const path = text(formData, "returnTo") ?? "/operations";
  return submit(path, () =>
    animals.createBreedingEvent(actor, {
      divisionId: text(formData, "divisionId"),
      species: text(formData, "species"),
      damId: text(formData, "damId"),
      sireId: text(formData, "sireId"),
      occurredAt: text(formData, "occurredAt"),
      method: text(formData, "method"),
      status: text(formData, "status"),
      expectedBirthAt: text(formData, "expectedBirthAt"),
      notes: text(formData, "notes")
    })
  );
}

export async function addLitterAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const path = text(formData, "returnTo") ?? "/operations";
  return submit(path, () =>
    animals.createLitter(actor, {
      divisionId: text(formData, "divisionId"),
      damId: text(formData, "damId"),
      sireId: text(formData, "sireId"),
      bornAt: text(formData, "bornAt"),
      totalBorn: number(formData, "totalBorn"),
      bornAlive: number(formData, "bornAlive"),
      stillborn: number(formData, "stillborn"),
      weaned: number(formData, "weaned"),
      notes: text(formData, "notes")
    })
  );
}

export async function addGroupAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const path = text(formData, "returnTo") ?? "/operations";
  return submit(path, () =>
    animals.createAnimalGroup(actor, {
      divisionId: text(formData, "divisionId"),
      species: text(formData, "species"),
      label: text(formData, "label"),
      count: number(formData, "count"),
      avgWeightKg: number(formData, "avgWeightKg"),
      availableForSale: flag(formData, "availableForSale"),
      pricePerUnit: number(formData, "pricePerUnit")
    })
  );
}

// --- Aquaculture ------------------------------------------------------------

export async function addUnitAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit(returnPath(formData, "/operations/aquaculture"), () =>
    aqua.createUnit(actor, {
      divisionId: text(formData, "divisionId"),
      name: text(formData, "name"),
      type: text(formData, "type"),
      capacity: number(formData, "capacity"),
      notes: text(formData, "notes")
    })
  );
}

export async function addCycleAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit(returnPath(formData, "/operations/aquaculture"), () =>
    aqua.createCycle(actor, {
      unitId: text(formData, "unitId"),
      name: text(formData, "name"),
      species: text(formData, "species"),
      startedAt: text(formData, "startedAt"),
      broodstockRef: text(formData, "broodstockRef"),
      targetQuantity: number(formData, "targetQuantity")
    })
  );
}

export async function addCohortAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit(returnPath(formData, "/operations/aquaculture"), () =>
    aqua.createCohort(actor, {
      cycleId: text(formData, "cycleId"),
      label: text(formData, "label"),
      quantity: number(formData, "quantity"),
      avgWeightG: number(formData, "avgWeightG"),
      stage: text(formData, "stage"),
      stockedAt: text(formData, "stockedAt")
    })
  );
}

export async function addObservationAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit(returnPath(formData, "/operations/aquaculture"), () =>
    aqua.recordObservation(actor, {
      unitId: text(formData, "unitId"),
      cycleId: text(formData, "cycleId"),
      cohortId: text(formData, "cohortId"),
      kind: text(formData, "kind"),
      observedAt: text(formData, "observedAt") ?? new Date().toISOString(),
      waterTempC: number(formData, "waterTempC"),
      ph: number(formData, "ph"),
      dissolvedOxygen: number(formData, "dissolvedOxygen"),
      pumpRunning: flag(formData, "pumpRunning"),
      powerAvailable: flag(formData, "powerAvailable"),
      notes: text(formData, "notes")
    })
  );
}

export async function addMortalityAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit(returnPath(formData, "/operations/aquaculture"), () =>
    aqua.recordMortality(actor, {
      cohortId: text(formData, "cohortId"),
      quantity: number(formData, "quantity"),
      occurredAt: text(formData, "occurredAt") ?? new Date().toISOString(),
      cause: text(formData, "cause")
    })
  );
}

export async function addIncidentAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit(returnPath(formData, "/operations/aquaculture"), () =>
    aqua.createIncident(actor, {
      unitId: text(formData, "unitId"),
      cycleId: text(formData, "cycleId"),
      cohortId: text(formData, "cohortId"),
      type: text(formData, "type"),
      startedAt: text(formData, "startedAt") ?? new Date().toISOString(),
      description: text(formData, "description")
    })
  );
}

export async function resolveIncidentAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit(returnPath(formData, "/operations/aquaculture"), () =>
    aqua.updateIncident(actor, text(formData, "id") ?? "", {
      status: text(formData, "status") ?? "RESOLVED",
      resolutionNotes: text(formData, "resolutionNotes")
    })
  );
}

export async function addIncidentEvidenceAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const file = formData.get("file");
  return submit(returnPath(formData, "/operations/aquaculture"), () =>
    aqua.recordIncidentEvidence(actor, text(formData, "id") ?? "", file instanceof File ? file : null)
  );
}

export async function addRecountAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit(returnPath(formData, "/operations/aquaculture"), () =>
    aqua.recordCohortRecount(actor, {
      unitId: text(formData, "unitId"),
      cycleId: text(formData, "cycleId"),
      cohortId: text(formData, "cohortId"),
      resultingQuantity: number(formData, "resultingQuantity"),
      method: text(formData, "method"),
      methodDetails: text(formData, "methodDetails"),
      reason: text(formData, "reason"),
      recountedAt: text(formData, "recountedAt") ?? new Date().toISOString(),
      expectedPreviousQuantity: number(formData, "expectedPreviousQuantity"),
      idempotencyKey: text(formData, "idempotencyKey")
    })
  );
}

export async function addInspectionAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit(returnPath(formData, "/operations/aquaculture"), () =>
    aqua.recordInspection(actor, {
      unitId: text(formData, "unitId"),
      cycleId: text(formData, "cycleId"),
      cohortId: text(formData, "cohortId"),
      inspectedAt: text(formData, "inspectedAt") ?? new Date().toISOString(),
      mortalityCount: number(formData, "mortalityCount"),
      notes: text(formData, "notes"),
      idempotencyKey: text(formData, "idempotencyKey")
    })
  );
}

export async function addFeedingAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit(returnPath(formData, "/operations/aquaculture"), () =>
    aqua.recordFeedingEvent(actor, {
      unitId: text(formData, "unitId"),
      cycleId: text(formData, "cycleId"),
      cohortId: text(formData, "cohortId"),
      fedAt: text(formData, "fedAt") ?? new Date().toISOString(),
      feedType: text(formData, "feedType"),
      quantity: number(formData, "quantity"),
      quantityUnit: text(formData, "quantityUnit"),
      status: text(formData, "status"),
      reason: text(formData, "reason"),
      notes: text(formData, "notes"),
      idempotencyKey: text(formData, "idempotencyKey")
    })
  );
}

export async function addTreatmentAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit(returnPath(formData, "/operations/aquaculture"), () =>
    aqua.recordTreatment(actor, {
      unitId: text(formData, "unitId"),
      cycleId: text(formData, "cycleId"),
      cohortId: text(formData, "cohortId"),
      incidentId: text(formData, "incidentId"),
      name: text(formData, "name"),
      activeIngredient: text(formData, "activeIngredient"),
      doseAmount: number(formData, "doseAmount"),
      doseUnit: text(formData, "doseUnit"),
      concentration: number(formData, "concentration"),
      concentrationUnit: text(formData, "concentrationUnit"),
      applicationMethod: text(formData, "applicationMethod"),
      startedAt: text(formData, "startedAt") ?? new Date().toISOString(),
      endedAt: text(formData, "endedAt"),
      withdrawalDays: number(formData, "withdrawalDays"),
      withdrawalUntil: text(formData, "withdrawalUntil"),
      reason: text(formData, "reason"),
      notes: text(formData, "notes"),
      idempotencyKey: text(formData, "idempotencyKey")
    })
  );
}

// --- Feed -------------------------------------------------------------------

export async function addIngredientAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/operations/feed", () =>
    feed.createIngredient(actor, {
      name: text(formData, "name"),
      unit: text(formData, "unit"),
      reorderLevel: number(formData, "reorderLevel")
    })
  );
}

export async function addStockAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/operations/feed", () =>
    feed.recordIngredientStock(actor, {
      ingredientId: text(formData, "ingredientId"),
      divisionId: text(formData, "divisionId"),
      kind: text(formData, "kind"),
      quantity: number(formData, "quantity"),
      notes: text(formData, "notes")
    })
  );
}

export async function addRecipeAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const ingredientIds = formData.getAll("ingredientId");
  const quantities = formData.getAll("quantity");
  const items = ingredientIds
    .map((ingredientId, index) => ({
      ingredientId: String(ingredientId),
      quantity: Number(quantities[index])
    }))
    .filter((item) => item.ingredientId && Number.isFinite(item.quantity) && item.quantity > 0);
  return submit("/operations/feed", () =>
    feed.createRecipe(actor, {
      name: text(formData, "name"),
      species: text(formData, "species"),
      notes: text(formData, "notes"),
      items
    })
  );
}

export async function addBatchAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const ingredientIds = formData.getAll("ingredientId");
  const quantities = formData.getAll("quantity");
  const items = ingredientIds
    .map((ingredientId, index) => ({
      ingredientId: String(ingredientId),
      quantity: Number(quantities[index])
    }))
    .filter((item) => item.ingredientId && Number.isFinite(item.quantity) && item.quantity > 0);
  return submit("/operations/feed", () =>
    feed.createBatch(actor, {
      divisionId: text(formData, "divisionId"),
      recipeId: text(formData, "recipeId"),
      notes: text(formData, "notes"),
      items
    })
  );
}

export async function completeBatchAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/operations/feed", () =>
    feed.completeBatch(actor, text(formData, "id") ?? "", {
      outputKg: number(formData, "outputKg"),
      bagCount: number(formData, "bagCount"),
      bagWeightKg: number(formData, "bagWeightKg"),
      qualityResult: text(formData, "qualityResult"),
      qualityNotes: text(formData, "qualityNotes")
    })
  );
}

// --- Sales ------------------------------------------------------------------

export async function addCustomerAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/sales", () =>
    sales.createCustomer(actor, {
      name: text(formData, "name"),
      phone: text(formData, "phone"),
      email: text(formData, "email"),
      address: text(formData, "address")
    })
  );
}

export async function addProductAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/sales", () =>
    sales.createProduct(actor, {
      divisionId: text(formData, "divisionId"),
      name: text(formData, "name"),
      category: text(formData, "category"),
      unit: text(formData, "unit"),
      price: number(formData, "price"),
      trackStock: flag(formData, "trackStock"),
      finishedGoodId: text(formData, "finishedGoodId")
    })
  );
}

export async function addOrderAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/sales", () =>
    sales.createOrder(actor, {
      customerId: text(formData, "customerId"),
      divisionId: text(formData, "divisionId"),
      status: text(formData, "status") ?? "ENQUIRY",
      notes: text(formData, "notes"),
      items: [
        {
          productId: text(formData, "productId"),
          animalId: text(formData, "animalId"),
          cohortId: text(formData, "cohortId"),
          quantity: number(formData, "quantity") ?? 1,
          unitPrice: number(formData, "unitPrice")
        }
      ]
    })
  );
}

export async function addPaymentAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const orderId = text(formData, "orderId") ?? "";
  return submit(`/sales/orders/${orderId}`, () =>
    sales.addPayment(actor, orderId, {
      amount: number(formData, "amount"),
      method: text(formData, "method"),
      reference: text(formData, "reference"),
      paidAt: text(formData, "paidAt")
    })
  );
}

export async function addDeliveryAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const orderId = text(formData, "orderId") ?? "";
  return submit(`/sales/orders/${orderId}`, () =>
    sales.recordDelivery(actor, orderId, {
      status: text(formData, "status"),
      recipient: text(formData, "recipient"),
      notes: text(formData, "notes")
    })
  );
}

export async function fulfilOrderAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const orderId = text(formData, "orderId") ?? "";
  return submit(`/sales/orders/${orderId}`, () => sales.fulfilOrder(actor, orderId));
}

export async function cancelOrderAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const orderId = text(formData, "orderId") ?? "";
  return submit(`/sales/orders/${orderId}`, () => sales.cancelOrder(actor, orderId));
}

// --- Finance ----------------------------------------------------------------

export async function addTransactionAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/finance", () =>
    finance.createTransaction(actor, {
      divisionId: text(formData, "divisionId"),
      type: text(formData, "type"),
      amount: number(formData, "amount"),
      occurredAt: text(formData, "occurredAt") ?? new Date().toISOString(),
      method: text(formData, "method"),
      categoryId: text(formData, "categoryId"),
      description: text(formData, "description")
    })
  );
}

export async function reviewTransactionAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/finance", () =>
    finance.reviewTransaction(actor, text(formData, "id") ?? "", {
      reviewStatus: text(formData, "reviewStatus"),
      note: text(formData, "note")
    })
  );
}

export async function reverseTransactionAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/finance", () =>
    finance.reverseTransaction(actor, text(formData, "id") ?? "", {
      reason: text(formData, "reason")
    })
  );
}

// --- Assets -----------------------------------------------------------------

export async function addAssetAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/records", () =>
    assets.createAsset(actor, {
      divisionId: text(formData, "divisionId"),
      name: text(formData, "name"),
      category: text(formData, "category"),
      identifier: text(formData, "identifier"),
      ownerType: text(formData, "ownerType"),
      ownerName: text(formData, "ownerName"),
      custodianName: text(formData, "custodianName"),
      useAuthority: text(formData, "useAuthority"),
      ownershipEvidence: text(formData, "ownershipEvidence"),
      notes: text(formData, "notes")
    })
  );
}

export async function verifyAssetAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  return submit("/records", () =>
    assets.verifyAsset(actor, text(formData, "id") ?? "", {
      verificationStatus: text(formData, "verificationStatus"),
      note: text(formData, "note")
    })
  );
}

// --- Historical reconstruction import ----------------------------------------

export async function previewHistoricalImportAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  try {
    const files = await historical.sourceFilesFromFormData(formData);
    const result = await historical.previewHistoricalImport(actor, {
      packageName: text(formData, "packageName") ?? "Recon.zip",
      files
    });
    revalidatePath("/admin/historical-import");
    revalidatePath("/operations/aquaculture");
    redirect(`/admin/historical-import?batch=${result.batch.id}&ok=${result.reused ? "reused" : "previewed"}`);
  } catch (error) {
    if (isRedirect(error)) throw error;
    redirect(`/admin/historical-import?error=${encodeURIComponent(message(error))}`);
  }
}

export async function approveHistoricalImportAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const batchId = text(formData, "batchId") ?? "";
  try {
    await historical.approveHistoricalImport(actor, batchId);
    revalidatePath("/admin/historical-import");
    redirect(`/admin/historical-import?batch=${batchId}&ok=approved`);
  } catch (error) {
    if (isRedirect(error)) throw error;
    redirect(`/admin/historical-import?batch=${batchId}&error=${encodeURIComponent(message(error))}`);
  }
}

export async function executeHistoricalImportAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const batchId = text(formData, "batchId") ?? "";
  try {
    const result = await historical.executeHistoricalImport(actor, batchId);
    revalidatePath("/admin/historical-import");
    revalidatePath("/operations/aquaculture");
    redirect(
      `/admin/historical-import?batch=${batchId}&ok=executed&accepted=${result.accepted}&skipped=${result.skipped}`
    );
  } catch (error) {
    if (isRedirect(error)) throw error;
    redirect(`/admin/historical-import?batch=${batchId}&error=${encodeURIComponent(message(error))}`);
  }
}

// --- Land and facilities ----------------------------------------------------

export async function addFacilityAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const divisionId = text(formData, "divisionId") ?? "";
  return submit("/operations/facilities", () =>
    facilities.createFacility(actor, divisionId, {
      name: text(formData, "name"),
      facilityType: text(formData, "facilityType"),
      parentId: text(formData, "parentId"),
      areaHectares: number(formData, "areaHectares"),
      nominalCapacity: number(formData, "nominalCapacity"),
      capacityUnit: text(formData, "capacityUnit"),
      notes: text(formData, "notes")
    })
  );
}

export async function updateFacilityAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const facilityId = text(formData, "facilityId") ?? "";
  const status = text(formData, "status");
  const parentId = text(formData, "parentId");
  return submit("/operations/facilities", () =>
    facilities.updateFacility(actor, facilityId, {
      status,
      parentId: parentId === undefined ? undefined : parentId,
      areaHectares: number(formData, "areaHectares"),
      nominalCapacity: number(formData, "nominalCapacity"),
      capacityUnit: text(formData, "capacityUnit")
    })
  );
}

export async function recordFacilityMaintenanceAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const facilityId = text(formData, "facilityId") ?? "";
  return submit("/operations/facilities", () =>
    facilities.recordFacilityMaintenance(actor, facilityId, {
      kind: text(formData, "kind"),
      performedAt: text(formData, "performedAt"),
      summary: text(formData, "summary"),
      sourceRef: text(formData, "sourceRef")
    })
  );
}

export async function decideFacilityMaintenanceAction(formData: FormData): Promise<never> {
  const actor = await requireActor();
  const facilityId = text(formData, "facilityId") ?? "";
  const maintenanceId = text(formData, "maintenanceId") ?? "";
  return submit("/operations/facilities", () =>
    facilities.decideFacilityMaintenance(actor, facilityId, maintenanceId, {
      verification: text(formData, "verification"),
      evidenceRef: text(formData, "evidenceRef")
    })
  );
}
