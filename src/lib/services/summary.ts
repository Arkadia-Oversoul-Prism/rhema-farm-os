import { prisma } from "../db";
import { ApiError } from "../errors";
import { hasCapability, type Actor } from "../permissions";
import {
  actorOrgId,
  assertDivisionAccess,
  divisionScope,
  hasOrgWideAccess,
  userCanAccessDivision,
  visibleDivisionIds
} from "../access";
import { sumByKind, toNumber } from "./common";

function daysAgo(days: number): Date {
  const date = new Date();
  date.setDate(date.getDate() - days);
  date.setHours(0, 0, 0, 0);
  return date;
}

export async function operationalSummary(actor: Actor, divisionId?: string) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to view operations.");
  const orgId = await actorOrgId(actor);
  const ids = await visibleDivisionIds(actor);
  if (divisionId) await assertDivisionAccess(actor, divisionId, "READ");
  const scope = divisionId ? { divisionId } : divisionScope(ids);
  const assetScope = divisionId
    ? { orgId, divisionId }
    : hasOrgWideAccess(actor)
      ? { orgId }
      : { orgId, divisionId: { in: ids ?? [] } };
  const transactionScope = divisionId
    ? { orgId, divisionId }
    : hasOrgWideAccess(actor)
      ? { orgId }
      : { orgId, divisionId: { in: ids ?? [] } };

  const [divisions, animalsBySpecies, animalsByStatus, groups, units, activeCycles, cohorts, openIncidents, reports, unreviewedReports, tasks, pendingAssets, churchAssets, recentOrders] =
    await Promise.all([
      prisma.division.findMany({
        where: { isActive: true, ...(divisionId ? { id: divisionId } : ids === null ? {} : { id: { in: ids } }) },
        orderBy: { name: "asc" },
        select: { id: true, name: true, code: true }
      }),
      prisma.animal.groupBy({ by: ["species"], where: scope, _count: { _all: true } }),
      prisma.animal.groupBy({ by: ["status"], where: scope, _count: { _all: true } }),
      prisma.animalGroup.findMany({ where: scope, select: { label: true, species: true, count: true, availableForSale: true, division: { select: { name: true } } } }),
      prisma.aquacultureUnit.findMany({ where: scope, select: { id: true, name: true, type: true, division: { select: { name: true } } } }),
      prisma.aquacultureCycle.count({ where: { status: "ACTIVE", ...(divisionId ? { unit: { divisionId } } : ids === null ? {} : { unit: { divisionId: { in: ids } } }) } }),
      prisma.fishCohort.findMany({
        where: divisionId ? { cycle: { unit: { divisionId } } } : ids === null ? {} : { cycle: { unit: { divisionId: { in: ids } } } },
        select: { label: true, currentQuantity: true, stage: true, cycle: { select: { name: true, unit: { select: { name: true } } } } }
      }),
      prisma.aquacultureIncident.findMany({
        where: {
          status: { not: "RESOLVED" },
          ...(divisionId ? { unit: { divisionId } } : ids === null ? {} : { unit: { divisionId: { in: ids } } })
        },
        orderBy: { startedAt: "asc" },
        take: 10,
        include: { unit: { select: { name: true, division: { select: { name: true } } } } }
      }),
      prisma.dailyReport.findMany({
        where: scope,
        orderBy: [{ reportDate: "desc" }, { submittedAt: "desc" }],
        take: 5,
        include: { author: { select: { name: true } }, division: { select: { name: true } } }
      }),
      prisma.dailyReport.count({ where: { ...scope, status: "SUBMITTED" } }),
      prisma.task.findMany({ where: { ...scope, status: { in: ["OPEN", "IN_PROGRESS"] } }, orderBy: { dueAt: "asc" }, take: 10 }),
      prisma.asset.count({ where: { ...assetScope, verificationStatus: "PENDING" } }),
      prisma.asset.count({ where: { ...assetScope, ownerType: "CHURCH" } }),
      prisma.order.findMany({
        where: {
          ...scope,
          status: { in: ["ENQUIRY", "RESERVATION", "CONFIRMED", "PARTIALLY_PAID", "PAID"] }
        },
        orderBy: { placedAt: "desc" },
        take: 50,
        include: { customer: { select: { name: true } } }
      })
    ]);

  const visibleTasks = await Promise.all(
    tasks.map(async (task) => {
      if (!task.assignedToId) return task;
      const visible = await userCanAccessDivision(task.assignedToId, task.divisionId, "WRITE");
      return visible ? task : { ...task, assignedToId: null };
    })
  );

  const outstandingOrders = recentOrders
    .map((order) => ({
      id: order.id,
      orderNumber: order.orderNumber,
      customer: order.customer.name,
      status: order.status,
      total: toNumber(order.totalAmount),
      paid: toNumber(order.amountPaid),
      outstanding: Number((toNumber(order.totalAmount) - toNumber(order.amountPaid)).toFixed(2))
    }))
    .filter((order) => order.outstanding > 0.004);

  const ingredientMovementWhere = hasOrgWideAccess(actor)
    ? { orgId, ...(divisionId ? { divisionId } : {}) }
    : {
        orgId,
        OR: [{ divisionId: { in: divisionId ? [divisionId] : ids ?? [] } }, { divisionId: null }]
      };
  const ingredientRows = await prisma.ingredient.findMany({
    where: {
      orgId,
      ...(hasOrgWideAccess(actor)
        ? {}
        : {
            OR: [
              { movements: { none: {} } },
              { movements: { some: ingredientMovementWhere } }
            ]
          })
    },
    select: {
      id: true,
      name: true,
      unit: true,
      reorderLevel: true,
      movements: { where: ingredientMovementWhere, select: { kind: true, quantity: true } }
    }
  });
  const lowIngredients = ingredientRows
    .map((ingredient) => ({
      id: ingredient.id,
      name: ingredient.name,
      unit: ingredient.unit,
      balance: sumByKind(ingredient.movements, ["INGREDIENT_IN", "ADJUSTMENT"], ["INGREDIENT_OUT"]),
      reorderLevel: ingredient.reorderLevel ? toNumber(ingredient.reorderLevel) : null
    }))
    .filter((ingredient) => ingredient.reorderLevel !== null && ingredient.balance <= ingredient.reorderLevel);

  const finishedGoods = await prisma.finishedGood.findMany({
    where: {
      orgId,
      ...(hasOrgWideAccess(actor) ? {} : { divisionId: { in: ids ?? [] } })
    },
    select: {
      id: true,
      name: true,
      unit: true,
      movements: {
        where: hasOrgWideAccess(actor)
          ? { orgId }
          : { orgId, OR: [{ divisionId: { in: ids ?? [] } }, { divisionId: null }] },
        select: { kind: true, quantity: true }
      }
    }
  });
  const finishedBalances = finishedGoods.map((good) => ({
    id: good.id,
    name: good.name,
    unit: good.unit,
    balance: sumByKind(good.movements, ["FINISHED_IN", "ADJUSTMENT"], ["FINISHED_OUT"])
  }));

  const salesTotals = await prisma.transaction.groupBy({
    by: ["type"],
    where: { ...transactionScope, occurredAt: { gte: daysAgo(30) } },
    _sum: { amount: true }
  });

  const unverifiedTransactions = hasCapability(actor, "finance:read")
    ? await prisma.transaction.count({ where: { ...transactionScope, reviewStatus: "RECORDED" } })
    : null;

  const recentAudit = hasCapability(actor, "audit:read")
    ? await prisma.auditEvent.findMany({
        where: { orgId },
        orderBy: { createdAt: "desc" },
        take: 10,
        include: { actor: { select: { name: true } } }
      })
    : [];

  return {
    divisions,
    animals: {
      bySpecies: animalsBySpecies.map((row) => ({ species: row.species, count: row._count._all })),
      byStatus: animalsByStatus.map((row) => ({ status: row.status, count: row._count._all })),
      groups
    },
    aquaculture: {
      units,
      activeCycles,
      cohorts,
      openIncidents
    },
    feed: {
      lowIngredients,
      finishedGoods: finishedBalances
    },
    sales: {
      openOrders: outstandingOrders.length,
      outstandingOrders,
      totalsLast30Days: Object.fromEntries(
        salesTotals.map((row) => [row.type, toNumber(row._sum.amount)])
      )
    },
    finance: {
      unverifiedTransactions
    },
    reports: {
      recent: reports,
      unreviewed: unreviewedReports
    },
    tasks: visibleTasks,
    assets: {
      pendingVerification: pendingAssets,
      churchOwned: churchAssets
    },
    audit: recentAudit
  };
}
