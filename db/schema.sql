create table users(
  id uuid primary key default gen_random_uuid(),
  email text unique, password_hash text,
  diet text not null check (diet in ('veg','jain','eggetarian','nonveg')),
  allergens text[] not null default '{}',
  city text not null, lat double precision not null, lng double precision not null,
  address text, budget int not null default 500 check (budget > 0));
create table tokens(
  token_hash text primary key,
  user_id uuid not null references users on delete cascade,
  expires_at timestamptz not null);
create table restaurants(
  id text primary key, name text not null, city text not null, cuisine text not null,
  description text not null, lat double precision not null, lng double precision not null,
  rating numeric(2,1) not null, open_hours text not null, is_open boolean not null,
  price_band int not null);
create table dishes(
  id text primary key, restaurant_id text not null references restaurants,
  name text not null, veg_type text not null check (veg_type in ('veg','egg','nonveg')),
  jain_friendly boolean not null, spice_level int not null check (spice_level between 0 and 5),
  allergens text[] not null, price int not null, prep_minutes int not null,
  rating numeric(2,1) not null);
create index on dishes(restaurant_id);
create index on restaurants(city);
-- one cart per user, one restaurant per cart
create table carts(
  user_id uuid primary key references users on delete cascade,
  restaurant_id text not null references restaurants);
create table cart_items(
  user_id uuid not null references carts on delete cascade,
  dish_id text not null references dishes,
  qty int not null check (qty between 1 and 50),
  primary key (user_id, dish_id));
create table confirmations(
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  cart_hash text not null, total int not null,
  expires_at timestamptz not null, used_at timestamptz);
create table orders(
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  restaurant_id text not null references restaurants,
  confirmation_id uuid not null unique references confirmations,
  items jsonb not null, total int not null, eta_minutes int not null,
  placed_at timestamptz not null default now(), cancelled_at timestamptz);
