export type ImportFieldType = "string" | "number" | "int" | "boolean" | "date" | "enum";

export type ImportField = {
  field: string;
  type: ImportFieldType;
  required?: boolean;
  values?: string[];
  max?: number;
  hint?: string;
};

export type ImportSpec = {
  entity: string;
  label: string;
  divisionBound: boolean;
  fields: ImportField[];
  naturalKey: string[];
  updateSupported: boolean;
};

const SPECIES = ["RABBIT", "DOG", "FISH", "POULTRY", "OTHER"];
const SEX = ["MALE", "FEMALE", "UNKNOWN"];
const ANIMAL_STATUS = ["AVAILABLE", "RESERVED", "BREEDING", "GROWER", "SOLD", "DECEASED", "QUARANTINE"];
const OWNER_TYPE = ["COMPANY", "INDIVIDUAL", "FAMILY", "CHURCH", "SHARED", "RENTAL", "UNKNOWN"];

export const IMPORT_SPECS: Record<string, ImportSpec> = {
  animal: {
    entity: "animal",
    label: "Animals",
    divisionBound: true,
    naturalKey: ["divisionCode", "tag"],
    updateSupported: true,
    fields: [
      { field: "divisionCode", type: "string", required: true, hint: "Division code such as RAB, AQUA, K9." },
      { field: "tag", type: "string", required: true, max: 40 },
      { field: "species", type: "enum", required: true, values: SPECIES },
      { field: "sex", type: "enum", values: SEX },
      { field: "status", type: "enum", values: ANIMAL_STATUS },
      { field: "dateOfBirth", type: "date" },
      { field: "breedName", type: "string", max: 60 },
      { field: "name", type: "string", max: 80 },
      { field: "forSale", type: "boolean" },
      { field: "price", type: "number" },
      { field: "ownerType", type: "enum", values: OWNER_TYPE },
      { field: "ownerName", type: "string", max: 120 },
      { field: "custodianName", type: "string", max: 120 },
      { field: "notes", type: "string", max: 2000 }
    ]
  },
  animal_group: {
    entity: "animal_group",
    label: "Animal groups",
    divisionBound: true,
    naturalKey: ["divisionCode", "label"],
    updateSupported: false,
    fields: [
      { field: "divisionCode", type: "string", required: true },
      { field: "label", type: "string", required: true, max: 80 },
      { field: "species", type: "enum", required: true, values: SPECIES },
      { field: "count", type: "int", required: true },
      { field: "avgWeightKg", type: "number" },
      { field: "pricePerUnit", type: "number" },
      { field: "availableForSale", type: "boolean" },
      { field: "breedName", type: "string", max: 60 },
      { field: "notes", type: "string", max: 1000 }
    ]
  },
  ingredient: {
    entity: "ingredient",
    label: "Feed ingredients",
    divisionBound: false,
    naturalKey: ["name"],
    updateSupported: false,
    fields: [
      { field: "name", type: "string", required: true, max: 80 },
      { field: "unit", type: "string", max: 20 },
      { field: "reorderLevel", type: "number" },
      { field: "supplierName", type: "string", max: 120 },
      { field: "notes", type: "string", max: 500 }
    ]
  },
  customer: {
    entity: "customer",
    label: "Customers",
    divisionBound: false,
    naturalKey: ["name"],
    updateSupported: false,
    fields: [
      { field: "name", type: "string", required: true, max: 120 },
      { field: "phone", type: "string", max: 40 },
      { field: "email", type: "string", max: 160 },
      { field: "address", type: "string", max: 300 },
      { field: "notes", type: "string", max: 500 }
    ]
  },
  asset: {
    entity: "asset",
    label: "Assets",
    divisionBound: true,
    naturalKey: ["divisionCode", "name"],
    updateSupported: true,
    fields: [
      { field: "divisionCode", type: "string", required: true },
      { field: "name", type: "string", required: true, max: 120 },
      { field: "category", type: "string", required: true, max: 60 },
      { field: "identifier", type: "string", max: 80 },
      { field: "ownerType", type: "enum", values: OWNER_TYPE },
      { field: "ownerName", type: "string", max: 160 },
      { field: "custodianName", type: "string", max: 160 },
      { field: "useAuthority", type: "string", max: 300 },
      { field: "ownershipEvidence", type: "string", max: 1000 },
      { field: "notes", type: "string", max: 1000 }
    ]
  },
  task: {
    entity: "task",
    label: "Tasks",
    divisionBound: true,
    naturalKey: ["divisionCode", "title"],
    updateSupported: false,
    fields: [
      { field: "divisionCode", type: "string", required: true },
      { field: "title", type: "string", required: true, max: 200 },
      { field: "description", type: "string", max: 2000 },
      { field: "dueAt", type: "date" },
      { field: "assignedToEmail", type: "string", max: 160 }
    ]
  }
};

export function importSpec(entityName: string): ImportSpec {
  const spec = IMPORT_SPECS[entityName];
  if (!spec) throw new Error(`No import specification exists for "${entityName}".`);
  return spec;
}

export function targetFields(spec: ImportSpec): string[] {
  return spec.fields.map((field) => field.field);
}
