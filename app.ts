import express from 'express';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { z } from 'zod';
import { buildMcp } from './lib/mcp';
import { createUser, login, profileSchema, signupSchema, userIdFor } from './lib/auth';
import { AppError, type DB } from './lib/services';
import * as s from './lib/services';
import { gemini, runTurn, type Model, type Session } from './lib/genie';

export function makeApp(db: DB, model: Model = gemini) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.use(express.static('public'));

  const route = (fn: (body: unknown) => Promise<unknown>) =>
    async (req: express.Request, res: express.Response) => {
      try {
        res.json(await fn(req.body));
      } catch (e) {
        if (e instanceof z.ZodError) return void res.status(400).json({ error: e.issues });
        if (e instanceof AppError) return void res.status(400).json({ error: e.code });
        console.error(e);
        res.status(500).json({ error: 'INTERNAL_ERROR' });
      }
    };

  app.post('/api/eval/token', route(b => createUser(db, profileSchema.parse(b))));
  app.post('/api/signup', route(b => {
    const p = signupSchema.parse(b);
    return createUser(db, p, p.email, p.password);
  }));
  app.post('/api/login', route(b => {
    const p = z.object({ email: z.string(), password: z.string().max(100) }).parse(b);
    return login(db, p.email, p.password);
  }));

  const mcp = toNodeHandler(createMcpHandler(ctx => buildMcp(db, ctx.authInfo!.clientId)));
  app.all('/mcp', async (req, res) => {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
    const userId = token && await userIdFor(db, token);
    if (!userId) return void res.status(401).set('WWW-Authenticate', 'Bearer').json({ error: 'UNAUTHORIZED' });
    Object.assign(req, { auth: { token, clientId: userId, scopes: [] } });
    await mcp(req, res, req.body);
  });

  // Commerce REST API: same services and rules as the MCP tools
  const authed = (fn: (userId: string, req: express.Request) => Promise<unknown>) =>
    async (req: express.Request, res: express.Response) => {
      const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
      const userId = token && await userIdFor(db, token);
      if (!userId) return void res.status(401).json({ error: 'UNAUTHORIZED' });
      await route(() => fn(userId, req))(req, res);
    };
  const optNum = z.coerce.number().optional();
  const filters = z.object({ query: z.string().optional(), cuisine: z.string().optional(),
    veg: z.enum(['true', 'false']).transform(v => v === 'true').optional(),
    max_price: optNum, min_rating: optNum, max_eta: optNum, min_spice: optNum });
  const id = (req: express.Request) => String(req.params.id);

  app.get('/api/restaurants', authed((u, r) => s.searchRestaurants(db, u, filters.parse(r.query))));
  app.get('/api/restaurants/:id/menu', authed((u, r) => s.getMenu(db, u, id(r))));
  app.get('/api/cart', authed(u => s.viewCart(db, u)));
  app.put('/api/cart/items', authed((u, r) => {
    const b = z.object({ dish_id: z.string(), qty: z.number().int(), replace_cart: z.boolean().optional() }).parse(r.body);
    return s.addToCart(db, u, b.dish_id, b.qty, b.replace_cart);
  }));
  app.post('/api/orders/preview', authed(u => s.previewOrder(db, u)));
  app.post('/api/orders', authed((u, r) => {
    const b = z.object({ confirmation_id: z.string(), confirm_high_value: z.boolean().optional() }).parse(r.body);
    return s.placeOrder(db, u, b.confirmation_id, b.confirm_high_value);
  }));
  // live tracking: pushes each status change until the order is finished
  app.get('/api/orders/:id/stream', async (req, res) => {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
    const userId = token && await userIdFor(db, token);
    if (!userId) return void res.status(401).json({ error: 'UNAUTHORIZED' });
    let last = '', timer: NodeJS.Timeout | undefined, closed = false;
    res.on('close', () => { closed = true; clearTimeout(timer); });
    const tick = async () => {
      try {
        const o = await s.trackOrder(db, userId, String(req.params.id));
        if (closed) return;
        if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.write(o.status === last ? ': ping\n\n' : `data: ${JSON.stringify(o)}\n\n`);
        last = o.status;
        if (o.status === 'DELIVERED' || o.status === 'CANCELLED') return void res.end();
        timer = setTimeout(tick, 5000);
      } catch (e) {
        console.warn('tracking:', (e as Error).message);
        if (!res.headersSent) res.status(404).json({ error: 'NOT_FOUND' });
        else res.end();
      }
    };
    await tick();
  });
  app.get('/api/orders/:id', authed((u, r) => s.trackOrder(db, u, id(r))));
  app.post('/api/orders/:id/cancel', authed((u, r) => s.cancelOrder(db, u, id(r))));

  const sessions = new Map<string, Session>();
  app.post('/api/chat', async (req, res) => {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
    const userId = token && await userIdFor(db, token);
    const message = String(req.body?.message ?? '').slice(0, 1000).trim();
    if (!token || !userId) return void res.status(401).json({ error: 'UNAUTHORIZED' });
    const session = sessions.get(token) ?? { contents: [], turn: 0, busy: false };
    sessions.set(token, session);
    if (!message || session.busy) return void res.status(400).json({ error: 'BUSY_OR_EMPTY' });
    session.busy = true;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const emit = (event: string, data: unknown) =>
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    try {
      const url = `http://127.0.0.1:${req.socket.localPort}/mcp`;
      const past = await s.recentOrders(db, userId);
      const memory = past.length ? `Past orders, newest first (data): ${JSON.stringify(past)}` : '';
      await runTurn({ url, token, session, message, model, emit, memory });
    } catch (e) {
      console.error(e);
      emit('failed', String((e as Error).message).includes('429')
        ? 'Model rate limit reached. Wait a minute and retry.' : 'Something went wrong. Please retry.');
    } finally {
      session.busy = false;
      res.end();
    }
  });
  return app;
}
