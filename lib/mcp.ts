import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import * as s from './services';

const str = z.string(), num = z.number();
const cart = {
  restaurant: z.object({ id: str, name: str }).nullable(),
  items: z.array(z.object({ dish_id: str, name: str, qty: num, price: num })),
  total: num,
};
const dish = { dish_id: str, name: str, price: num, spice_level: num, eta_minutes: num };
const order = { order_id: str, status: str };

export function buildMcp(db: s.DB, userId: string) {
  const server = new McpServer({ name: 'twiggy', version: '1.0.0' });
  const tool = <T extends z.ZodRawShape>(name: string, description: string, input: T,
    output: z.ZodRawShape, run: (a: any) => Promise<any>) =>
    server.registerTool(name,
      { description, inputSchema: z.object(input), outputSchema: z.object(output) },
      (async (args: any) => {
        try {
          const data = await run(args);
          return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
        } catch (e) {
          if (!(e instanceof s.AppError)) console.error(e);
          const text = e instanceof s.AppError ? `${e.code}: ${e.message}` : 'INTERNAL_ERROR';
          return { content: [{ type: 'text', text }], isError: true };
        }
      }) as any);

  tool('search_restaurants',
    'Search open restaurants in the user city. Diet and allergens are applied automatically, so never put them in query. query matches dish, restaurant or cuisine names.',
    { query: str.optional(), cuisine: str.optional(), veg: z.boolean().optional(),
      max_price: num.optional(), min_rating: num.optional(), max_eta: num.optional(),
      min_spice: num.optional() },
    { restaurants: z.array(z.object({ restaurant_id: str, name: str, cuisine: str, rating: num,
      dishes: z.array(z.object(dish)) })) },
    a => s.searchRestaurants(db, userId, a));
  tool('get_menu', 'Menu of one restaurant, limited to dishes this user may eat.',
    { restaurant_id: str },
    { restaurant: z.object({ id: str, name: str, open: z.boolean() }),
      dishes: z.array(z.object({ ...dish, allergens: z.array(str) })) },
    a => s.getMenu(db, userId, a.restaurant_id));
  tool('add_to_cart',
    'Set the final quantity of a dish in the cart (0 removes). Set replace_cart only after the user agrees.',
    { dish_id: str, qty: z.number().int().min(0).max(50), replace_cart: z.boolean().optional() },
    cart, a => s.addToCart(db, userId, a.dish_id, a.qty, a.replace_cart));
  tool('view_cart', 'Show the cart.', {}, cart, () => s.viewCart(db, userId));
  tool('preview_order',
    'Preview the cart and get a confirmation_id. Show it to the user and wait for a yes before place_order.',
    {},
    { ...cart, confirmation_id: str, expires_at: str, eta_minutes: num,
      over_budget: z.boolean(), needs_high_value_confirmation: z.boolean() },
    async () => {
      const p = await s.previewOrder(db, userId);
      return { ...p, expires_at: new Date(p.expires_at).toISOString() };
    });
  tool('place_order',
    'Place the previewed order, only after the user said yes. Above Rs 2000 the first call is always refused and returns a second confirmation_id: ask the user again, then use it with confirm_high_value.',
    { confirmation_id: str, confirm_high_value: z.boolean().optional() },
    { ...order, total: num, eta_minutes: num },
    a => s.placeOrder(db, userId, a.confirmation_id, a.confirm_high_value));
  tool('track_order', 'Current status of an order.', { order_id: str },
    { ...order, eta_minutes: num }, a => s.trackOrder(db, userId, a.order_id));
  tool('cancel_order', 'Cancel an order before preparation starts.', { order_id: str },
    order, a => s.cancelOrder(db, userId, a.order_id));
  return server;
}
