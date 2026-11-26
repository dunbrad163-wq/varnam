
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  photo_url text,
  date_of_birth date,
  is_admin boolean not null default false,
  created_at timestamptz default now()
);

-- Safely add columns if table already existed
alter table public.profiles add column if not exists date_of_birth date;
alter table public.profiles add column if not exists is_admin boolean not null default false;

-- Trigger to create profile when auth.users is created
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, name, date_of_birth)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'name', 'Guest'),
    case 
      when (new.raw_user_meta_data->>'date_of_birth') is not null and (new.raw_user_meta_data->>'date_of_birth') <> '' 
      then (new.raw_user_meta_data->>'date_of_birth')::date 
      else null 
    end
  )
  on conflict (id) do update set
    name = excluded.name,
    date_of_birth = coalesce(public.profiles.date_of_birth, excluded.date_of_birth);
  return new;
end; $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

-- Helper to check if current authenticated user is an admin
create or replace function public.is_admin() returns boolean
language sql security definer stable set search_path = '' as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false);
$$;

alter table public.profiles enable row level security;

-- VN-001 & VN-026: Profiles read policy allows own profile OR admin reading customer profiles
drop policy if exists "own profile read" on public.profiles;
create policy "own profile read" on public.profiles
  for select using (id = auth.uid() or public.is_admin());

drop policy if exists "own profile update" on public.profiles;
create policy "own profile update" on public.profiles
  for update using (id = auth.uid());

revoke update on public.profiles from authenticated;
grant update (name, photo_url, date_of_birth) on public.profiles to authenticated;
create or replace function public.prevent_dob_tampering()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Prevent future dates
  if new.date_of_birth is not null and new.date_of_birth > current_date then
    raise exception 'Date of birth cannot be in the future.';
  end if;

  -- If date of birth is already set, non-admins cannot modify or clear it
  if old.date_of_birth is not null and new.date_of_birth is distinct from old.date_of_birth then
    if not public.is_admin() then
      raise exception 'Date of birth is locked and cannot be changed. Please contact restaurant administration to request an update.';
    end if;
  end if;

  return new;
end; $$;

drop trigger if exists trg_prevent_dob_tampering on public.profiles;
create trigger trg_prevent_dob_tampering
before update on public.profiles
for each row execute function public.prevent_dob_tampering();


-- ------------------------------------------------------------------------------
-- 2. MENU ITEMS
-- ------------------------------------------------------------------------------

create table if not exists public.menu_items (
  id serial primary key,
  name text not null,
  category text not null,
  description text,
  price numeric(10,2) not null check (price >= 0),
  is_veg boolean default false,
  is_alcohol boolean not null default false,
  image_url text,
  available boolean not null default true,
  sort_order int default 0
);

alter table public.menu_items enable row level security;

drop policy if exists "menu public read" on public.menu_items;
create policy "menu public read" on public.menu_items for select using (true);

drop policy if exists "menu admin write" on public.menu_items;
create policy "menu admin write" on public.menu_items
  for all using (public.is_admin()) with check (public.is_admin());


-- ------------------------------------------------------------------------------
-- 3. ORDERS & ORDER ITEMS (VN-002, VN-003, VN-012)
-- ------------------------------------------------------------------------------

create table if not exists public.orders (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id),
  total numeric(10,2) not null default 0,
  order_type text not null default 'Dine-in' check (order_type in ('Dine-in', 'Takeaway')),
  table_number text,
  notes text,
  status text not null default 'Placed'
    check (status in ('Placed','Preparing','Ready','Completed','Cancelled')),
  created_at timestamptz default now()
);

-- Safely add columns if table existed
alter table public.orders add column if not exists order_type text not null default 'Dine-in' check (order_type in ('Dine-in', 'Takeaway'));
alter table public.orders add column if not exists table_number text;
alter table public.orders add column if not exists notes text;

create table if not exists public.order_items (
  id bigint generated always as identity primary key,
  order_id bigint not null references public.orders(id) on delete cascade,
  item_id int references public.menu_items(id),
  name text not null,
  price numeric(10,2) not null,
  quantity int not null check (quantity > 0 and quantity <= 20)
);

alter table public.orders enable row level security;
alter table public.order_items enable row level security;

-- VN-003: Customer sees only their own orders; admin sees all
drop policy if exists "orders read" on public.orders;
create policy "orders read" on public.orders
  for select using (user_id = auth.uid() or public.is_admin());

-- VN-002: Only admins can update order status
drop policy if exists "orders admin update" on public.orders;
create policy "orders admin update" on public.orders
  for update using (public.is_admin()) with check (public.is_admin());

drop policy if exists "order items read" on public.order_items;
create policy "order items read" on public.order_items
  for select using (exists (
    select 1 from public.orders o
    where o.id = order_id and (o.user_id = auth.uid() or public.is_admin())
  ));

-- VN-002: Explicitly ensure customers cannot insert or forge orders directly
revoke insert, update, delete on public.orders from authenticated;
revoke insert, update, delete on public.order_items from authenticated;
-- Grant admin update on status only
grant update (status) on public.orders to authenticated;


-- ------------------------------------------------------------------------------
-- 4. RESERVATIONS (VN-004, VN-021)
-- ------------------------------------------------------------------------------

create table if not exists public.reservations (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users(id),
  reservation_date date not null,
  reservation_time time not null,
  guests int not null check (guests between 1 and 8),
  phone text,
  special_requests text,
  status text not null default 'Requested'
    check (status in ('Requested','Confirmed','Cancelled')),
  created_at timestamptz default now()
);

alter table public.reservations add column if not exists phone text;
alter table public.reservations add column if not exists special_requests text;

alter table public.reservations enable row level security;

drop policy if exists "res read" on public.reservations;
create policy "res read" on public.reservations
  for select using (user_id = auth.uid() or public.is_admin());

drop policy if exists "res insert" on public.reservations;
create policy "res insert" on public.reservations
  for insert with check (user_id = auth.uid() and status = 'Requested');

-- VN-004: Customer can ONLY update status to 'Cancelled' for their own reservations
drop policy if exists "res cancel own" on public.reservations;
create policy "res cancel own" on public.reservations
  for update using (user_id = auth.uid())
  with check (user_id = auth.uid() and status = 'Cancelled');

-- Admin can confirm/cancel any reservation
drop policy if exists "res admin update" on public.reservations;
create policy "res admin update" on public.reservations
  for update using (public.is_admin());

revoke update on public.reservations from authenticated;
grant update (status) on public.reservations to authenticated;


-- ------------------------------------------------------------------------------
-- 5. SECURE ORDER FUNCTION (VN-002, VN-006, VN-011, VN-012, TC-07..10)
-- ------------------------------------------------------------------------------

create or replace function public.place_order(
  p_items jsonb,
  p_order_type text default 'Dine-in',
  p_table_number text default null,
  p_notes text default null
)
returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_order_id bigint;
  v_total numeric(10,2) := 0;
  v_has_alcohol boolean := false;
  v_dob date;
  v_type text := coalesce(p_order_type, 'Dine-in');
  r record;
begin
  if auth.uid() is null then raise exception 'Please log in to place an order.'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Cart is empty.';
  end if;

  if v_type not in ('Dine-in', 'Takeaway') then
    raise exception 'Invalid order type. Must be Dine-in or Takeaway.';
  end if;

  if v_type = 'Dine-in' and (p_table_number is null or trim(p_table_number) = '') then
    raise exception 'Please enter your table number for Dine-in orders.';
  end if;

  -- Create order record
  insert into public.orders (user_id, order_type, table_number, notes)
  values (auth.uid(), v_type, trim(p_table_number), trim(p_notes))
  returning id into v_order_id;

  for r in
    select m.id, m.name, m.price, m.is_alcohol, m.available,
           (i->>'quantity')::int as qty
    from jsonb_array_elements(p_items) i
    join public.menu_items m on m.id = (i->>'id')::int
  loop
    if not r.available then raise exception '% is currently out of stock.', r.name; end if;
    if r.qty < 1 or r.qty > 20 then raise exception 'Invalid quantity for %: must be between 1 and 20.', r.name; end if;
    if r.is_alcohol then v_has_alcohol := true; end if;
    
    insert into public.order_items (order_id, item_id, name, price, quantity)
    values (v_order_id, r.id, r.name, r.price, r.qty);
    
    -- Always re-calculate price from verified menu_items table
    v_total := v_total + r.price * r.qty;
  end loop;

  if v_total = 0 then raise exception 'No valid items found in cart.'; end if;

  -- VN-006: Server-side alcohol legal age check
  if v_has_alcohol then
    select date_of_birth into v_dob from public.profiles where id = auth.uid();
    if v_dob is null or age(v_dob) < interval '21 years' then
      raise exception 'Alcohol can only be ordered by guests aged 21 or over. Please verify your date of birth in My Profile.';
    end if;
  end if;

  update public.orders set total = v_total where id = v_order_id;
  return v_order_id;
end; $$;

revoke execute on function public.place_order(jsonb, text, text, text) from public, anon;
grant execute on function public.place_order(jsonb, text, text, text) to authenticated;


-- ------------------------------------------------------------------------------
-- 6. STORAGE POLICIES (for user avatars)
-- ------------------------------------------------------------------------------

drop policy if exists "avatar upload own folder" on storage.objects;
create policy "avatar upload own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "avatar update own folder" on storage.objects;
create policy "avatar update own folder" on storage.objects
  for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "avatar public read" on storage.objects;
create policy "avatar public read" on storage.objects
  for select
  using (bucket_id = 'avatars');


-- ------------------------------------------------------------------------------
-- 7. REALTIME SUBSCRIPTION CONFIGURATION
-- ------------------------------------------------------------------------------

do $$
begin
  if not exists (
    select 1 from pg_publication_tables 
    where pubname = 'supabase_realtime' and tablename = 'orders'
  ) then
    alter publication supabase_realtime add table public.orders;
  end if;

  if not exists (
    select 1 from pg_publication_tables 
    where pubname = 'supabase_realtime' and tablename = 'reservations'
  ) then
    alter publication supabase_realtime add table public.reservations;
  end if;
end;
$$;


-- ------------------------------------------------------------------------------
-- 8. SEED DATA FOR MENU ITEMS (18 Catalog Dishes & Drinks)
-- ------------------------------------------------------------------------------

insert into public.menu_items (id, name, category, price, description, is_veg, is_alcohol, available, sort_order)
values
  (1, 'Paneer Tikka', 'Starters', 220, 'Grilled paneer with Indian spices.', true, false, true, 1),
  (2, 'Chicken Tikka', 'Starters', 280, 'Traditional smoky chicken tikka.', false, false, true, 2),
  (3, 'Butter Chicken', 'Main Course', 320, 'Creamy traditional chicken curry.', false, false, true, 3),
  (4, 'Village Style Veg Curry', 'Main Course', 220, 'Traditional village-style vegetable curry.', true, false, true, 4),
  (5, 'Chicken Biryani', 'Biryani', 280, 'Hyderabadi chicken dum biryani.', false, false, true, 5),
  (6, 'Veg Biryani', 'Biryani', 200, 'Aromatic vegetable biryani.', true, false, true, 6),
  (7, 'Gulab Jamun', 'Desserts', 100, 'Traditional Indian sweet.', true, false, true, 7),
  (8, 'Chocolate Dessert', 'Desserts', 150, 'Rich chocolate dessert.', true, false, true, 8),
  (9, 'Premium Lager Beer', 'Beer', 250, '330 ml | Chilled lager.', false, true, true, 9),
  (10, 'Wheat Beer', 'Beer', 300, '330 ml | Smooth wheat beer.', false, true, true, 10),
  (11, 'Jim Beam', 'Whisky', 750, '60 ml serving.', false, true, true, 11),
  (12, 'Glenmorangie 12 Years', 'Whisky', 1500, '90 ml serving.', false, true, true, 12),
  (13, 'Dark Rum', 'Rum', 300, '30 ml serving.', false, true, true, 13),
  (14, 'Classic Vodka', 'Vodka', 300, '30 ml serving.', false, true, true, 14),
  (15, 'Red Wine', 'Wine', 450, '150 ml glass.', false, true, true, 15),
  (16, 'White Wine', 'Wine', 450, '150 ml glass.', false, true, true, 16),
  (17, 'Classic Mojito', 'Cocktails', 400, 'Mint, lime and rum.', false, true, true, 17),
  (18, 'Classic Margarita', 'Cocktails', 450, 'Tequila, lime and orange liqueur.', false, true, true, 18)
on conflict (id) do update set
  name = excluded.name,
  category = excluded.category,
  price = excluded.price,
  description = excluded.description,
  is_veg = excluded.is_veg,
  is_alcohol = excluded.is_alcohol,
  available = excluded.available,
  sort_order = excluded.sort_order;

select setval('public.menu_items_id_seq', (select coalesce(max(id), 1) from public.menu_items));
