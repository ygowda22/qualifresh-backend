// ═══════════════════════════════════════════════════════════
//  Cities for the admin sales dashboard — the ONE list. Adding a city = one entry here.
//  City is free text at checkout, so an order belongs to the FIRST city below whose alias appears
//  anywhere in it (case-insensitive "contains", e.g. "Pune 411001", "Powai,Mumbai", "South Mumbal").
//  Anything that matches no alias is "Other". The dashboard's City filter = All + this list + Other.
// ═══════════════════════════════════════════════════════════

export interface CityDef { key: string; label: string; aliases: string[] }

export const CITY_CONFIG: CityDef[] = [
  // aliases include common typos / old names (owner, 06-12-2026): pnue, puen, poona · mumbal, mumabi, bombay
  { key: "pune", label: "Pune", aliases: ["pune", "pnue", "puen", "poona", "gahunje", "haveli"] },
  { key: "mumbai", label: "Mumbai", aliases: ["mumbai", "mumbal", "mumabi", "bombay", "navi mumbai", "powai", "lower parel"] },
];

export const OTHER_CITY = { key: "other", label: "Other" } as const;

/** Key of the city an order's free-text city belongs to, or "other". */
export function cityKeyOf(city: unknown, cities: CityDef[] = CITY_CONFIG): string {
  const c = String(city ?? "").trim().toLowerCase();
  if (!c) return OTHER_CITY.key;
  return cities.find(d => d.aliases.some(a => c.includes(a.toLowerCase())))?.key ?? OTHER_CITY.key;
}

/** Display name of a city key from the list ("Pune", "Mumbai", "Other"). */
export function cityLabel(key: string, cities: CityDef[] = CITY_CONFIG): string {
  return cities.find(d => d.key === key)?.label ?? OTHER_CITY.label;
}
