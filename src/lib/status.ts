import type { Tone } from "@/components/ui";

export function statusTone(status: string): Tone {
  switch (status) {
    case "FULFILLED":
    case "PAID":
    case "RESOLVED":
    case "VERIFIED":
    case "COMPLETED":
    case "REVIEWED":
    case "AVAILABLE":
      return "ok";
    case "CANCELLED":
    case "DISPUTED":
    case "ABORTED":
    case "FAILED":
    case "DEAD":
    case "SOLD":
      return "danger";
    case "PARTIALLY_PAID":
    case "RESERVATION":
    case "CONFIRMED":
    case "OPEN":
    case "PENDING":
    case "IN_PROGRESS":
    case "SUBMITTED":
    case "QUARANTINE":
    case "RESERVED":
    case "IN_TRANSIT":
      return "warn";
    case "ENQUIRY":
    case "RECORDED":
    case "PLANNED":
    case "BREEDING":
    case "GROWER":
      return "info";
    default:
      return "neutral";
  }
}

export function orderStageIndex(status: string): number {
  const stages = ["ENQUIRY", "RESERVATION", "CONFIRMED", "PARTIALLY_PAID", "PAID", "FULFILLED"];
  const index = stages.indexOf(status);
  return index === -1 ? 0 : index;
}

export const ORDER_STAGES = ["Enquiry", "Reservation", "Confirmed", "Part paid", "Paid", "Fulfilled"] as const;
