import { prisma } from "../db";
import { ApiError } from "../errors";
import { hasCapability, type Actor } from "../permissions";
import { assertDivisionAccess, divisionScope, visibleDivisionIds } from "../access";
import { sumByKind, toNumber } from "./common";

function daysAgo(days: number): Date {
  const date = new Date();
  date.setDate(date.getDate() - days);
  date.setHours(0, 0, 0, 0);
  return date;
}

export async function operationalSummary(actor: Actor, divisionId?: string) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to view operations.");
  const ids = await visibleDivisionIds(actor);
  if (divisionId) await assertDivisionAccess(actor, divisionId, "READ");
  const scope = divisionId ? { divisionId } : divisionScope(ids);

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
        // Current stock means cohorts inside a cycle that is still running. Historical,
        // planned, completed and aborted cycles keep their balances but never count as
        // current fish.
        where: {
          cycle: {
            status: "ACTIVE",
            endedAt: null,
            ...(divisionId
              ? { unit: { divisionId } }
              : ids === null
                ? {}
                : { unit: { divisionId: { in: ids } } })
          }
        },
        select: {
          label: true,
          currentQuantity: true,
          stage: true,
          cycle: { select: { name: true, status: true, endedAt: true, unit: { select: { name: true } } } }
        }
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
      prisma.asset.count({ where: { ...scope, verificationStatus: "PENDING" } }),
      prisma.asset.count({ where: { ...scope, ownerType: "CHURCH" } }),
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

  const ingredientRows = await prisma.ingredient.findMany({
    select: { id: true, name: true, unit: true, reorderLevel: true, movements: { select: { kind: true, quantity: true } } }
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
    select: { id: true, name: true, unit: true, movements: { select: { kind: true, quantity: true } } }
  });
  const finishedBalances = finishedGoods.map((good) => ({
    id: good.id,
    name: good.name,
    unit: good.unit,
    balance: sumByKind(good.movements, ["FINISHED_IN", "ADJUSTMENT"], ["FINISHED_OUT"])
  }));

  const salesTotals = await prisma.transaction.groupBy({
    by: ["type"],
    where: { ...scope, occurredAt: { gte: daysAgo(30) } },
    _sum: { amount: true }
  });

  const unverifiedTransactions = hasCapability(actor, "finance:read")
    ? await prisma.transaction.count({ where: { ...scope, reviewStatus: "RECORDED" } })
    : null;

  const recentAudit = hasCapability(actor, "audit:read")
    ? await prisma.auditEvent.findMany({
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
    tasks,
    assets: {
      pendingVerification: pendingAssets,
      churchOwned: churchAssets
    },
    audit: recentAudit
  };
}
