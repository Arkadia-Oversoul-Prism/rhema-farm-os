import { prisma } from "../src/lib/db";
import { deleteImportFile } from "../src/lib/ai/import-storage";
import { assertSafeDatabaseTarget } from "./database-target";

type Args = { org?: string; apply: boolean };

function parseArgs(argv: string[]): Args {
  const args: Args = { apply: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--apply") args.apply = true;
    else if (arg === "--org") {
      args.org = argv[index + 1];
      index += 1;
    } else if (arg.startsWith("--org=")) {
      args.org = arg.slice("--org=".length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!args.org || args.org.trim() === "") throw new Error("--org <organisationId> is required.");
  return args;
}

const hours = Number(process.env.IMPORT_STAGING_MAX_AGE_HOURS ?? "24");
if (!Number.isFinite(hours) || hours <= 0) throw new Error("IMPORT_STAGING_MAX_AGE_HOURS must be a positive number.");

const cutoff = new Date(Date.now() - hours * 60 * 60 * 1000);

async function main() {
  const args = parseArgs(process.argv.slice(2));
  assertSafeDatabaseTarget(process.env.DATABASE_URL, { operation: "import staging cleanup" });

  const organisation = await prisma.organisation.findUnique({
    where: { id: args.org },
    select: { id: true, name: true }
  });
  if (!organisation) throw new Error("Organisation not found.");

  const batches = await prisma.aiImportBatch.findMany({
    where: {
      orgId: organisation.id,
      status: { in: ["STAGED", "INSPECTED", "FAILED"] },
      committedAt: null,
      createdAt: { lt: cutoff }
    },
    select: { id: true, status: true, createdAt: true, storageKey: true },
    orderBy: { createdAt: "asc" }
  });

  const report = {
    apply: args.apply,
    organisation: { id: organisation.id, name: organisation.name },
    cutoff: cutoff.toISOString(),
    eligible: batches.length,
    batches: batches.map((batch) => ({ id: batch.id, status: batch.status, createdAt: batch.createdAt.toISOString() }))
  };

  if (!args.apply) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (batches.length === 0) {
    console.log(JSON.stringify({ ...report, deleted: 0, batchIds: [], filesDeleted: 0, fileFailures: [] }, null, 2));
    return;
  }

  const deleted = await prisma.$transaction(
    async (tx) => {
      const batchIds: string[] = [];
      for (const batch of batches) {
        const result = await tx.aiImportBatch.deleteMany({
          where: {
            id: batch.id,
            orgId: organisation.id,
            status: { in: ["STAGED", "INSPECTED", "FAILED"] },
            committedAt: null,
            createdAt: { lt: cutoff }
          }
        });
        if (result.count === 1) batchIds.push(batch.id);
      }
      const audit = batchIds.length
        ? await tx.auditEvent.create({
            data: {
              orgId: organisation.id,
              actorId: null,
              action: "ai.import.cleanup",
              entityType: "AiImportBatch",
              entityId: null,
              source: "maintenance",
              context: {
                batchIds,
                cutoff: cutoff.toISOString(),
                deleted: batchIds.length
              }
            }
          })
        : null;
      return { batchIds, auditEventId: audit?.id ?? null };
    },
    { timeout: 60000, maxWait: 10000 }
  );

  // Database deletion commits first. A missing or failed file delete is then
  // reported as an orphan instead of leaving a batch pointing at a deleted file.
  let filesDeleted = 0;
  const fileFailures: Array<{ batchId: string; message: string }> = [];
  for (const batch of batches) {
    if (!deleted.batchIds.includes(batch.id)) continue;
    try {
      await deleteImportFile(batch.storageKey);
      filesDeleted += 1;
    } catch (error) {
      fileFailures.push({
        batchId: batch.id,
        message: error instanceof Error ? error.message : "The staged workbook could not be removed."
      });
    }
  }

  console.log(
    JSON.stringify(
      {
        ...report,
        deleted: deleted.batchIds.length,
        batchIds: deleted.batchIds,
        filesDeleted,
        fileFailures,
        auditEventId: deleted.auditEventId
      },
      null,
      2
    )
  );
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : "Import cleanup failed.");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
