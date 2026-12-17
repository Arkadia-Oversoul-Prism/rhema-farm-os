import { prisma } from "../src/lib/db";
import { deleteImportFile } from "../src/lib/ai/import-storage";

const hours = Number(process.env.IMPORT_STAGING_MAX_AGE_HOURS ?? "24");
if (!Number.isFinite(hours) || hours <= 0) throw new Error("IMPORT_STAGING_MAX_AGE_HOURS must be a positive number.");

const cutoff = new Date(Date.now() - hours * 60 * 60 * 1000);

async function main() {
  const batches = await prisma.aiImportBatch.findMany({
    where: {
      status: { in: ["STAGED", "INSPECTED", "FAILED"] },
      committedAt: null,
      createdAt: { lt: cutoff }
    },
    select: { id: true, storageKey: true }
  });
  let deleted = 0;
  for (const batch of batches) {
    await deleteImportFile(batch.storageKey).catch(() => undefined);
    await prisma.aiImportBatch.delete({ where: { id: batch.id } });
    deleted += 1;
  }
  console.log(JSON.stringify({ deleted, cutoff: cutoff.toISOString() }, null, 2));
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
