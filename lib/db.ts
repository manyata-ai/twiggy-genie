import pg from 'pg';
import type { DB } from './services';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

export const db: DB = {
  async tx(fn) {
    const client = await pool.connect();
    try {
      await client.query('begin');
      const result = await fn((sql, params) => client.query(sql, params as any[]));
      await client.query('commit');
      return result;
    } catch (e) {
      await client.query('rollback');
      throw e;
    } finally {
      client.release();
    }
  },
};
