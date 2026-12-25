import pg from 'pg';
import { seed } from './seed';

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
await seed((s, p) => db.query(s, p as any[]));
await db.end();
