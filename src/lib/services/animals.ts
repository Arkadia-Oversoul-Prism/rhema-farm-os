import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { recordAudit, withAudit } from "../audit";
import { actorOrgId, assertDivisionAccess, divisionScope, visibleDivisionIds } from "../access";
import { hasCapability, type Actor } from "../permissions";
import { requireFound } from "./common";
import { parseDate } from "../http";
import { withTransaction } from "../transaction";
import type { Prisma } from "@prisma/client";

const speciesEnum = z.enum(["RABBIT", "DOG", "FISH", "POULTRY", "OTHER"]);
const sexEnum = z.enum(["MALE", "FEMALE", "UNKNOWN"]);
const ownerTypeEnum = z.enum(["COMPANY", "INDIVIDUAL", "FAMILY", "CHURCH", "SHARED", "RENTAL", "UNKNOWN"]);
const statusEnum = z.enum(["AVAILABLE", "RESERVED", "BREEDING", "GROWER", "SOLD", "DECEASED", "QUARANTINE"]);

export const animalInput = z.object({
  divisionId: z.string().min(1),
  locationId: z.string().min(1).nullable().optional(),
  species: speciesEnum,
  tag: z.string().trim().min(1).max(40),
  name: z.string().trim().max(80).optional(),
  breedId: z.string().optional(),
  breedName: z.string().trim().max(60).optional(),
  sex: sexEnum.optional(),
  dateOfBirth: z.string().optional(),
  status: statusEnum.optional(),
  isBreedingStock: z.boolean().optional(),
  forSale: z.boolean().optional(),
  price: z.coerce.number().nonnegative().max(100000000).optional(),
  ownerType: ownerTypeEnum.optional(),
  ownerName: z.string().trim().max(120).optional(),
  custodianName: z.string().trim().max(120).optional(),
  sireId: z.string().optional(),
  damId: z.string().optional(),
  litterId: z.string().optional(),
  notes: z.string().trim().max(2000).optional()
});

async function resolveBreed(
  tx: Prisma.TransactionClient,
  species: string,
  breedId?: string,
  breedName?: string
) {
  if (breedId) {
    const breed = requireFound(await tx.breed.findUnique({ where: { id: breedId } }), "Breed not found.");
    if (breed.species !== species) throw new ApiError(400, "The breed does not match the animal species.");
    return breed.id;
  }
  if (breedName) {
    const breed = await tx.breed.upsert({
      where: { species_name: { species: species as never, name: breedName } },
      update: {},
      create: { species: species as never, name: breedName }
    });
    return breed.id;
  }
  return undefined;
}

async function validateParentage(species: string, sireId?: string, damId?: string, divisionId?: string) {
  if (sireId) {
    const sire = requireFound(await prisma.animal.findUnique({ where: { id: sireId } }), "Sire not found.");
    if (sire.species !== species) throw new ApiError(400, "The sire belongs to another species.");
    if (sire.sex === "FEMALE") throw new ApiError(400, "A sire must not be recorded as female.");
    if (divisionId && sire.divisionId !== divisionId) throw new ApiError(400, "The sire belongs to another division.");
  }
  if (damId) {
    const dam = requireFound(await prisma.animal.findUnique({ where: { id: damId } }), "Dam not found.");
    if (dam.species !== species) throw new ApiError(400, "The dam belongs to another species.");
    if (dam.sex === "MALE") throw new ApiError(400, "A dam must not be recorded as male.");
    if (divisionId && dam.divisionId !== divisionId) throw new ApiError(400, "The dam belongs to another division.");
  }
}

async function validateLitter(divisionId: string, litterId?: string) {
  if (!litterId) return;
  const litter = requireFound(await prisma.litter.findUnique({ where: { id: litterId } }), "Litter not found.");
  if (litter.divisionId !== divisionId) throw new ApiError(400, "The litter belongs to another division.");
}

export async function createAnimal(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record animals.");
  const data = animalInput.parse(input);
  await assertDivisionAccess(actor, data.divisionId, "WRITE");

  if (data.locationId) {
    const location = requireFound(await prisma.location.findUnique({ where: { id: data.locationId } }), "Location not found.");
    if (location.divisionId !== data.divisionId) throw new ApiError(400, "The location belongs to another division.");
  }
  if (data.status === "SOLD") throw new ApiError(400, "Record sales through an order so the sale is traceable.");
  await validateParentage(data.species, data.sireId, data.damId, data.divisionId);
  await validateLitter(data.divisionId, data.litterId);

  return withAudit(
    async (tx) => {
      const breedId = await resolveBreed(tx, data.species, data.breedId, data.breedName);
      return tx.animal.create({
        data: {
          divisionId: data.divisionId,
          locationId: data.locationId ?? null,
          species: data.species,
          tag: data.tag,
          name: data.name,
          breedId,
          sex: data.sex ?? "UNKNOWN",
          dateOfBirth: data.dateOfBirth ? parseDate(data.dateOfBirth, "dateOfBirth") : null,
          status: data.status ?? "AVAILABLE",
          isBreedingStock: data.isBreedingStock ?? false,
          forSale: data.forSale ?? false,
          price: data.price,
          ownerType: data.ownerType ?? "UNKNOWN",
          ownerName: data.ownerName,
          custodianName: data.custodianName,
          sireId: data.sireId,
          damId: data.damId,
          litterId: data.litterId,
          notes: data.notes,
          createdById: actor.id
        }
      });
    },
    (animal) => ({
      actorId: actor.id,
      action: "animal.create",
      entityType: "Animal",
      entityId: animal.id,
      divisionId: animal.divisionId,
      context: { species: animal.species, tag: animal.tag }
    })
  );
}

export const animalUpdateInput = animalInput.partial().omit({ divisionId: true });

export async function updateAnimal(actor: Actor, animalId: string, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to change animals.");
  const animal = requireFound(await prisma.animal.findUnique({ where: { id: animalId } }), "Animal not found.");
  await assertDivisionAccess(actor, animal.divisionId, "WRITE");
  const data = animalUpdateInput.parse(input);

  if (data.status === "SOLD" && animal.status !== "SOLD") {
    throw new ApiError(400, "Record sales through an order so the sale is traceable.");
  }
  if ((animal.status === "SOLD" || animal.status === "DECEASED") && data.status && data.status !== animal.status) {
    throw new ApiError(409, "A sold or deceased animal cannot be moved back into stock.");
  }
  if (data.locationId) {
    const location = requireFound(await prisma.location.findUnique({ where: { id: data.locationId } }), "Location not found.");
    if (location.divisionId !== animal.divisionId) throw new ApiError(400, "The location belongs to another division.");
  }
  await validateParentage(animal.species, data.sireId, data.damId, animal.divisionId);
  await validateLitter(animal.divisionId, data.litterId);

  return withAudit(
    async (tx) => {
      const breedId = await resolveBreed(tx, animal.species, data.breedId, data.breedName);
      return tx.animal.update({
        where: { id: animal.id },
        data: {
          locationId: data.locationId === undefined ? undefined : data.locationId,
          tag: data.tag,
          name: data.name,
          breedId,
          sex: data.sex,
          dateOfBirth: data.dateOfBirth ? parseDate(data.dateOfBirth, "dateOfBirth") : undefined,
          status: data.status,
          isBreedingStock: data.isBreedingStock,
          forSale: data.forSale,
          price: data.price,
          ownerType: data.ownerType,
          ownerName: data.ownerName,
          custodianName: data.custodianName,
          sireId: data.sireId,
          damId: data.damId,
          litterId: data.litterId,
          notes: data.notes
        }
      });
    },
    (updated) => ({
      actorId: actor.id,
      action: "animal.update",
      entityType: "Animal",
      entityId: updated.id,
      divisionId: updated.divisionId,
      context: { fields: Object.keys(data) }
    })
  );
}

export const animalFilter = z.object({
  divisionId: z.string().optional(),
  species: speciesEnum.optional(),
  status: statusEnum.optional(),
  search: z.string().trim().max(60).optional(),
  forSale: z.coerce.boolean().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional()
});

export async function listAnimals(actor: Actor, filter: unknown = {}) {
  const data = animalFilter.parse(filter);
  const ids = await visibleDivisionIds(actor);
  if (data.divisionId) await assertDivisionAccess(actor, data.divisionId, "READ");

  const animals = await prisma.animal.findMany({
    where: {
      ...(data.divisionId ? { divisionId: data.divisionId } : divisionScope(ids)),
      ...(data.species ? { species: data.species } : {}),
      ...(data.status ? { status: data.status } : {}),
      ...(data.forSale === undefined ? {} : { forSale: data.forSale }),
      ...(data.search
        ? { OR: [{ tag: { contains: data.search, mode: "insensitive" } }, { name: { contains: data.search, mode: "insensitive" } }] }
        : {})
    },
    orderBy: { createdAt: "desc" },
    take: data.limit ?? 200,
    include: {
      division: { select: { id: true, name: true } },
      breed: true,
      location: { select: { id: true, name: true, divisionId: true } }
    }
  });
  const orgId = await actorOrgId(actor);
  const parentIds = [...new Set(animals.flatMap((animal) => [animal.damId, animal.sireId]).filter((id): id is string => Boolean(id)))];
  const litterIds = [...new Set(animals.map((animal) => animal.litterId).filter((id): id is string => Boolean(id)))];
  const [parents, litters] = await Promise.all([
    parentIds.length === 0
      ? Promise.resolve([])
      : prisma.animal.findMany({
          where: { id: { in: parentIds }, division: { orgId }, ...(ids === null ? {} : { divisionId: { in: ids } }) },
          select: { id: true }
        }),
    litterIds.length === 0
      ? Promise.resolve([])
      : prisma.litter.findMany({
          where: { id: { in: litterIds }, division: { orgId }, ...(ids === null ? {} : { divisionId: { in: ids } }) },
          select: { id: true }
        })
  ]);
  const visibleParents = new Set(parents.map((parent) => parent.id));
  const visibleLitters = new Set(litters.map((litter) => litter.id));
  return animals.map((animal) => {
    const locationVisible = Boolean(
      animal.location && (ids === null || ids.includes(animal.location.divisionId))
    );
    return {
      ...animal,
      locationId: locationVisible ? animal.locationId : null,
      location: locationVisible ? animal.location : null,
      damId: animal.damId && visibleParents.has(animal.damId) ? animal.damId : null,
      sireId: animal.sireId && visibleParents.has(animal.sireId) ? animal.sireId : null,
      litterId: animal.litterId && visibleLitters.has(animal.litterId) ? animal.litterId : null
    };
  });
}

export async function getAnimal(actor: Actor, animalId: string) {
  const ids = await visibleDivisionIds(actor);
  const animal = await prisma.animal.findUnique({
    where: { id: animalId },
    include: {
      division: { select: { id: true, name: true } },
      location: true,
      breed: true,
      healthEvents: { orderBy: { occurredAt: "desc" } },
      movements: { orderBy: { occurredAt: "desc" } },
      litter: true,
      siredOffspring: {
        where: ids === null ? {} : { divisionId: { in: ids } },
        select: { id: true, tag: true, name: true }
      },
      damOffspring: {
        where: ids === null ? {} : { divisionId: { in: ids } },
        select: { id: true, tag: true, name: true }
      },
      orderItems: {
        where: ids === null ? {} : { order: { divisionId: { in: ids } } },
        include: { order: { select: { id: true, orderNumber: true, status: true } } }
      }
    }
  });
  const found = requireFound(animal, "Animal not found.");
  await assertDivisionAccess(actor, found.divisionId, "READ");
  if (found.location && ids !== null && !ids.includes(found.location.divisionId)) {
    found.location = null;
    found.locationId = null;
  }
  if (found.litter && ids !== null && !ids.includes(found.litter.divisionId)) {
    found.litter = null;
    found.litterId = null;
  }
  const parentIds = [found.damId, found.sireId].filter((id): id is string => Boolean(id));
  if (parentIds.length > 0) {
    const orgId = await actorOrgId(actor);
    const parents = await prisma.animal.findMany({
      where: { id: { in: parentIds }, division: { orgId }, ...(ids === null ? {} : { divisionId: { in: ids } }) },
      select: { id: true }
    });
    const visibleParents = new Set(parents.map((parent) => parent.id));
    found.damId = found.damId && visibleParents.has(found.damId) ? found.damId : null;
    found.sireId = found.sireId && visibleParents.has(found.sireId) ? found.sireId : null;
  }
  const movementLocationIds = [
    ...new Set(
      found.movements.flatMap((movement) => [movement.fromLocationId, movement.toLocationId]).filter((id): id is string => Boolean(id))
    )
  ];
  if (movementLocationIds.length > 0) {
    const orgId = await actorOrgId(actor);
    const locations = await prisma.location.findMany({
      where: { id: { in: movementLocationIds }, division: { orgId } },
      select: { id: true, divisionId: true }
    });
    const visibleLocations = new Set(
      locations.filter((location) => ids === null || ids.includes(location.divisionId)).map((location) => location.id)
    );
    found.movements = found.movements.map((movement) => ({
      ...movement,
      fromLocationId: movement.fromLocationId && visibleLocations.has(movement.fromLocationId) ? movement.fromLocationId : null,
      toLocationId: movement.toLocationId && visibleLocations.has(movement.toLocationId) ? movement.toLocationId : null
    }));
  }

  const orderProductIds = [
    ...new Set(found.orderItems.map((item) => item.productId).filter((id): id is string => Boolean(id)))
  ];
  const visibleOrderProducts = new Set<string>();
  if (orderProductIds.length > 0) {
    const orgId = await actorOrgId(actor);
    const products = await prisma.product.findMany({
      where: { id: { in: orderProductIds }, orgId },
      select: { id: true, divisionId: true }
    });
    for (const product of products) {
      if (ids === null || !product.divisionId || ids.includes(product.divisionId)) {
        visibleOrderProducts.add(product.id);
      }
    }
  }

  const orderCohortIds = [
    ...new Set(found.orderItems.map((item) => item.cohortId).filter((id): id is string => Boolean(id)))
  ];
  const visibleOrderCohorts = new Set<string>();
  if (orderCohortIds.length > 0) {
    const cohorts = await prisma.fishCohort.findMany({
      where: {
        id: { in: orderCohortIds },
        cycle: { unit: { division: { orgId: await actorOrgId(actor) } } }
      },
      select: { id: true, cycle: { select: { unit: { select: { divisionId: true } } } } }
    });
    for (const cohort of cohorts) {
      if (ids === null || ids.includes(cohort.cycle.unit.divisionId)) {
        visibleOrderCohorts.add(cohort.id);
      }
    }
  }

  found.orderItems = found.orderItems.map((item) => ({
    ...item,
    productId: item.productId && visibleOrderProducts.has(item.productId) ? item.productId : null,
    cohortId: item.cohortId && visibleOrderCohorts.has(item.cohortId) ? item.cohortId : null
  }));
  return found;
}

export const healthInput = z.object({
  type: z.enum(["VACCINATION", "TREATMENT", "CHECKUP", "ILLNESS", "INJURY", "DEWORMING", "OTHER"]),
  occurredAt: z.string(),
  description: z.string().trim().min(1).max(2000),
  treatment: z.string().trim().max(2000).optional(),
  vetName: z.string().trim().max(120).optional(),
  cost: z.coerce.number().nonnegative().optional()
});

export async function recordHealthEvent(actor: Actor, animalId: string, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record health events.");
  const animal = requireFound(await prisma.animal.findUnique({ where: { id: animalId } }), "Animal not found.");
  await assertDivisionAccess(actor, animal.divisionId, "WRITE");
  const data = healthInput.parse(input);

  return withAudit(
    (tx) =>
      tx.healthEvent.create({
        data: {
          animalId: animal.id,
          type: data.type,
          occurredAt: parseDate(data.occurredAt, "occurredAt"),
          description: data.description,
          treatment: data.treatment,
          vetName: data.vetName,
          cost: data.cost,
          recordedById: actor.id
        }
      }),
    (event) => ({
      actorId: actor.id,
      action: "animal.health.record",
      entityType: "HealthEvent",
      entityId: event.id,
      divisionId: animal.divisionId,
      context: { animalId: animal.id, type: event.type }
    })
  );
}

export const movementInput = z.object({
  fromLocationId: z.string().optional(),
  toLocationId: z.string().optional(),
  reason: z.string().trim().min(1).max(200),
  occurredAt: z.string().optional(),
  notes: z.string().trim().max(500).optional()
});

export async function recordMovement(actor: Actor, animalId: string, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to move animals.");
  const animal = requireFound(await prisma.animal.findUnique({ where: { id: animalId } }), "Animal not found.");
  await assertDivisionAccess(actor, animal.divisionId, "WRITE");
  const data = movementInput.parse(input);
  if (data.fromLocationId) {
    const location = requireFound(await prisma.location.findUnique({ where: { id: data.fromLocationId } }), "Location not found.");
    if (location.divisionId !== animal.divisionId) throw new ApiError(400, "The source location belongs to another division.");
  }
  if (data.toLocationId) {
    const location = requireFound(await prisma.location.findUnique({ where: { id: data.toLocationId } }), "Location not found.");
    if (location.divisionId !== animal.divisionId) throw new ApiError(400, "The destination location belongs to another division.");
  }

  return withAudit(
    async (tx) => {
      const movement = await tx.animalMovement.create({
        data: {
          animalId: animal.id,
          fromLocationId: data.fromLocationId ?? animal.locationId,
          toLocationId: data.toLocationId,
          reason: data.reason,
          occurredAt: data.occurredAt ? parseDate(data.occurredAt, "occurredAt") : new Date(),
          recordedById: actor.id,
          notes: data.notes
        }
      });
      if (data.toLocationId) {
        await tx.animal.update({ where: { id: animal.id }, data: { locationId: data.toLocationId } });
      }
      return movement;
    },
    (movement) => ({
      actorId: actor.id,
      action: "animal.move",
      entityType: "AnimalMovement",
      entityId: movement.id,
      divisionId: animal.divisionId,
      context: { animalId: animal.id, toLocationId: data.toLocationId ?? null }
    })
  );
}

export const breedingInput = z.object({
  divisionId: z.string().min(1),
  species: speciesEnum,
  damId: z.string().optional(),
  sireId: z.string().optional(),
  occurredAt: z.string(),
  method: z.string().trim().max(80).optional(),
  status: z.enum(["PLANNED", "MATED", "PREGNANT", "BORN", "FAILED"]).optional(),
  expectedBirthAt: z.string().optional(),
  notes: z.string().trim().max(1000).optional()
});

export async function createBreedingEvent(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record breeding events.");
  const data = breedingInput.parse(input);
  await assertDivisionAccess(actor, data.divisionId, "WRITE");
  await validateParentage(data.species, data.sireId, data.damId, data.divisionId);

  return withAudit(
    (tx) =>
      tx.breedingEvent.create({
        data: {
          divisionId: data.divisionId,
          species: data.species,
          damId: data.damId,
          sireId: data.sireId,
          occurredAt: parseDate(data.occurredAt, "occurredAt"),
          method: data.method,
          status: data.status ?? "PLANNED",
          expectedBirthAt: data.expectedBirthAt ? parseDate(data.expectedBirthAt, "expectedBirthAt") : null,
          notes: data.notes,
          recordedById: actor.id
        }
      }),
    (event) => ({
      actorId: actor.id,
      action: "breeding.create",
      entityType: "BreedingEvent",
      entityId: event.id,
      divisionId: event.divisionId,
      context: { species: event.species, damId: event.damId, sireId: event.sireId }
    })
  );
}

export async function listBreedingEvents(actor: Actor, divisionId?: string) {
  if (divisionId) await assertDivisionAccess(actor, divisionId, "READ");
  const ids = await visibleDivisionIds(actor);
  const events = await prisma.breedingEvent.findMany({
    where: divisionId ? { divisionId } : divisionScope(ids),
    orderBy: { occurredAt: "desc" },
    take: 100,
    include: { litters: true }
  });
  const parentIds = [...new Set(events.flatMap((event) => [event.damId, event.sireId]).filter((id): id is string => Boolean(id)))];
  const visibleParents = new Set<string>();
  if (parentIds.length > 0) {
    const orgId = await actorOrgId(actor);
    const parents = await prisma.animal.findMany({
      where: {
        id: { in: parentIds },
        division: { orgId },
        ...(ids === null ? {} : { divisionId: { in: ids } })
      },
      select: { id: true }
    });
    for (const parent of parents) visibleParents.add(parent.id);
  }
  return events.map((event) => ({
    ...event,
    damId: event.damId && visibleParents.has(event.damId) ? event.damId : null,
    sireId: event.sireId && visibleParents.has(event.sireId) ? event.sireId : null,
    litters: ids === null ? event.litters : event.litters.filter((litter) => ids.includes(litter.divisionId))
  }));
}

export const litterInput = z.object({
  divisionId: z.string().min(1),
  breedingEventId: z.string().optional(),
  damId: z.string().optional(),
  sireId: z.string().optional(),
  bornAt: z.string(),
  totalBorn: z.coerce.number().int().min(1).max(1000),
  bornAlive: z.coerce.number().int().min(0).max(1000),
  stillborn: z.coerce.number().int().min(0).max(1000).optional(),
  weaned: z.coerce.number().int().min(0).max(1000).optional(),
  weanedAt: z.string().optional(),
  notes: z.string().trim().max(1000).optional(),
  puppies: z
    .array(
      z.object({
        tag: z.string().trim().min(1).max(40),
        name: z.string().trim().max(80).optional(),
        sex: sexEnum.optional(),
        price: z.coerce.number().nonnegative().optional(),
        ownerType: ownerTypeEnum.optional(),
        ownerName: z.string().trim().max(120).optional()
      })
    )
    .max(50)
    .optional()
});

export async function createLitter(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record litters.");
  const data = litterInput.parse(input);
  await assertDivisionAccess(actor, data.divisionId, "WRITE");

  const stillborn = data.stillborn ?? data.totalBorn - data.bornAlive;
  if (data.bornAlive + stillborn !== data.totalBorn) {
    throw new ApiError(400, "Born alive plus stillborn must equal the total born.");
  }
  if ((data.weaned ?? 0) > data.bornAlive) throw new ApiError(400, "Weaned cannot exceed born alive.");

  if (data.breedingEventId) {
    const event = requireFound(
      await prisma.breedingEvent.findUnique({ where: { id: data.breedingEventId } }),
      "Breeding event not found."
    );
    await assertDivisionAccess(actor, event.divisionId, "READ");
    if (event.divisionId !== data.divisionId) {
      throw new ApiError(400, "The breeding event belongs to another division.");
    }
  }

  let species: "RABBIT" | "DOG" | "FISH" | "POULTRY" | "OTHER" = "RABBIT";
  if (data.damId) {
    const dam = requireFound(await prisma.animal.findUnique({ where: { id: data.damId } }), "Dam not found.");
    species = dam.species;
    if (dam.divisionId !== data.divisionId) throw new ApiError(400, "The dam belongs to another division.");
  }
  if (data.sireId) {
    const sire = requireFound(await prisma.animal.findUnique({ where: { id: data.sireId } }), "Sire not found.");
    if (sire.divisionId !== data.divisionId) throw new ApiError(400, "The sire belongs to another division.");
  }
  if (data.puppies && data.puppies.length > data.bornAlive) {
    throw new ApiError(400, "More puppies were listed than were born alive.");
  }

  const litter = await withTransaction(async (tx) => {
    const created = await tx.litter.create({
      data: {
        divisionId: data.divisionId,
        breedingEventId: data.breedingEventId,
        damId: data.damId,
        sireId: data.sireId,
        bornAt: parseDate(data.bornAt, "bornAt"),
        totalBorn: data.totalBorn,
        bornAlive: data.bornAlive,
        stillborn,
        weaned: data.weaned ?? 0,
        weanedAt: data.weanedAt ? parseDate(data.weanedAt, "weanedAt") : null,
        notes: data.notes
      }
    });
    for (const puppy of data.puppies ?? []) {
      await tx.animal.create({
        data: {
          divisionId: data.divisionId,
          species,
          tag: puppy.tag,
          name: puppy.name,
          sex: puppy.sex ?? "UNKNOWN",
          status: "GROWER",
          forSale: true,
          price: puppy.price,
          ownerType: puppy.ownerType ?? "UNKNOWN",
          ownerName: puppy.ownerName,
          damId: data.damId,
          sireId: data.sireId,
          litterId: created.id,
          createdById: actor.id
        }
      });
    }
    await recordAudit(
      {
        actorId: actor.id,
        action: "litter.create",
        entityType: "Litter",
        entityId: created.id,
        divisionId: created.divisionId,
        context: { totalBorn: created.totalBorn, bornAlive: created.bornAlive, stillborn: created.stillborn }
      },
      tx
    );
    return created;
  });

  return litter;
}

export const groupInput = z.object({
  divisionId: z.string().min(1),
  locationId: z.string().optional(),
  species: speciesEnum,
  label: z.string().trim().min(1).max(80),
  count: z.coerce.number().int().min(0).max(100000),
  avgWeightKg: z.coerce.number().nonnegative().optional(),
  availableForSale: z.boolean().optional(),
  pricePerUnit: z.coerce.number().nonnegative().optional(),
  notes: z.string().trim().max(1000).optional()
});

export async function createAnimalGroup(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record stock groups.");
  const data = groupInput.parse(input);
  await assertDivisionAccess(actor, data.divisionId, "WRITE");
  if (data.locationId) {
    const location = requireFound(await prisma.location.findUnique({ where: { id: data.locationId } }), "Location not found.");
    if (location.divisionId !== data.divisionId) throw new ApiError(400, "The location belongs to another division.");
  }
  return withAudit(
    (tx) =>
      tx.animalGroup.create({
        data: {
          divisionId: data.divisionId,
          locationId: data.locationId,
          species: data.species,
          label: data.label,
          count: data.count,
          avgWeightKg: data.avgWeightKg,
          availableForSale: data.availableForSale ?? false,
          pricePerUnit: data.pricePerUnit,
          notes: data.notes
        }
      }),
    (group) => ({
      actorId: actor.id,
      action: "animal_group.create",
      entityType: "AnimalGroup",
      entityId: group.id,
      divisionId: group.divisionId,
      context: { label: group.label, count: group.count }
    })
  );
}

export async function listAnimalGroups(actor: Actor, divisionId?: string) {
  if (divisionId) await assertDivisionAccess(actor, divisionId, "READ");
  const ids = await visibleDivisionIds(actor);
  const groups = await prisma.animalGroup.findMany({
    where: divisionId ? { divisionId } : divisionScope(ids),
    orderBy: { createdAt: "desc" },
    include: { division: { select: { id: true, name: true } }, breed: true }
  });
  const locationIds = [...new Set(groups.map((group) => group.locationId).filter((id): id is string => Boolean(id)))];
  const locations =
    locationIds.length === 0
      ? []
      : await prisma.location.findMany({
          where: {
            id: { in: locationIds },
            division: { orgId: await actorOrgId(actor) },
            ...(ids === null ? {} : { divisionId: { in: ids } })
          },
          select: { id: true }
        });
  const visibleLocations = new Set(locations.map((location) => location.id));
  return groups.map((group) => ({
    ...group,
    locationId: group.locationId && visibleLocations.has(group.locationId) ? group.locationId : null
  }));
}
