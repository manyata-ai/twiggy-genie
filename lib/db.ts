import pg from 'pg';
import type { DB } from './services';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

// a dropped idle connection must not crash the process
pool.on('error', e => console.warn('db:', e.message));

export const db: DB = {
  async tx(fn) {
    const client = await pool.connect();
    const onError = (e: Error) => console.warn('db:', e.message);
    client.on('error', onError);
    try {
      await client.query('begin');
      const result = await fn((sql, params) => client.query(sql, params as any[]));
      await client.query('commit');
      return result;
    } catch (e) {
      await client.query('rollback').catch(() => {});
      throw e;
    } finally {
      client.off('error', onError);
      client.release();
    }
  },
};
