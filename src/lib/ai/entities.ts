import { prisma } from "../db";
import { ApiError } from "../errors";
import { actorOrgId, assertDivisionAccess, hasOrgWideAccess, userCanAccessDivision, visibleDivisionIds } from "../access";
import type { Actor, Capability } from "../permissions";
import * as animals from "../services/animals";
import * as aquaculture from "../services/aquaculture";
import * as assets from "../services/assets";
import * as feed from "../services/feed";
import * as finance from "../services/finance";
import * as organisation from "../services/organisation";
import * as reports from "../services/reports";
import * as sales from "../services/sales";
import { requireFound } from "../services/common";

export type EntityDefinition = {
  name: string;
  label: string;
  readCapability: Capability;
  writeCapability?: Capability;
  consequential?: boolean;
  divisionBound: boolean;
  list: (actor: Actor, filter: Record<string, unknown>) => Promise<unknown>;
  get?: (actor: Actor, id: string) => Promise<unknown>;
  create?: (actor: Actor, values: unknown) => Promise<unknown>;
  update?: (actor: Actor, id: string, values: unknown) => Promise<unknown>;
  naturalKey?: string[];
  importable?: boolean;
};

function filterValue(filter: Record<string, unknown>, key: string): string | undefined {
  const value = filter[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

async function scopedDivision(actor: Actor, divisionId: string | null | undefined, level: "READ" | "WRITE" = "READ") {
  if (divisionId) await assertDivisionAccess(actor, divisionId, level);
}

async function getTask(actor: Actor, id: string) {
  const task = requireFound(await prisma.task.findUnique({ where: { id }, include: { division: true } }), "Task not found.");
  await scopedDivision(actor, task.divisionId);
  if (task.assignedToId && !(await userCanAccessDivision(task.assignedToId, task.divisionId, "WRITE"))) {
    return { ...task, assignedToId: null };
  }
  return task;
}

async function getDailyReport(actor: Actor, id: string) {
  const orgId = await actorOrgId(actor);
  const report = requireFound(
    await prisma.dailyReport.findFirst({
      where: { id, division: { orgId } },
      include: {
        division: true,
        author: { select: { id: true, name: true, orgId: true } },
        media: { where: { orgId } }
      }
    }),
    "Report not found."
  );
  await scopedDivision(actor, report.divisionId);
  const ids = await visibleDivisionIds(actor);
  let locationVisible = true;
  if (report.locationId) {
    const location = await prisma.location.findFirst({
      where: { id: report.locationId, division: { orgId } },
      select: { divisionId: true }
    });
    locationVisible = Boolean(location && (ids === null || ids.includes(location.divisionId)));
  }
  const authorVisible = report.author.orgId === orgId;
  return {
    ...report,
    locationId: locationVisible ? report.locationId : null,
    authorId: authorVisible ? report.authorId : null,
    author: authorVisible ? { id: report.author.id, name: report.author.name } : null,
    media: hasOrgWideAccess(actor)
      ? report.media
      : report.media.filter((item) => !item.divisionId || (ids ?? []).includes(item.divisionId))
  };
}

async function getIngredient(actor: Actor, id: string) {
  const orgId = await actorOrgId(actor);
  const ingredient = requireFound(
    await prisma.ingredient.findFirst({ where: { id, orgId }, include: { supplier: true } }),
    "Ingredient not found."
  );
  const supplierVisible = Boolean(ingredient.supplier && ingredient.supplier.orgId === orgId);
  if (actor.role !== "ADMIN" && actor.role !== "EXECUTIVE") {
    const ids = await visibleDivisionIds(actor);
    const access = await prisma.stockMovement.findFirst({
      where: {
        ingredientId: id,
        orgId,
        OR: [
          { divisionId: { in: ids ?? [] } },
          { divisionId: null, finishedGoodId: null },
          { divisionId: null, finishedGood: { divisionId: { in: ids ?? [] } } }
        ]
      },
      select: { id: true }
    });
    if (!access) {
      const movements = await prisma.stockMovement.count({ where: { ingredientId: id, orgId } });
      if (movements > 0) throw new ApiError(403, "You do not have access to this ingredient.");
    }
  }
  return {
    ...ingredient,
    supplierId: supplierVisible ? ingredient.supplierId : null,
    supplier: supplierVisible ? ingredient.supplier : null
  };
}

async function getCustomer(actor: Actor, id: string) {
  return requireFound(
    await prisma.customer.findFirst({ where: { id, orgId: await actorOrgId(actor) } }),
    "Customer not found."
  );
}

async function getProduct(actor: Actor, id: string) {
  const product = requireFound(
    await prisma.product.findFirst({
      where: { id, orgId: await actorOrgId(actor) },
      include: { division: true, finishedGood: { select: { divisionId: true } } }
    }),
    "Product not found."
  );
  await scopedDivision(actor, product.divisionId);
  await scopedDivision(actor, product.finishedGood?.divisionId);
  return product;
}

async function getSupplier(actor: Actor, id: string) {
  return requireFound(
    await prisma.supplier.findFirst({ where: { id, orgId: await actorOrgId(actor) } }),
    "Supplier not found."
  );
}

async function getAquaUnit(actor: Actor, id: string) {
  const unit = requireFound(
    await prisma.aquacultureUnit.findUnique({ where: { id }, include: { division: true, cycles: true, incidents: true } }),
    "Unit not found."
  );
  await scopedDivision(actor, unit.divisionId);
  const visibleLocations = await aquaculture.visibleLocationIds(actor, unit.locationId ? [unit.locationId] : []);
  const cycles = await aquaculture.cycleUnitMap(
    unit.incidents.map((incident) => incident.cycleId).filter((cycleId): cycleId is string => Boolean(cycleId))
  );
  return {
    ...unit,
    locationId: unit.locationId && visibleLocations.has(unit.locationId) ? unit.locationId : null,
    incidents: unit.incidents.map((incident) => ({
      ...incident,
      cycleId: incident.cycleId && cycles.get(incident.cycleId) === unit.id ? incident.cycleId : null
    }))
  };
}

async function getAquaCycle(actor: Actor, id: string) {
  const cycle = requireFound(
    await prisma.aquacultureCycle.findUnique({ where: { id }, include: { unit: true, cohorts: true } }),
    "Cycle not found."
  );
  await scopedDivision(actor, cycle.unit.divisionId);
  const visibleLocations = await aquaculture.visibleLocationIds(actor, cycle.unit.locationId ? [cycle.unit.locationId] : []);
  return {
    ...cycle,
    unit: {
      ...cycle.unit,
      locationId: cycle.unit.locationId && visibleLocations.has(cycle.unit.locationId) ? cycle.unit.locationId : null
    }
  };
}

async function getAquaIncident(actor: Actor, id: string) {
  const incident = requireFound(
    await prisma.aquacultureIncident.findUnique({ where: { id }, include: { unit: true, cycle: true } }),
    "Incident not found."
  );
  await scopedDivision(actor, incident.unit.divisionId);
  const visibleLocations = await aquaculture.visibleLocationIds(actor, incident.unit.locationId ? [incident.unit.locationId] : []);
  const cycleVisible = Boolean(incident.cycle && incident.cycle.unitId === incident.unitId);
  return {
    ...incident,
    cycleId: cycleVisible ? incident.cycleId : null,
    cycle: cycleVisible ? incident.cycle : null,
    unit: {
      ...incident.unit,
      locationId: incident.unit.locationId && visibleLocations.has(incident.unit.locationId) ? incident.unit.locationId : null
    }
  };
}

async function getObservation(actor: Actor, id: string) {
  const observation = requireFound(
    await prisma.aquacultureObservation.findUnique({ where: { id }, include: { unit: true } }),
    "Observation not found."
  );
  await scopedDivision(actor, observation.unit.divisionId);
  const visibleLocations = await aquaculture.visibleLocationIds(actor, observation.unit.locationId ? [observation.unit.locationId] : []);
  const cycles = await aquaculture.cycleUnitMap(observation.cycleId ? [observation.cycleId] : []);
  const cohorts = await aquaculture.cohortUnitMap(observation.cohortId ? [observation.cohortId] : []);
  const cycleVisible = Boolean(observation.cycleId && cycles.get(observation.cycleId) === observation.unitId);
  const cohortVisible = Boolean(observation.cohortId && cohorts.get(observation.cohortId) === observation.unitId);
  return {
    ...observation,
    cycleId: cycleVisible ? observation.cycleId : null,
    cohortId: cohortVisible ? observation.cohortId : null,
    unit: {
      ...observation.unit,
      locationId: observation.unit.locationId && visibleLocations.has(observation.unit.locationId) ? observation.unit.locationId : null
    }
  };
}

async function getAsset(actor: Actor, id: string) {
  const asset = requireFound(
    await prisma.asset.findFirst({
      where: { id, orgId: await actorOrgId(actor) },
      include: { division: true, location: true, agreements: true }
    }),
    "Asset not found."
  );
  await scopedDivision(actor, asset.divisionId);
  await scopedDivision(actor, asset.location?.divisionId);
  return asset;
}

async function getBatch(actor: Actor, id: string) {
  const batch = requireFound(
    await prisma.productionBatch.findUnique({
      where: { id },
      include: { division: true, recipe: true, items: { include: { ingredient: true } }, qualityRecords: true }
    }),
    "Batch not found."
  );
  await scopedDivision(actor, batch.divisionId);
  const orgId = await actorOrgId(actor);
  if (batch.recipe?.orgId && batch.recipe.orgId !== orgId) throw new ApiError(404, "Batch not found.");
  if (batch.items.some((item) => item.ingredient.orgId !== orgId)) throw new ApiError(404, "Batch not found.");
  return batch;
}

async function getFinishedGood(actor: Actor, id: string) {
  const orgId = await actorOrgId(actor);
  const ids = await visibleDivisionIds(actor);
  const movementWhere = hasOrgWideAccess(actor)
    ? { orgId }
    : { orgId, OR: [{ divisionId: { in: ids ?? [] } }, { divisionId: null }] };
  const good = requireFound(
    await prisma.finishedGood.findFirst({
      where: { id, orgId },
      include: {
        movements: { where: movementWhere },
        product: { select: { orgId: true, divisionId: true } }
      }
    }),
    "Finished good not found."
  );
  if (good.divisionId === null && !hasOrgWideAccess(actor)) {
    throw new ApiError(404, "Finished good not found.");
  }
  await scopedDivision(actor, good.divisionId);
  const productVisible = Boolean(
    good.product &&
      good.product.orgId === orgId &&
      (!good.product.divisionId || ids === null || ids.includes(good.product.divisionId))
  );
  const { product, ...base } = good;
  return { ...base, productId: productVisible ? good.productId : null };
}

async function getFinanceTransaction(actor: Actor, id: string) {
  const orgId = await actorOrgId(actor);
  const transaction = requireFound(
    await prisma.transaction.findFirst({
      where: { id, orgId },
      include: {
        division: true,
        category: true,
        account: true,
        recordedBy: { select: { id: true, name: true, orgId: true } },
        customer: { select: { orgId: true } },
        supplier: { select: { orgId: true } },
        order: { select: { divisionId: true, division: { select: { orgId: true } } } },
        reverses: { select: { orgId: true, divisionId: true } }
      }
    }),
    "Transaction not found."
  );
  if (transaction.divisionId === null && !hasOrgWideAccess(actor)) {
    throw new ApiError(404, "Transaction not found.");
  }
  await scopedDivision(actor, transaction.divisionId);
  const ids = await visibleDivisionIds(actor);
  const links = finance.transactionLinkVisibility(actor, orgId, ids, transaction);
  const recorderVisible = Boolean(transaction.recordedBy && transaction.recordedBy.orgId === orgId);
  const { customer, supplier, order, reverses, ...base } = transaction;
  return {
    ...base,
    customerId: links.customerVisible ? transaction.customerId : null,
    supplierId: links.supplierVisible ? transaction.supplierId : null,
    orderId: links.orderVisible ? transaction.orderId : null,
    reversesTransactionId: links.reversalVisible ? transaction.reversesTransactionId : null,
    recordedById: recorderVisible ? transaction.recordedById : null,
    recordedBy: recorderVisible && transaction.recordedBy ? { id: transaction.recordedBy.id, name: transaction.recordedBy.name } : null
  };
}

async function getRecipe(actor: Actor, id: string) {
  const orgId = await actorOrgId(actor);
  const recipe = requireFound(
    await prisma.recipe.findFirst({
      where: { id, orgId },
      include: { items: { include: { ingredient: true } } }
    }),
    "Recipe not found."
  );
  if (recipe.items.some((item) => item.ingredient.orgId !== orgId)) throw new ApiError(404, "Recipe not found.");
  return recipe;
}

async function getDivision(actor: Actor, id: string) {
  const division = requireFound(await prisma.division.findUnique({ where: { id } }), "Division not found.");
  await scopedDivision(actor, division.id);
  return division;
}

async function getLocation(actor: Actor, id: string) {
  const location = requireFound(await prisma.location.findUnique({ where: { id }, include: { division: true } }), "Location not found.");
  await scopedDivision(actor, location.divisionId);
  return location;
}

async function listObservations(actor: Actor, filter: Record<string, unknown>) {
  const unitId = filterValue(filter, "unitId");
  if (unitId) {
    const unit = requireFound(await prisma.aquacultureUnit.findUnique({ where: { id: unitId } }), "Unit not found.");
    await scopedDivision(actor, unit.divisionId);
    const observations = await prisma.aquacultureObservation.findMany({
      where: { unitId },
      orderBy: { observedAt: "desc" },
      take: 200
    });
    const cycles = await aquaculture.cycleUnitMap(
      observations.map((observation) => observation.cycleId).filter((cycleId): cycleId is string => Boolean(cycleId))
    );
    const cohorts = await aquaculture.cohortUnitMap(
      observations.map((observation) => observation.cohortId).filter((cohortId): cohortId is string => Boolean(cohortId))
    );
    return observations.map((observation) => ({
      ...observation,
      cycleId: observation.cycleId && cycles.get(observation.cycleId) === observation.unitId ? observation.cycleId : null,
      cohortId: observation.cohortId && cohorts.get(observation.cohortId) === observation.unitId ? observation.cohortId : null
    }));
  }
  const ids = await visibleDivisionIds(actor);
  const observations = await prisma.aquacultureObservation.findMany({
    where: ids === null ? {} : { unit: { divisionId: { in: ids } } },
    orderBy: { observedAt: "desc" },
    take: 200
  });
  const cycles = await aquaculture.cycleUnitMap(
    observations.map((observation) => observation.cycleId).filter((cycleId): cycleId is string => Boolean(cycleId))
  );
  const cohorts = await aquaculture.cohortUnitMap(
    observations.map((observation) => observation.cohortId).filter((cohortId): cohortId is string => Boolean(cohortId))
  );
  return observations.map((observation) => ({
    ...observation,
    cycleId: observation.cycleId && cycles.get(observation.cycleId) === observation.unitId ? observation.cycleId : null,
    cohortId: observation.cohortId && cohorts.get(observation.cohortId) === observation.unitId ? observation.cohortId : null
  }));
}

async function listAudit(actor: Actor, filter: Record<string, unknown>) {
  const limit = Math.min(Number(filter.limit ?? 100) || 100, 500);
  const entityType = filterValue(filter, "entityType");
  const entityId = filterValue(filter, "entityId");
  const requestId = filterValue(filter, "requestId");
  const source = filterValue(filter, "source");
  return prisma.auditEvent.findMany({
    where: {
      orgId: await actorOrgId(actor),
      ...(entityType ? { entityType } : {}),
      ...(entityId ? { entityId } : {}),
      ...(requestId ? { requestId } : {}),
      ...(source ? { source } : {})
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    include: { actor: { select: { id: true, name: true, role: true } } }
  });
}

export const ENTITIES: Record<string, EntityDefinition> = {
  animal: {
    name: "animal",
    label: "Animal",
    readCapability: "ops:read",
    writeCapability: "ops:write",
    divisionBound: true,
    naturalKey: ["divisionId", "tag"],
    importable: true,
    list: (actor, filter) => animals.listAnimals(actor, filter),
    get: animals.getAnimal,
    create: animals.createAnimal,
    update: animals.updateAnimal
  },
  animal_group: {
    name: "animal_group",
    label: "Animal group",
    readCapability: "ops:read",
    writeCapability: "ops:write",
    divisionBound: true,
    naturalKey: ["divisionId", "label"],
    importable: true,
    list: (actor, filter) => animals.listAnimalGroups(actor, filterValue(filter, "divisionId")),
    create: animals.createAnimalGroup
  },
  aquaculture_unit: {
    name: "aquaculture_unit",
    label: "Aquaculture unit",
    readCapability: "ops:read",
    writeCapability: "ops:write",
    divisionBound: true,
    list: (actor, filter) => aquaculture.listUnits(actor, filterValue(filter, "divisionId")),
    get: getAquaUnit,
    create: aquaculture.createUnit
  },
  aquaculture_cycle: {
    name: "aquaculture_cycle",
    label: "Aquaculture cycle",
    readCapability: "ops:read",
    writeCapability: "ops:write",
    divisionBound: true,
    list: (actor, filter) => aquaculture.listCycles(actor, filterValue(filter, "unitId")),
    get: getAquaCycle,
    create: aquaculture.createCycle
  },
  aquaculture_cohort: {
    name: "aquaculture_cohort",
    label: "Fish cohort",
    readCapability: "ops:read",
    writeCapability: "ops:write",
    divisionBound: true,
    list: (actor, filter) => {
      const cycleId = filterValue(filter, "cycleId");
      if (!cycleId) throw new ApiError(400, "cycleId is required to list cohorts.");
      return aquaculture.listCohorts(actor, cycleId);
    },
    create: aquaculture.createCohort
  },
  aquaculture_observation: {
    name: "aquaculture_observation",
    label: "Aquaculture observation",
    readCapability: "ops:read",
    writeCapability: "ops:write",
    divisionBound: true,
    list: listObservations,
    get: getObservation,
    create: aquaculture.recordObservation
  },
  aquaculture_incident: {
    name: "aquaculture_incident",
    label: "Aquaculture incident",
    readCapability: "ops:read",
    writeCapability: "ops:write",
    divisionBound: true,
    list: (actor, filter) =>
      aquaculture.listIncidents(actor, {
        unitId: filterValue(filter, "unitId"),
        status: filterValue(filter, "status")
      }),
    get: getAquaIncident,
    create: aquaculture.createIncident,
    update: aquaculture.updateIncident
  },
  ingredient: {
    name: "ingredient",
    label: "Ingredient",
    readCapability: "ops:read",
    writeCapability: "ops:write",
    divisionBound: false,
    naturalKey: ["name"],
    importable: true,
    list: (actor) => feed.listIngredients(actor),
    get: getIngredient,
    create: feed.createIngredient
  },
  supplier: {
    name: "supplier",
    label: "Supplier",
    readCapability: "ops:read",
    writeCapability: "ops:write",
    divisionBound: false,
    list: (actor) => feed.listSuppliers(actor),
    get: getSupplier,
    create: feed.createSupplier
  },
  recipe: {
    name: "recipe",
    label: "Recipe",
    readCapability: "recipe:read",
    writeCapability: "recipe:write",
    divisionBound: false,
    consequential: true,
    list: (actor) => feed.listRecipes(actor),
    get: getRecipe,
    create: feed.createRecipe
  },
  batch: {
    name: "batch",
    label: "Production batch",
    readCapability: "ops:read",
    divisionBound: true,
    list: (actor, filter) => feed.listBatches(actor, filterValue(filter, "divisionId")),
    get: getBatch
  },
  finished_good: {
    name: "finished_good",
    label: "Finished good",
    readCapability: "ops:read",
    divisionBound: true,
    list: (actor) => feed.listFinishedGoods(actor),
    get: getFinishedGood
  },
  stock_movement: {
    name: "stock_movement",
    label: "Stock movement",
    readCapability: "ops:read",
    divisionBound: true,
    list: (actor, filter) =>
      feed.listStockMovements(actor, {
        ingredientId: filterValue(filter, "ingredientId"),
        finishedGoodId: filterValue(filter, "finishedGoodId")
      })
  },
  customer: {
    name: "customer",
    label: "Customer",
    readCapability: "sales:read",
    writeCapability: "sales:write",
    divisionBound: false,
    naturalKey: ["name", "phone"],
    importable: true,
    list: (actor, filter) => sales.listCustomers(actor, filterValue(filter, "search")),
    get: getCustomer,
    create: sales.createCustomer
  },
  product: {
    name: "product",
    label: "Product",
    readCapability: "sales:read",
    writeCapability: "sales:write",
    divisionBound: true,
    list: (actor) => sales.listProducts(actor),
    get: getProduct,
    create: sales.createProduct
  },
  order: {
    name: "order",
    label: "Order",
    readCapability: "sales:read",
    divisionBound: true,
    list: (actor, filter) => sales.listOrders(actor, filter),
    get: sales.getOrder
  },
  finance_transaction: {
    name: "finance_transaction",
    label: "Financial transaction",
    readCapability: "finance:read",
    writeCapability: "finance:write",
    divisionBound: true,
    consequential: true,
    list: (actor, filter) => finance.listTransactions(actor, filter),
    get: getFinanceTransaction,
    create: finance.createTransaction
  },
  asset: {
    name: "asset",
    label: "Asset",
    readCapability: "ops:read",
    writeCapability: "asset:write",
    divisionBound: true,
    naturalKey: ["name", "divisionId"],
    importable: true,
    list: (actor, filter) => assets.listAssets(actor, filter),
    get: getAsset,
    create: assets.createAsset,
    update: assets.updateAsset
  },
  daily_report: {
    name: "daily_report",
    label: "Daily report",
    readCapability: "ops:read",
    writeCapability: "ops:write",
    divisionBound: true,
    consequential: true,
    list: (actor, filter) => reports.listDailyReports(actor, filter),
    get: getDailyReport,
    create: reports.createDailyReport
  },
  task: {
    name: "task",
    label: "Task",
    readCapability: "ops:read",
    writeCapability: "ops:write",
    divisionBound: true,
    naturalKey: ["divisionId", "title"],
    importable: true,
    list: (actor, filter) => reports.listTasks(actor, filterValue(filter, "divisionId")),
    get: getTask,
    create: reports.createTask
  },
  division: {
    name: "division",
    label: "Division",
    readCapability: "ops:read",
    divisionBound: false,
    list: (actor) => organisation.listDivisions(actor),
    get: getDivision
  },
  location: {
    name: "location",
    label: "Location",
    readCapability: "ops:read",
    divisionBound: true,
    list: (actor, filter) => organisation.listLocations(actor, filterValue(filter, "divisionId")),
    get: getLocation
  },
  audit_event: {
    name: "audit_event",
    label: "Audit event",
    readCapability: "audit:read",
    divisionBound: false,
    list: listAudit
  }
};

export function entity(name: string): EntityDefinition {
  const definition = ENTITIES[name];
  if (!definition) throw new ApiError(400, `Unknown entity "${name}".`);
  return definition;
}

export function importableEntities(): EntityDefinition[] {
  return Object.values(ENTITIES).filter((definition) => definition.importable);
}
