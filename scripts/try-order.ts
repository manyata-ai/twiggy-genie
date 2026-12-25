// Creates a test user, places one order, then removes the user. Run with --env-file=.env
import { db } from '../lib/db';
import * as s from '../lib/services';

const id = await db.tx(async q => (await q(
  `insert into users (diet,allergens,city,lat,lng)
   select 'veg', '{peanut}', city, avg(lat), avg(lng) from restaurants
   where city='Pune' group by city returning id`)).rows[0].id as string);

try {
  const found = await s.searchRestaurants(db, id, { max_price: 300 });
  const dish = found.restaurants[0]?.dishes[0];
  if (!dish) throw new Error('No restaurant is open right now. Try during the day.');
  await s.addToCart(db, id, dish.dish_id, 2);
  const preview = await s.previewOrder(db, id);
  console.log('PREVIEW', preview.items, 'total', preview.total);
  console.log('ORDER', await s.placeOrder(db, id, preview.confirmation_id));
  await s.placeOrder(db, id, preview.confirmation_id)
    .then(() => console.log('BUG: confirmation id worked twice'))
    .catch(e => console.log('Second use blocked:', e.code));
} catch (e) {
  console.error('FAILED:', e);
  process.exitCode = 1;
} finally {
  await db.tx(q => q('delete from users where id=$1', [id]));
  process.exit();
}