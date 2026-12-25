import { createHash } from 'node:crypto';
import { blockReason, isOpen, etaMinutes, type Profile } from './rules';

export type Q = (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;
/** tx must run fn inside one database transaction and roll back if it throws. */
export type DB = { tx<T>(fn: (q: Q) => Promise<T>): Promise<T> };

export class AppError extends Error {
  code: string;
  constructor(code: string, message = code) { super(message); this.code = code; }
}

const HIGH_VALUE = 2000;
const fail = (code: string, message?: string): never => { throw new AppError(code, message); };

async function userOf(q: Q, id: string) {
  // the row lock makes one user's cart changes and orders run one at a time
  const u = (await q('select * from users where id=$1 for update', [id])).rows[0];
  return u as (Profile & { lat: number; lng: number; city: string; budget: number }) ?? fail('NO_USER');
}

async function cartOf(q: Q, userId: string) {
  const items = (await q(
    `select d.*, ci.qty from cart_items ci join dishes d on d.id=ci.dish_id
     where ci.user_id=$1 order by d.id`, [userId])).rows;
  const r = (await q(
    `select r.* from carts c join restaurants r on r.id=c.restaurant_id where c.user_id=$1`,
    [userId])).rows[0];
  const total = items.reduce((s, i) => s + i.price * i.qty, 0);
  return { restaurant: r, items, total };
}

const view = (c: Awaited<ReturnType<typeof cartOf>>) => ({
  restaurant: c.restaurant ? { id: c.restaurant.id, name: c.restaurant.name } : null,
  items: c.items.map(i => ({ dish_id: i.id, name: i.name, qty: i.qty, price: i.price })),
  total: c.total,
});

const hashCart = (c: Awaited<ReturnType<typeof cartOf>>) => createHash('sha256')
  .update(JSON.stringify([c.restaurant?.id, c.items.map(i => [i.id, i.qty, i.price])]))
  .digest('hex');

/** Every rule is checked again right before preview and before placing. */
function assertOrderable(u: Profile, c: Awaited<ReturnType<typeof cartOf>>) {
  if (!c.items.length) fail('EMPTY_CART');
  if (!isOpen(c.restaurant)) fail('RESTAURANT_CLOSED');
  for (const i of c.items) {
    const why = blockReason(u, i);
    if (why) fail(why, `${i.name} is not allowed for this profile`);
  }
}

export type Filters = {
  cuisine?: string; veg?: boolean; max_price?: number; min_rating?: number;
  max_eta?: number; min_spice?: number; query?: string;
};

export const searchRestaurants = (db: DB, userId: string, f: Filters) => db.tx(async q => {
  const u = await userOf(q, userId);
  const rows = (await q(
    `select d.id dish_id, d.name, d.price, d.spice_level, d.veg_type, d.jain_friendly,
            d.allergens, d.prep_minutes, d.rating dish_rating,
            r.id restaurant_id, r.name restaurant, r.cuisine, r.rating, r.lat, r.lng,
            r.open_hours, r.is_open
     from dishes d join restaurants r on r.id=d.restaurant_id where r.city=$1`, [u.city])).rows;
  const found = new Map<string, any>();
  // diet and allergens come from the profile, so words like "jain" must not filter dish names
  const text = (f.query ?? '').toLowerCase()
    .replace(/\b(jain|[a-z]+[- ]free|food|lunch|dinner|meals?)\b/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^desserts?$/, 'dessert');
  const hits = rows
    .map(d => ({ ...d, eta: etaMinutes(d.prep_minutes, d, u) }))
    .filter(d => isOpen(d) && !blockReason(u, d)
      && (!f.cuisine || d.cuisine.toLowerCase() === f.cuisine.toLowerCase())
      && (!f.veg || d.veg_type === 'veg')
      && d.price <= (f.max_price ?? Infinity)
      && Number(d.rating) >= (f.min_rating ?? 0)
      && d.eta <= (f.max_eta ?? Infinity)
      && d.spice_level >= (f.min_spice ?? 0)
      && (!text || `${d.name} ${d.restaurant} ${d.cuisine}`.toLowerCase().includes(text)))
    .sort((a, b) => b.rating - a.rating || a.price - b.price);
  for (const d of hits) {
    const r = found.get(d.restaurant_id) ?? { restaurant_id: d.restaurant_id,
      name: d.restaurant, cuisine: d.cuisine, rating: Number(d.rating), dishes: [] };
    if (r.dishes.length < 3) r.dishes.push({ dish_id: d.dish_id, name: d.name,
      price: d.price, spice_level: d.spice_level, eta_minutes: d.eta });
    found.set(d.restaurant_id, r);
  }
  return { restaurants: [...found.values()].slice(0, 8) };
});

export const getMenu = (db: DB, userId: string, restaurantId: string) => db.tx(async q => {
  const u = await userOf(q, userId);
  const r = (await q('select * from restaurants where id=$1 and city=$2',
    [restaurantId, u.city])).rows[0] ?? fail('NOT_FOUND');
  const dishes = (await q('select * from dishes where restaurant_id=$1 order by id', [r.id])).rows;
  return {
    restaurant: { id: r.id, name: r.name, open: isOpen(r) }, // description is never returned
    dishes: dishes.filter(d => !blockReason(u, d)).map(d => ({ dish_id: d.id, name: d.name,
      price: d.price, spice_level: d.spice_level, allergens: d.allergens,
      eta_minutes: etaMinutes(d.prep_minutes, r, u) })),
  };
});

/** qty is the final quantity for this dish. 0 removes it. */
export const addToCart = (db: DB, userId: string, dishId: string, qty: number, replaceCart = false,
  increment = false) =>
  db.tx(async q => {
    const u = await userOf(q, userId);
    if (increment) { // group orders add on top; read inside the same locked transaction
      qty += (await cartOf(q, userId)).items.find(i => i.id === dishId)?.qty ?? 0;
    }
    if (!Number.isInteger(qty) || qty < 0 || qty > 50) fail('BAD_QTY');
    const d = (await q(
      `select d.*, r.is_open, r.open_hours, r.city from dishes d
       join restaurants r on r.id=d.restaurant_id where d.id=$1`, [dishId])).rows[0];
    if (!d || d.city !== u.city) fail('NOT_FOUND');
    if (qty === 0) {
      await q('delete from cart_items where user_id=$1 and dish_id=$2', [userId, dishId]);
      await q(`delete from carts where user_id=$1
               and not exists (select 1 from cart_items where user_id=$1)`, [userId]);
    } else {
      const why = blockReason(u, d);
      if (why) fail(why);
      if (!isOpen(d)) fail('RESTAURANT_CLOSED');
      const cart = await cartOf(q, userId);
      if (cart.restaurant && cart.restaurant.id !== d.restaurant_id) {
        if (!replaceCart) fail('DIFFERENT_RESTAURANT', 'Ask the user before replacing the cart');
        await q('delete from carts where user_id=$1', [userId]);
      }
      await q(`insert into carts values ($1,$2) on conflict (user_id) do nothing`,
        [userId, d.restaurant_id]);
      await q(`insert into cart_items values ($1,$2,$3)
               on conflict (user_id,dish_id) do update set qty=$3`, [userId, dishId, qty]);
    }
    return view(await cartOf(q, userId));
  });

export const viewCart = (db: DB, userId: string) =>
  db.tx(async q => view(await cartOf(q, userId)));

export const previewOrder = (db: DB, userId: string) => db.tx(async q => {
  const u = await userOf(q, userId);
  const c = await cartOf(q, userId);
  assertOrderable(u, c);
  const row = (await q(
    `insert into confirmations (user_id,cart_hash,total,expires_at)
     values ($1,$2,$3, now() + interval '5 minutes') returning id, expires_at`,
    [userId, hashCart(c), c.total])).rows[0];
  return { ...view(c), confirmation_id: row.id as string, expires_at: row.expires_at,
    eta_minutes: Math.max(...c.items.map(i => etaMinutes(i.prep_minutes, c.restaurant, u))),
    over_budget: c.total > u.budget, needs_high_value_confirmation: c.total > HIGH_VALUE };
});

/**
 * Above Rs 2000 one call can never place the order: the first call only returns a second
 * confirmation id (marked "hv:"), and a second call with that id places it.
 */
export const placeOrder = async (db: DB, userId: string, confirmationId: string, confirmHighValue = false) => {
  const result = await db.tx(async q => {
    const u = await userOf(q, userId);
    if (!/^[0-9a-f-]{36}$/i.test(confirmationId)) fail('INVALID_CONFIRMATION');
    const conf = (await q(
      `update confirmations set used_at=now()
       where id=$1 and user_id=$2 and used_at is null and expires_at > now() returning *`,
      [confirmationId, userId])).rows[0] ?? fail('INVALID_CONFIRMATION');
    const c = await cartOf(q, userId);
    assertOrderable(u, c);
    const secondStep = conf.cart_hash.startsWith('hv:');
    if (hashCart(c) !== conf.cart_hash.replace(/^hv:/, '')) fail('CART_CHANGED', 'Run preview_order again');
    if (c.total > HIGH_VALUE && !secondStep) {
      const next = (await q(
        `insert into confirmations (user_id,cart_hash,total,expires_at)
         values ($1,$2,$3, now() + interval '5 minutes') returning id`,
        [userId, `hv:${hashCart(c)}`, c.total])).rows[0];
      return { askAgain: next.id as string, total: c.total }; // returned, so the new id is committed
    }
    if (c.total > HIGH_VALUE && !confirmHighValue) fail('HIGH_VALUE_NOT_CONFIRMED');
    const eta = Math.max(...c.items.map(i => etaMinutes(i.prep_minutes, c.restaurant, u)));
    const o = (await q(
      `insert into orders (user_id,restaurant_id,confirmation_id,items,total,eta_minutes)
       values ($1,$2,$3,$4,$5,$6) returning id`,
      [userId, c.restaurant.id, conf.id, JSON.stringify(view(c).items), c.total, eta])).rows[0];
    await q('delete from carts where user_id=$1', [userId]);
    return { order_id: o.id as string, status: 'PLACED', total: c.total, eta_minutes: eta };
  });
  if ('askAgain' in result) {
    throw new AppError('HIGH_VALUE_NOT_CONFIRMED', `Total Rs ${result.total} is above Rs ${HIGH_VALUE}. `
      + `Ask the user again. Only after a new yes, call place_order with confirmation_id ${result.askAgain} `
      + 'and confirm_high_value true.');
  }
  return result;
};

// The simulator: status is derived from the order's age, so no background timer is needed.
function statusOf(o: any): string {
  if (o.cancelled_at) return 'CANCELLED';
  // SIM_SPEED=20 makes the simulator 20x faster, for demos only
  const speed = Number(process.env.SIM_SPEED) || 1;
  const done = (Date.now() - new Date(o.placed_at).getTime()) * speed / 60_000 / o.eta_minutes;
  return done < 0.05 ? 'PLACED' : done < 0.15 ? 'ACCEPTED' : done < 0.6 ? 'PREPARING'
    : done < 1 ? 'OUT_FOR_DELIVERY' : 'DELIVERED';
}

async function orderOf(q: Q, userId: string, orderId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) fail('NOT_FOUND');
  return (await q('select * from orders where id=$1 and user_id=$2', [orderId, userId])).rows[0]
    ?? fail('NOT_FOUND');
}

export const trackOrder = (db: DB, userId: string, orderId: string) => db.tx(async q => {
  const o = await orderOf(q, userId, orderId);
  return { order_id: orderId, status: statusOf(o), eta_minutes: o.eta_minutes as number };
});

export const cancelOrder = (db: DB, userId: string, orderId: string) => db.tx(async q => {
  await userOf(q, userId);
  const o = await orderOf(q, userId, orderId);
  if (!['PLACED', 'ACCEPTED'].includes(statusOf(o))) fail('TOO_LATE_TO_CANCEL');
  await q('update orders set cancelled_at=now() where id=$1', [orderId]);
  return { order_id: orderId, status: 'CANCELLED' };
});

/** The user's latest orders, used by Genie for "my usual". */
export const recentOrders = (db: DB, userId: string) => db.tx(async q => (await q(
  `select r.name restaurant, o.items, o.placed_at from orders o
   join restaurants r on r.id=o.restaurant_id
   where o.user_id=$1 and o.cancelled_at is null order by o.placed_at desc limit 5`, [userId])).rows);
