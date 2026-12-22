# Audit mutation inventory

Every service-layer write operation, its transaction boundary and its audit event.
Generated from `src/lib/services`; `tests/unit/audit-coverage.test.ts` fails if a
writing function lacks a transaction-bound audit event or the action list changes.

| Service | Function | Entities written | Transaction boundary | Audit action | Rolls back on audit failure |
| --- | --- | --- | --- | --- | --- |
| animals | resolveBreed | Breed | inside withAudit callback | caller: animal.create / animal.update | Yes, with caller |
| animals | createAnimal | animal | withAudit (one transaction) | animal.create | Yes |
| animals | updateAnimal | animal | withAudit (one transaction) | animal.update | Yes |
| animals | recordHealthEvent | healthEvent | withAudit (one transaction) | animal.health.record | Yes |
| animals | recordMovement | animal, animalMovement | withAudit (one transaction) | animal.move | Yes |
| animals | createBreedingEvent | breedingEvent | withAudit (one transaction) | breeding.create | Yes |
| animals | createLitter | animal, litter | prisma.$transaction + recordAudit(tx) | litter.create | Yes |
| animals | createAnimalGroup | animalGroup | withAudit (one transaction) | animal_group.create | Yes |
| aquaculture | createUnit | aquacultureUnit | withAudit (one transaction) | aqua.unit.create | Yes |
| aquaculture | createCycle | aquacultureCycle | withAudit (one transaction) | aqua.cycle.create | Yes |
| aquaculture | createCohort | fishCohort | withAudit (one transaction) | aqua.cohort.create | Yes |
| aquaculture | recordObservation | aquacultureObservation | withAudit (one transaction) | aqua.observation.record | Yes |
| aquaculture | recordMortality | fishCohort, mortalityRecord | withSerializable + recordAudit(tx) | aqua.mortality.record | Yes |
| aquaculture | recordCohortRecount | fishCohort, aquacultureCohortRecount | withSerializable + recordAudit(tx) | aqua.recount.record | Yes |
| aquaculture | recordInspection | aquacultureInspection, mortalityRecord, fishCohort | withSerializable + recordAudit(tx) | aqua.inspection.record + aqua.mortality.record | Yes |
| aquaculture | recordFeedingEvent | aquacultureFeedingEvent | withSerializable + recordAudit(tx) | aqua.feeding.record | Yes |
| aquaculture | recordTreatment | aquacultureTreatment | withSerializable + recordAudit(tx) | aqua.treatment.record | Yes |
| aquaculture | recordIncidentEvidence | aquacultureIncident (evidence link), media | withSerializable + recordAudit(tx) | aqua.incident.evidence.attach | Yes; staged media discarded on failure |
| aquaculture | createIncident | aquacultureIncident | withAudit (one transaction) | aqua.incident.open | Yes |
| aquaculture | updateIncident | aquacultureIncident | withAudit (one transaction) | aqua.incident.update | Yes |
| assets | createAsset | asset | withAudit (one transaction) | asset.create | Yes |
| assets | updateAsset | asset | withAudit (one transaction) | asset.update | Yes |
| assets | verifyAsset | asset | withAudit (one transaction) | asset.verify | Yes |
| assets | createAgreement | assetUseAgreement | withAudit (one transaction) | asset.agreement.create | Yes |
| feed | createSupplier | supplier | withAudit (one transaction) | supplier.create | Yes |
| feed | createIngredient | ingredient | withAudit (one transaction) | ingredient.create | Yes |
| feed | recordIngredientStock | stockMovement | withSerializable + recordAudit(tx) | ingredient.stock.record | Yes |
| feed | createRecipe | recipe | withAudit (one transaction) | recipe.create | Yes |
| feed | createBatch | batchIngredient, productionBatch, stockMovement | withSerializable + recordAudit(tx) | batch.create | Yes |
| feed | completeBatch | finishedGood, productionBatch, qualityRecord, stockMovement | withSerializable + recordAudit(tx) | batch.complete | Yes |
| finance | createCategory | financialCategory | withAudit (one transaction) | finance.category.create | Yes |
| finance | createTransaction | financialAccount, transaction | withAudit (one transaction) | finance.transaction.create | Yes |
| finance | reviewTransaction | transaction | withAudit (one transaction) | finance.transaction.review | Yes |
| finance | reverseTransaction | transaction | withAudit (one transaction) | finance.transaction.reverse | Yes |
| media | createMedia | media | withAudit (one transaction) | media.upload | Yes |
| media | discardMedia | media | withSerializable + recordAudit(tx) | media.discard | Yes |
| organisation | createDivision | division | withAudit (one transaction) | division.create | Yes |
| organisation | createLocation | location | withAudit (one transaction) | location.create | Yes |
| organisation | createUser | user | withAudit (one transaction) | user.create | Yes |
| organisation | grantDivisionAccess | divisionAccess | withAudit (one transaction) | division.access.grant | Yes |
| reports | createDailyReport | dailyReport | withAudit (one transaction) | daily_report.submit | Yes |
| reports | reviewDailyReport | dailyReport | withAudit (one transaction) | daily_report.review | Yes |
| reports | createTask | task | withAudit (one transaction) | task.create | Yes |
| reports | completeTask | task | withAudit (one transaction) | task.complete | Yes |
| sales | createCustomer | customer | withAudit (one transaction) | customer.create | Yes |
| sales | createProduct | finishedGood, product | withAudit (one transaction) | product.create | Yes |
| sales | createOrder | animal, order | withSerializable + recordAudit(tx) | order.create | Yes |
| sales | addPayment | financialAccount, financialCategory, order, payment, transaction | withSerializable + recordAudit(tx) | order.payment.record | Yes |
| sales | fulfilWithinTransaction | Order, Animal, AnimalMovement, FishCohort, StockMovement | caller's withSerializable | caller: order.fulfil / order.delivery.record | Yes, with caller |
| sales | recordDelivery | delivery | withSerializable + recordAudit(tx) | order.delivery.record | Yes |
| sales | cancelOrder | animal, order | withSerializable + recordAudit(tx) | order.cancel | Yes |

`fulfilWithinTransaction` and `resolveBreed` are internal helpers. They write only inside a
caller's audited transaction and are listed above with their caller's audit action.
