import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError, type DB } from './services';

const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'];
const ALIASES: Record<string, string[]> = {
  peanuts: ['peanut'], groundnut: ['peanut'], groundnuts: ['peanut'], nut: ['peanut', 'tree_nut'],
  nuts: ['peanut', 'tree_nut'], tree_nuts: ['tree_nut'], eggs: ['egg'], milk: ['dairy'],
  lactose: ['dairy'], wheat: ['gluten'], soya: ['soy'], prawn: ['shellfish'], prawns: ['shellfish'],
};

// an allergy we do not recognise is rejected: saving it as typed would block nothing
const allergen = z.string().transform((value, ctx) => {
  const key = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  const names = ALIASES[key] ?? [key];
  if (names.every(n => ALLERGENS.includes(n))) return names;
  ctx.addIssue({ code: 'custom', message: `Unknown allergen "${value}". Use: ${ALLERGENS.join(', ')}` });
  return z.NEVER;
});

export const profileSchema = z.object({
  diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']),
  allergens: z.array(allergen).default([]).transform(a => [...new Set(a.flat())]),
  city: z.string().min(1),
  budget: z.number().int().positive().default(500),
  address: z.string().max(300).optional(),
});
export const signupSchema = profileSchema.extend({
  email: z.string().email().transform(s => s.toLowerCase()),
  password: z.string().min(8).max(100),
});

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const hashPassword = (p: string, salt = randomBytes(16).toString('hex')) =>
  `${salt}:${scryptSync(p, salt, 32).toString('hex')}`;

export const createUser = (db: DB, p: z.infer<typeof profileSchema>, email?: string, password?: string) =>
  db.tx(async q => {
    const c = (await q(
      `select city, avg(lat) lat, avg(lng) lng from restaurants
       where lower(city)=lower($1) group by city`, [p.city])).rows[0];
    if (!c) throw new AppError('UNKNOWN_CITY');
    if (email && (await q('select 1 from users where email=$1', [email])).rows.length)
      throw new AppError('EMAIL_TAKEN');
    const id = (await q(
      `insert into users (email,password_hash,diet,allergens,city,lat,lng,address,budget)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [email ?? null, password ? hashPassword(password) : null, p.diet, p.allergens,
        c.city, c.lat, c.lng, p.address ?? null, p.budget])).rows[0].id;
    const token = randomBytes(32).toString('base64url');
    await q(`insert into tokens values ($1,$2, now() + interval '30 days')`, [sha(token), id]);
    return { token };
  });

export const login = (db: DB, email: string, password: string) => db.tx(async q => {
  const u = (await q('select id,password_hash from users where email=$1', [email.toLowerCase()])).rows[0];
  const [salt, hash] = String(u?.password_hash ?? 'x:00').split(':');
  const given = scryptSync(password, salt, 32), real = Buffer.from(hash, 'hex');
  if (!u || real.length !== given.length || !timingSafeEqual(real, given)) throw new AppError('BAD_LOGIN');
  const token = randomBytes(32).toString('base64url');
  await q(`insert into tokens values ($1,$2, now() + interval '30 days')`, [sha(token), u.id]);
  return { token };
});

export const userIdFor = (db: DB, token: string) => db.tx(async q =>
  (await q('select user_id from tokens where token_hash=$1 and expires_at > now()',
    [sha(token)])).rows[0]?.user_id as string | undefined);