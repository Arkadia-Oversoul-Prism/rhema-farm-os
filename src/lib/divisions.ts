export type DivisionLike = { id: string; name: string; code: string };

/** Maps a division to the workspace that actually operates it. */
export function divisionHref(name: string): string {
  if (/rabbit/i.test(name)) return "/operations/rabbitry";
  if (/fish|aqua/i.test(name)) return "/operations/aquaculture";
  if (/dog|canine|kennel/i.test(name)) return "/operations/canine";
  if (/feed|mill/i.test(name)) return "/operations/feed";
  if (/shop|sales|market|store/i.test(name)) return "/sales";
  return "/operations";
}

export function divisionIcon(name: string): string {
  if (/rabbit/i.test(name)) return "🐇";
  if (/fish|aqua/i.test(name)) return "🐟";
  if (/dog|canine|kennel/i.test(name)) return "🐕";
  if (/feed|mill/i.test(name)) return "🌾";
  if (/shop|sales|market|store/i.test(name)) return "🧾";
  return "◇";
}

export function divisionByName<T extends { name: string }>(divisions: T[], pattern: RegExp): T | undefined {
  return divisions.find((division) => pattern.test(division.name));
}
