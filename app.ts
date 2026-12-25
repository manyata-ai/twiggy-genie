import express from 'express';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { z } from 'zod';
import { buildMcp } from './lib/mcp';
import { createUser, login, profileSchema, signupSchema, userIdFor } from './lib/auth';
import { AppError, type DB } from './lib/services';

export function makeApp(db: DB) {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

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
  return app;
}
