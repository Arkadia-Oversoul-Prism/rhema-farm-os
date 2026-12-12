import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { withAudit } from "../audit";
import { assertDivisionAccess, divisionScope, visibleDivisionIds } from "../access";
import { hasCapability, type Actor } from "../permissions";
import { requireFound, startOfDay, endOfDay } from "./common";
import { parseDate } from "../http";

const optionalText = (max: number) => z.string().trim().max(max).optional();

export const reportInput = z.object({
  divisionId: z.string().min(1),
  locationId: z.string().min(1).nullable().optional(),
  reportDate: z.string().optional(),
  workCompleted: optionalText(4000),
  productionNotes: optionalText(2000),
  births: z.coerce.number().int().min(0).max(100000).optional(),
  mortality: z.coerce.number().int().min(0).max(100000).optional(),
  healthIssues: optionalText(2000),
  waterPowerIncidents: optionalText(2000),
  ordersDeliveries: optionalText(2000),
  suppliesRequired: optionalText(2000),
  outstandingProblems: optionalText(2000),
  notes: optionalText(2000),
  mediaIds: z.array(z.string().min(1)).max(6).optional()
});

const CONTENT_FIELDS = [
  "workCompleted",
  "productionNotes",
  "births",
  "mortality",
  "healthIssues",
  "waterPowerIncidents",
  "ordersDeliveries",
  "suppliesRequired",
  "outstandingProblems",
  "notes"
] as const;

export async function createDailyReport(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) {
    throw new ApiError(403, "You are not allowed to submit operational reports.");
  }
  const data = reportInput.parse(input);
  await assertDivisionAccess(actor, data.divisionId, "WRITE");

  if (data.locationId) {
    const location = requireFound(await prisma.location.findUnique({ where: { id: data.locationId } }), "Location not found.");
    if (location.divisionId !== data.divisionId) throw new ApiError(400, "The location belongs to another division.");
  }

  const hasContent = CONTENT_FIELDS.some((field) => {
    const value = data[field];
    return value !== undefined && value !== null && String(value).trim() !== "";
  });
  const mediaIds = [...new Set(data.mediaIds ?? [])];
  if (!hasContent && mediaIds.length === 0) {
    throw new ApiError(400, "Add at least one note, figure or photograph to the report.");
  }

  if (mediaIds.length > 0) {
    const media = await prisma.media.findMany({ where: { id: { in: mediaIds } } });
    if (media.length !== mediaIds.length) throw new ApiError(400, "One or more attachments were not found.");
    for (const item of media) {
      if (item.uploadedById !== actor.id) {
        throw new ApiError(403, "You can only attach files you uploaded.");
      }
    }
  }

  const reportDate = data.reportDate ? parseDate(data.reportDate, "reportDate") : new Date();
  return withAudit(
    (tx) =>
      tx.dailyReport.create({
        data: {
          divisionId: data.divisionId,
          locationId: data.locationId ?? null,
          authorId: actor.id,
          reportDate,
          workCompleted: data.workCompleted,
          productionNotes: data.productionNotes,
          births: data.births,
          mortality: data.mortality,
          healthIssues: data.healthIssues,
          waterPowerIncidents: data.waterPowerIncidents,
          ordersDeliveries: data.ordersDeliveries,
          suppliesRequired: data.suppliesRequired,
          outstandingProblems: data.outstandingProblems,
          notes: data.notes,
          media: { connect: mediaIds.map((id) => ({ id })) }
        },
        include: { media: true }
      }),
    (report) => ({
      actorId: actor.id,
      action: "daily_report.submit",
      entityType: "DailyReport",
      entityId: report.id,
      divisionId: report.divisionId,
      context: { reportDate: report.reportDate.toISOString(), media: mediaIds.length }
    })
  );
}

export const reportFilter = z.object({
  divisionId: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  authorId: z.string().optional(),
  status: z.enum(["SUBMITTED", "REVIEWED"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional()
});

export async function listDailyReports(actor: Actor, filter: unknown = {}) {
  const data = reportFilter.parse(filter);
  const ids = await visibleDivisionIds(actor);
  if (data.divisionId) await assertDivisionAccess(actor, data.divisionId, "READ");

  const where = {
    ...(data.divisionId ? { divisionId: data.divisionId } : divisionScope(ids)),
    ...(data.authorId ? { authorId: data.authorId } : {}),
    ...(data.status ? { status: data.status } : {}),
    ...(data.from || data.to
      ? {
          reportDate: {
            ...(data.from ? { gte: startOfDay(parseDate(data.from, "from")) } : {}),
            ...(data.to ? { lte: endOfDay(parseDate(data.to, "to")) } : {})
          }
        }
      : {})
  };

  return prisma.dailyReport.findMany({
    where,
    orderBy: [{ reportDate: "desc" }, { submittedAt: "desc" }],
    take: data.limit ?? 50,
    include: {
      division: { select: { id: true, name: true } },
      location: { select: { id: true, name: true } },
      author: { select: { id: true, name: true } },
      media: true
    }
  });
}

export async function reviewDailyReport(actor: Actor, reportId: string) {
  if (!hasCapability(actor, "reports:read:all")) {
    throw new ApiError(403, "Only management can review reports.");
  }
  const report = requireFound(await prisma.dailyReport.findUnique({ where: { id: reportId } }), "Report not found.");
  return withAudit(
    (tx) => tx.dailyReport.update({ where: { id: report.id }, data: { status: "REVIEWED" } }),
    (updated) => ({
      actorId: actor.id,
      action: "daily_report.review",
      entityType: "DailyReport",
      entityId: report.id,
      divisionId: report.divisionId
    })
  );
}

export const taskInput = z.object({
  divisionId: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  dueAt: z.string().optional(),
  assignedToId: z.string().optional()
});

export async function createTask(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to create tasks.");
  const data = taskInput.parse(input);
  await assertDivisionAccess(actor, data.divisionId, "WRITE");
  return withAudit(
    (tx) =>
      tx.task.create({
        data: {
          divisionId: data.divisionId,
          title: data.title,
          description: data.description,
          dueAt: data.dueAt ? parseDate(data.dueAt, "dueAt") : null,
          assignedToId: data.assignedToId,
          createdById: actor.id
        }
      }),
    (task) => ({
      actorId: actor.id,
      action: "task.create",
      entityType: "Task",
      entityId: task.id,
      divisionId: task.divisionId,
      context: { title: task.title }
    })
  );
}

export async function listTasks(actor: Actor, divisionId?: string) {
  if (divisionId) await assertDivisionAccess(actor, divisionId, "READ");
  const ids = await visibleDivisionIds(actor);
  return prisma.task.findMany({
    where: {
      ...(divisionId ? { divisionId } : divisionScope(ids)),
      status: { in: ["OPEN", "IN_PROGRESS"] }
    },
    orderBy: [{ dueAt: "asc" }, { createdAt: "desc" }],
    include: { division: { select: { id: true, name: true } } },
    take: 100
  });
}

export async function completeTask(actor: Actor, taskId: string) {
  const task = requireFound(await prisma.task.findUnique({ where: { id: taskId } }), "Task not found.");
  await assertDivisionAccess(actor, task.divisionId, "WRITE");
  return withAudit(
    (tx) => tx.task.update({ where: { id: task.id }, data: { status: "DONE", completedAt: new Date() } }),
    (updated) => ({
      actorId: actor.id,
      action: "task.complete",
      entityType: "Task",
      entityId: task.id,
      divisionId: task.divisionId
    })
  );
}
