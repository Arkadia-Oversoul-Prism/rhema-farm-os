import { PrismaClient } from "@prisma/client";
import { hash } from "argon2";
import { assertSafeDatabaseUrl } from "../src/lib/db/safety.mjs";

const prisma = new PrismaClient();

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set. The seed will not invent credentials.`);
  return value;
}

async function main() {
  assertSafeDatabaseUrl(process.env.DATABASE_URL);
  const adminEmail = required("SEED_ADMIN_EMAIL").toLowerCase();
  const adminPassword = required("SEED_ADMIN_PASSWORD");
  const managerEmail = required("SEED_MANAGER_EMAIL").toLowerCase();
  const managerPassword = required("SEED_MANAGER_PASSWORD");
  if (adminPassword.length < 12 || managerPassword.length < 12) {
    throw new Error("Seed passwords must be at least 12 characters.");
  }
  if (adminEmail === managerEmail) {
    throw new Error("The administrator and operations manager must use different emails.");
  }

  const org =
    (await prisma.organisation.findFirst()) ??
    (await prisma.organisation.create({
      data: { name: process.env.SEED_ORG_NAME || "Rhema Farms", currency: "NGN" }
    }));

  const divisions = [
    { name: "Rabbitry", code: "RAB", description: "Rabbits, breeding and grower stock." },
    { name: "Aquaculture", code: "AQUA", description: "Tanks, ponds, cohorts and water checks." },
    { name: "Canine", code: "K9", description: "Dogs, health records and litters." },
    { name: "Feed Mill", code: "FEED", description: "Ingredients, recipes and production batches." },
    { name: "Farm Shop", code: "SHOP", description: "Customers, orders and deliveries." }
  ];

  const saved = new Map<string, string>();
  for (const division of divisions) {
    const row = await prisma.division.upsert({
      where: { orgId_code: { orgId: org.id, code: division.code } },
      update: { name: division.name },
      create: { orgId: org.id, ...division }
    });
    saved.set(division.code, row.id);
  }

  const locations = [
    { division: "RAB", name: "Main Rabbitry", kind: "FARM" },
    { division: "AQUA", name: "Pond A", kind: "POND" },
    { division: "AQUA", name: "Tank 1", kind: "TANK" },
    { division: "K9", name: "Kennel", kind: "FARM" },
    { division: "FEED", name: "Feed Mill", kind: "WORKSHOP" },
    { division: "SHOP", name: "Farm Shop", kind: "SHOP" }
  ];
  for (const location of locations) {
    const divisionId = saved.get(location.division);
    if (!divisionId) continue;
    await prisma.location.upsert({
      where: { divisionId_name: { divisionId, name: location.name } },
      update: {},
      create: { divisionId, name: location.name, kind: location.kind }
    });
  }

  const admin = await prisma.user.upsert({
    where: { email: adminEmail },
    update: { name: process.env.SEED_ADMIN_NAME || "Business Administrator", role: "ADMIN" },
    create: {
      orgId: org.id,
      name: process.env.SEED_ADMIN_NAME || "Business Administrator",
      email: adminEmail,
      passwordHash: await hash(adminPassword),
      role: "ADMIN",
      canAccessRecipes: true,
      canAccessFinance: true
    }
  });

  const manager = await prisma.user.upsert({
    where: { email: managerEmail },
    update: { name: process.env.SEED_MANAGER_NAME || "Operations Manager", role: "OPERATIONS_MANAGER" },
    create: {
      orgId: org.id,
      name: process.env.SEED_MANAGER_NAME || "Operations Manager",
      email: managerEmail,
      passwordHash: await hash(managerPassword),
      role: "OPERATIONS_MANAGER",
      canAccessRecipes: false,
      canAccessFinance: false
    }
  });

  for (const divisionId of saved.values()) {
    await prisma.divisionAccess.upsert({
      where: { userId_divisionId: { userId: manager.id, divisionId } },
      update: {},
      create: { userId: manager.id, divisionId, level: "WRITE" }
    });
  }

  for (const account of [
    { name: "Business Cash", kind: "BUSINESS", notes: "Farm business money." },
    { name: "Personal Account", kind: "PERSONAL", notes: "Kept separate from farm business money." }
  ]) {
    await prisma.financialAccount.upsert({
      where: { name_kind: { name: account.name, kind: account.kind } },
      update: {},
      create: account
    });
  }

  for (const category of [
    { name: "Animal Sales", type: "INCOME" as const },
    { name: "Feed Sales", type: "INCOME" as const },
    { name: "Produce Sales", type: "INCOME" as const },
    { name: "Feed Ingredients", type: "EXPENSE" as const },
    { name: "Veterinary", type: "EXPENSE" as const },
    { name: "Utilities", type: "EXPENSE" as const },
    { name: "Transport", type: "EXPENSE" as const },
    { name: "Repairs", type: "EXPENSE" as const }
  ]) {
    await prisma.financialCategory.upsert({
      where: { name_type: { name: category.name, type: category.type } },
      update: {},
      create: category
    });
  }

  console.log(`Seeded ${org.name}: ${divisions.length} divisions, admin ${admin.email}, manager ${manager.email}.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
