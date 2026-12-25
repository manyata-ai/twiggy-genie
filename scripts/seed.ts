import { readFileSync } from 'node:fs';

type Query = (sql: string, params?: unknown[]) => Promise<unknown>;
const load = (f: string) => JSON.parse(readFileSync(`data/${f}.json`, 'utf8'));

export async function seed(query: Query) {
  for (const table of ['restaurants', 'dishes']) {
    await query(
      `insert into ${table} select * from json_populate_recordset(null::${table}, $1)
       on conflict (id) do nothing`,
      [JSON.stringify(load(table))]);
  }
}
