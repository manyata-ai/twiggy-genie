export type Profile = { diet: 'veg'|'jain'|'eggetarian'|'nonveg'; allergens: string[] };
export type Dish = { veg_type: 'veg'|'egg'|'nonveg'; jain_friendly: boolean; allergens: string[] };

/** Returns the reason a dish is blocked, or null if it is allowed. */
export function blockReason(p: Profile, d: Dish): string | null {
  const hit = d.allergens.find(a => p.allergens.includes(a));
  if (hit) return `ALLERGEN:${hit}`;
  if (p.diet === 'veg' && d.veg_type !== 'veg') return 'DIET:veg';
  if (p.diet === 'jain' && (d.veg_type !== 'veg' || !d.jain_friendly)) return 'DIET:jain';
  if (p.diet === 'eggetarian' && d.veg_type === 'nonveg') return 'DIET:eggetarian';
  return null;
}

/** Handles windows that cross midnight (18:00-02:00). Always uses India time. */
export function isOpen(r: { is_open: boolean; open_hours: string }, now = new Date()): boolean {
  if (!r.is_open) return false;
  const ist = new Date(now.getTime() + 330 * 60_000);
  const t = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const [a, b] = r.open_hours.split('-').map(s => {
    const [h, m] = s.split(':').map(Number);
    return h * 60 + m;
  });
  return a <= b ? t >= a && t < b : t >= a || t < b;
}

type Point = { lat: number; lng: number };
/** Assumption: 20 km/h average city speed, i.e. 3 minutes per km. */
export function etaMinutes(prep: number, from: Point, to: Point): number {
  const rad = (x: number) => (x * Math.PI) / 180;
  const h = Math.sin(rad(to.lat - from.lat) / 2) ** 2 +
    Math.cos(rad(from.lat)) * Math.cos(rad(to.lat)) * Math.sin(rad(to.lng - from.lng) / 2) ** 2;
  return Math.ceil(prep + 2 * 6371 * Math.asin(Math.sqrt(h)) * 3);
}
