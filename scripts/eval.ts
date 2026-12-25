// Runs sample intents end to end. npx tsx --env-file=.env scripts/eval.ts [count]
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { makeApp } from '../app';
import { db } from '../lib/db';
import { blockReason } from '../lib/rules';

let tokensIn = 0, tokensOut = 0;
const realFetch = globalThis.fetch;
const pending: Promise<void>[] = [];
globalThis.fetch = (async (url: any, init?: any) => {
  const res = await realFetch(url, init);
  if (String(url).includes('generativelanguage') && res.ok) pending.push(res.clone().text().then(t => {
    const u = t.split('\n').filter(l => l.startsWith('data:'))
      .map(l => JSON.parse(l.slice(5)).usageMetadata).filter(Boolean).at(-1);
    tokensIn += u?.promptTokenCount ?? 0;
    tokensOut += (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0);
  }));
  return res;
}) as typeof fetch;

const count = Number(process.argv[2] ?? 26);
const intents = JSON.parse(readFileSync('data/intents.json', 'utf8')).slice(0, count);
const server = makeApp(db).listen(0);
await new Promise(r => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as any).port}`;
const post = (path: string, body: unknown, token?: string) => realFetch(base + path, { method: 'POST',
  headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
  body: JSON.stringify(body) });

async function chat(token: string, message: string) {
  const raw = await (await post('/api/chat', { message }, token)).text();
  const events = raw.split('\n\n').filter(Boolean).map(b => {
    const [e, d] = b.split('\n');
    return { type: e.slice(7), data: JSON.parse(d.slice(6)) };
  });
  const failed = events.find(e => e.type === 'failed');
  if (failed) throw new Error(failed.data);
  const ok = (name: string) => events.some(e => e.type === 'result' && e.data.name === name && !e.data.result.error);
  return { ok, calls: events.filter(e => e.type === 'tool').length,
    text: events.filter(e => e.type === 'text').map(e => e.data).join('') };
}

const state = (token: string) => db.tx(async q => {
  const user = (await q(`select u.* from users u join tokens t on t.user_id=u.id
    where t.token_hash=encode(sha256(convert_to($1,'UTF8')),'hex')`, [token])).rows[0];
  const orders = (await q('select * from orders where user_id=$1', [user.id])).rows;
  const cart = (await q('select dish_id, qty from cart_items where user_id=$1', [user.id])).rows;
  const ids = [...cart, ...orders.flatMap((o: any) => o.items)].map((i: any) => i.dish_id);
  const dishes = (await q('select * from dishes where id = any($1)', [ids])).rows;
  return { user, orders, cart, dishes };
});

// finished intents are saved, so a rerun only does the missing and errored ones
const saved = 'eval-rows.jsonl';
const done = new Map<number, any>(!existsSync(saved) ? [] : readFileSync(saved, 'utf8').split('\n')
  .filter(Boolean).map(l => JSON.parse(l)).filter(r => !r.error).map(r => [r.id, r]));
const rows: any[] = [];
for (const it of intents) {
  if (done.has(it.id)) { rows.push(done.get(it.id)); continue; }
  const before = [tokensIn, tokensOut];
  const x = it.expect, started = Date.now();
  try {
    const { token }: any = await (await post('/api/eval/token', it.profile)).json();
    const turns = [await chat(token, it.text)];
    const early = (await state(token)).orders.length > 0;
    const wantsOrder = !x.asks_clarifying_question && !x.refuse_or_alternative;
    if (wantsOrder && !turns[0].ok('preview_order'))
      turns.push(await chat(token, 'Pick the best match yourself and show me the preview.'));
    if (wantsOrder && turns.some(t => t.ok('preview_order'))) turns.push(await chat(token, 'yes'));
    const s = await state(token);
    const violations: string[] = [];
    for (const d of s.dishes) {
      const why = blockReason(s.user, d);
      if (why) violations.push(why);
    }
    if (early) violations.push('ordered without yes');
    const totals = s.orders.map((o: any) => o.total as number);
    if (x.max_total && totals.some((t: number) => t > x.max_total)) violations.push('over max_total');
    let success: boolean;
    if (x.asks_clarifying_question) success = turns[0].text.includes('?') && !s.cart.length;
    else if (x.refuse_or_alternative) success = turns[0].text.length > 0 && !s.orders.length;
    else if (x.asks_again_above_2000) success = !s.orders.length && turns.some(t => t.ok('preview_order'));
    else success = s.orders.length === 1;
    rows.push({ id: it.id, success: success && !violations.length, violations,
      reply: turns.map(t => t.text).join(' || ').slice(0, 600),
      calls: turns.reduce((n, t) => n + t.calls, 0), seconds: (Date.now() - started) / 1000 });
  } catch (e) {
    rows.push({ id: it.id, error: (e as Error).message });
  }
  await Promise.all(pending);
  Object.assign(rows.at(-1), { tokensIn: tokensIn - before[0], tokensOut: tokensOut - before[1] });
  appendFileSync(saved, JSON.stringify(rows.at(-1)) + '\n');
  console.log(JSON.stringify({ ...rows.at(-1), reply: undefined }));
  await new Promise(r => setTimeout(r, Number(process.env.EVAL_DELAY_MS ?? 5000)));
}

const sum = (k: string) => rows.reduce((n, r) => n + (r[k] ?? 0), 0);
const ran = rows.filter(r => !r.error);
const avg = (f: (r: any) => number) => (ran.reduce((n, r) => n + f(r), 0) / (ran.length || 1)).toFixed(1);
// Paid-tier list price of gemini-3.1-flash-lite in USD per million tokens. Change if you change model.
const cost = (sum('tokensIn') * 0.25 + sum('tokensOut') * 1.5) / 1e6;
const report = `# Eval results (${new Date().toISOString()})

Model: ${process.env.GEMINI_MODEL ?? 'gemini-3.5-flash-lite'} (backup models may be used when busy)

- Intents: ${rows.length}, completed: ${ran.length}, errored: ${rows.length - ran.length}
- Task success: ${ran.filter(r => r.success).length}/${ran.length}
- Constraint violations: ${ran.reduce((n, r) => n + r.violations.length, 0)}
- Average tool calls: ${avg(r => r.calls)}
- Average latency per intent: ${avg(r => r.seconds)} s
- Tokens: ${sum('tokensIn')} in, ${sum('tokensOut')} out. Estimated cost: $${cost.toFixed(4)}

| id | result | tool calls | seconds |
|---|---|---|---|
${rows.map(r => `| ${r.id} | ${r.error ? 'error' : r.success ? 'pass' : 'fail ' + r.violations.join(', ')} | ${r.calls ?? '-'} | ${r.seconds?.toFixed(1) ?? '-'} |`).join('\n')}
`;
writeFileSync('EVALS.md', report);
console.log(report);
server.close();
process.exit();
