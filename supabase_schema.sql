
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  photo_url text,
  phone text,
  date_of_birth date,
  is_admin boolean not null default false,
  terms_accepted_at timestamptz default now(),
  created_at timestamptz default now()
);

-- Safely add columns if table already existed
alter table public.profiles add column if not exists phone text;
alter table public.profiles add column if not exists date_of_birth date;
alter table public.profiles add column if not exists is_admin boolean not null default false;
alter table public.profiles add column if not exists terms_accepted_at timestamptz default now();

-- Trigger to create profile when auth.users is created
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, name, date_of_birth, terms_accepted_at)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'name', 'Guest'),
    case 
      when (new.raw_user_meta_data->>'date_of_birth') is not null and (new.raw_user_meta_data->>'date_of_birth') <> '' 
      then (new.raw_user_meta_data->>'date_of_birth')::date 
      else null 
    end,
    case
      when (new.raw_user_meta_data->>'terms_accepted_at') is not null and (new.raw_user_meta_data->>'terms_accepted_at') <> ''
      then (new.raw_user_meta_data->>'terms_accepted_at')::timestamptz
      else now()
    end
  )
  on conflict (id) do update set
    name = excluded.name,
    date_of_birth = coalesce(public.profiles.date_of_birth, excluded.date_of_birth),
    terms_accepted_at = coalesce(public.profiles.terms_accepted_at, excluded.terms_accepted_at);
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

-- VN-074: Allow users to update their own profile and admins to update customer profiles
drop policy if exists "own profile update" on public.profiles;
drop policy if exists "profile update" on public.profiles;
create policy "profile update" on public.profiles
  for update using (id = auth.uid() or public.is_admin())
  with check (id = auth.uid() or public.is_admin());

revoke update on public.profiles from authenticated;
grant update (name, photo_url, phone, date_of_birth, terms_accepted_at) on public.profiles to authenticated;

-- VN-074: Prevent DOB tampering by regular customers while allowing owner in SQL editor and admins
create or replace function public.prevent_dob_tampering()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
begin
  -- Prevent future dates
  if new.date_of_birth is not null and new.date_of_birth > current_date then
    raise exception 'Date of birth cannot be in the future.';
  end if;

  -- If date of birth is already set, non-admins cannot modify or clear it
  if old.date_of_birth is not null and new.date_of_birth is distinct from old.date_of_birth then
    -- Allow direct execution in SQL editor (postgres, service_role, supabase_admin, or unauthenticated script) or app admins
    if not (
      current_user in ('postgres', 'service_role', 'supabase_admin') or
      session_user in ('postgres', 'service_role', 'supabase_admin') or
      v_role = 'service_role' or
      (auth.uid() is null and v_role = '') or
      public.is_admin()
    ) then
      raise exception 'Date of birth is locked and cannot be changed. Please contact restaurant administration to request an update.';
    end if;
  end if;

  return new;
end; $$;

drop trigger if exists trg_prevent_dob_tampering on public.profiles;
create trigger trg_prevent_dob_tampering
before update on public.profiles
for each row execute function public.prevent_dob_tampering();

-- VN-074: Admin RPC to safely correct customer Date of Birth
create or replace function public.admin_update_dob(
  p_user_id uuid,
  p_date_of_birth date
)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Unauthorized: Only restaurant administrators can update customer date of birth.';
  end if;

  if p_date_of_birth is not null and p_date_of_birth > current_date then
    raise exception 'Date of birth cannot be in the future.';
  end if;

  update public.profiles
  set date_of_birth = p_date_of_birth
  where id = p_user_id;

  if not found then
    raise exception 'Customer profile not found for user ID %', p_user_id;
  end if;
end; $$;

revoke execute on function public.admin_update_dob(uuid, date) from public, anon;
grant execute on function public.admin_update_dob(uuid, date) to authenticated;

-- VN-060: Secure RPC allowing customers to permanently delete their own account and cascade data
create or replace function public.delete_user_account()
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Authentication required to delete account.';
  end if;

  -- Deleting from auth.users cascades to public.profiles, orders, and reservations
  delete from auth.users where id = v_uid;
end; $$;

revoke execute on function public.delete_user_account() from public, anon;
grant execute on function public.delete_user_account() to authenticated;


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
-- 3. ORDERS & ORDER ITEMS (VN-002, VN-003, VN-012, VN-050)
-- ------------------------------------------------------------------------------

-- VN-050: Foreign key references public.profiles(id) so admin PostgREST queries can join profiles(name)
create table if not exists public.orders (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  subtotal numeric(10,2) not null default 0,
  cgst numeric(10,2) not null default 0,
  sgst numeric(10,2) not null default 0,
  total numeric(10,2) not null default 0,
  order_type text not null default 'Dine-in' check (order_type in ('Dine-in', 'Takeaway')),
  table_number text,
  notes text,
  status text not null default 'Placed'
    check (status in ('Placed','Preparing','Ready','Completed','Cancelled')),
  created_at timestamptz default now()
);

-- Safely add columns if table existed
alter table public.orders add column if not exists subtotal numeric(10,2) not null default 0;
alter table public.orders add column if not exists cgst numeric(10,2) not null default 0;
alter table public.orders add column if not exists sgst numeric(10,2) not null default 0;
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

-- VN-050: Safely ensure orders.user_id foreign key references public.profiles(id)
do $$
begin
  if exists (
    select 1 from information_schema.table_constraints
    where constraint_name = 'orders_user_id_fkey' and table_name = 'orders'
  ) then
    alter table public.orders drop constraint orders_user_id_fkey;
  end if;
  alter table public.orders
    add constraint orders_user_id_fkey
    foreign key (user_id) references public.profiles(id) on delete cascade;
exception when others then
  raise notice 'Error linking orders to profiles: %', sqlerrm;
end $$;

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

-- Customer cancellation policy: Allowed while status is still 'Placed'
drop policy if exists "orders customer cancel" on public.orders;
create policy "orders customer cancel" on public.orders
  for update to authenticated
  using (user_id = auth.uid() and status = 'Placed')
  with check (user_id = auth.uid() and status = 'Cancelled');

-- Customer order cancellation RPC function
create or replace function public.cancel_customer_order(p_order_id bigint)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_status text;
  v_uid uuid;
begin
  select user_id, status into v_uid, v_status
  from public.orders
  where id = p_order_id;

  if not found then
    raise exception 'Order not found.';
  end if;

  if v_uid <> auth.uid() and not public.is_admin() then
    raise exception 'Access denied: You can only cancel your own orders.';
  end if;

  if v_status <> 'Placed' then
    raise exception 'Order can only be cancelled while status is "Placed". Kitchen has already started preparing this order.';
  end if;

  update public.orders
  set status = 'Cancelled'
  where id = p_order_id;
end; $$;

revoke execute on function public.cancel_customer_order(bigint) from public, anon;
grant execute on function public.cancel_customer_order(bigint) to authenticated;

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
-- 4. RESERVATIONS (VN-004, VN-021, VN-050, VN-055)
-- ------------------------------------------------------------------------------

-- VN-050 & VN-055: Foreign key to public.profiles, database checks for valid hours, guests (up to 150 for events), status
create table if not exists public.reservations (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  reservation_date date not null,
  reservation_time time not null check (reservation_time >= '11:00:00'::time and reservation_time <= '23:30:00'::time),
  guests int not null check (guests between 1 and 150),
  phone text not null,
  event_type text,
  special_requests text,
  status text not null default 'Requested'
    check (status in ('Requested','Confirmed','Cancelled')),
  created_at timestamptz default now()
);

alter table public.reservations add column if not exists phone text;
alter table public.reservations add column if not exists event_type text;
alter table public.reservations add column if not exists special_requests text;

-- Safely expand guests and time constraints (restaurant open 11:00 AM to 12:30 AM)
alter table public.reservations drop constraint if exists reservations_guests_check;
alter table public.reservations add constraint reservations_guests_check check (guests between 1 and 150);
alter table public.reservations drop constraint if exists reservations_reservation_time_check;
alter table public.reservations add constraint reservations_reservation_time_check check (reservation_time >= '11:00:00'::time and reservation_time <= '23:30:00'::time);

-- VN-050: Safely ensure reservations.user_id foreign key references public.profiles(id)
do $$
begin
  if exists (
    select 1 from information_schema.table_constraints
    where constraint_name = 'reservations_user_id_fkey' and table_name = 'reservations'
  ) then
    alter table public.reservations drop constraint reservations_user_id_fkey;
  end if;
  alter table public.reservations
    add constraint reservations_user_id_fkey
    foreign key (user_id) references public.profiles(id) on delete cascade;
exception when others then
  raise notice 'Error linking reservations to profiles: %', sqlerrm;
end $$;

-- VN-055: Partial unique index to prevent duplicate active reservation slots for the same customer
create unique index if not exists idx_reservations_user_slot
on public.reservations (user_id, reservation_date, reservation_time)
where (status <> 'Cancelled');

-- VN-055: Database-level trigger check for valid hours, no past dates, no duplicate slot, valid phone
create or replace function public.validate_reservation()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_phone_digits text;
  v_ist_date date;
  v_ist_time time;
begin
  -- 1. Valid hours: 11:00 AM to 11:30 PM (11:00:00 to 23:30:00, restaurant open until 12:30 AM)
  if new.reservation_time < '11:00:00'::time or new.reservation_time > '23:30:00'::time then
    raise exception 'Reservation time must be between 11:00 AM and 11:30 PM.';
  end if;

  -- 2. No past dates (calculated in Indian Standard Time, Asia/Kolkata)
  v_ist_date := (current_timestamp at time zone 'Asia/Kolkata')::date;
  v_ist_time := (current_timestamp at time zone 'Asia/Kolkata')::time;

  if new.status <> 'Cancelled' then
    if new.reservation_date < v_ist_date then
      raise exception 'Reservation date cannot be in the past. Please select today or a future date.';
    end if;

    if new.reservation_date = v_ist_date and new.reservation_time <= v_ist_time then
      raise exception 'Reservation time slot has already passed for today. Please select an upcoming time slot.';
    end if;
  end if;

  -- 3. Valid Indian phone number (10 digits starting with 6-9, optional +91 prefix)
  if new.phone is null or trim(new.phone) = '' then
    raise exception 'Contact phone number is required for reservations.';
  end if;

  v_phone_digits := regexp_replace(new.phone, '[\s\-\+]', '', 'g');
  if v_phone_digits like '91%' and length(v_phone_digits) = 12 then
    v_phone_digits := substr(v_phone_digits, 3);
  end if;

  if length(v_phone_digits) <> 10 or v_phone_digits !~ '^[6-9][0-9]{9}$' then
    raise exception 'Please provide a valid 10-digit Indian phone number.';
  end if;

  -- 4. No duplicate active reservation slot
  if new.status <> 'Cancelled' and exists (
    select 1 from public.reservations
    where user_id = new.user_id
      and reservation_date = new.reservation_date
      and reservation_time = new.reservation_time
      and status <> 'Cancelled'
      and id is distinct from new.id
  ) then
    raise exception 'You already have an active reservation for this date and time slot.';
  end if;

  return new;
end; $$;

drop trigger if exists trg_validate_reservation on public.reservations;
create trigger trg_validate_reservation
before insert or update on public.reservations
for each row execute function public.validate_reservation();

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
-- 5. SECURE ORDER FUNCTION (VN-002, VN-006, VN-011, VN-012, VN-052, VN-058)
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
  v_subtotal numeric(10,2) := 0;
  v_cgst numeric(10,2) := 0;
  v_sgst numeric(10,2) := 0;
  v_grand_total numeric(10,2) := 0;
  v_has_alcohol boolean := false;
  v_dob date;
  v_type text := coalesce(p_order_type, 'Dine-in');
  v_item jsonb;
  v_item_id int;
  v_item_qty int;
  v_menu_item public.menu_items%rowtype;
  v_num_lines int;
  v_item_totals jsonb := '{}'::jsonb;
  v_running_qty int;
begin
  if auth.uid() is null then
    raise exception 'Please log in to place an order.';
  end if;

  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Cart is empty.';
  end if;

  -- VN-058: Limit the number of lines (max 20 line items per order)
  v_num_lines := jsonb_array_length(p_items);
  if v_num_lines > 20 then
    raise exception 'Order exceeds maximum allowed line items (maximum 20).';
  end if;

  if v_type not in ('Dine-in', 'Takeaway') then
    raise exception 'Invalid order type. Must be Dine-in or Takeaway.';
  end if;

  if v_type = 'Dine-in' and (p_table_number is null or trim(p_table_number) = '') then
    raise exception 'Please enter your table number for Dine-in orders.';
  end if;

  -- First pass: Validate items, reject unknown item IDs, and cap total per item at 20
  for v_item in select * from jsonb_array_elements(p_items)
  loop
    if (v_item->>'id') is null or (v_item->>'id') !~ '^\d+$' then
      raise exception 'Invalid item format in order.';
    end if;

    v_item_id := (v_item->>'id')::int;
    v_item_qty := (v_item->>'quantity')::int;

    if v_item_qty is null or v_item_qty < 1 then
      raise exception 'Item quantity must be at least 1.';
    end if;

    -- VN-058: Reject unknown item IDs
    select * into v_menu_item from public.menu_items where id = v_item_id;
    if not found then
      raise exception 'Item ID % does not exist in the menu.', v_item_id;
    end if;

    if not v_menu_item.available then
      raise exception '% is currently out of stock.', v_menu_item.name;
    end if;

    -- VN-058: Cap the total quantity per item across lines (max 20)
    v_running_qty := coalesce((v_item_totals->>v_item_id::text)::int, 0) + v_item_qty;
    if v_running_qty > 20 then
      raise exception 'Total quantity for % cannot exceed 20.', v_menu_item.name;
    end if;
    v_item_totals := jsonb_set(v_item_totals, array[v_item_id::text], to_jsonb(v_running_qty));

    if v_menu_item.is_alcohol then
      v_has_alcohol := true;
    end if;
  end loop;

  -- VN-052: Block alcohol on Takeaway orders (Dine-in only liquor license)
  if v_has_alcohol and v_type = 'Takeaway' then
    raise exception 'Alcohol cannot be ordered for Takeaway. Our liquor license permits Dine-in consumption only.';
  end if;

  -- VN-006: Server-side alcohol legal age check (21+)
  if v_has_alcohol then
    select date_of_birth into v_dob from public.profiles where id = auth.uid();
    if v_dob is null or age(v_dob) < interval '21 years' then
      raise exception 'Alcohol can only be ordered by guests aged 21 or over. Please verify your date of birth in My Profile.';
    end if;
  end if;

  -- Create order record
  insert into public.orders (user_id, order_type, table_number, notes)
  values (auth.uid(), v_type, trim(p_table_number), trim(p_notes))
  returning id into v_order_id;

  -- Insert order items and calculate total using verified database prices
  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_item_id := (v_item->>'id')::int;
    v_item_qty := (v_item->>'quantity')::int;

    select * into v_menu_item from public.menu_items where id = v_item_id;

    insert into public.order_items (order_id, item_id, name, price, quantity)
    values (v_order_id, v_menu_item.id, v_menu_item.name, v_menu_item.price, v_item_qty);

    v_total := v_total + v_menu_item.price * v_item_qty;
  end loop;

  if v_total = 0 then
    raise exception 'No valid items found in cart.';
  end if;

  -- Calculate statutory bill breakdown: 5% GST (2.5% CGST + 2.5% SGST)
  v_subtotal := v_total;
  v_cgst := round(v_subtotal * 0.025, 2);
  v_sgst := round(v_subtotal * 0.025, 2);
  v_grand_total := v_subtotal + v_cgst + v_sgst;

  update public.orders
  set subtotal = v_subtotal,
      cgst = v_cgst,
      sgst = v_sgst,
      total = v_grand_total
  where id = v_order_id;

  return v_order_id;
end; $$;

grant execute on function public.place_order(jsonb, text, text, text) to authenticated, anon;


-- ------------------------------------------------------------------------------
-- 6. STORAGE BUCKET & POLICIES (for user avatars - VN-057)
-- ------------------------------------------------------------------------------

-- VN-057: Create avatars bucket in SQL with 5MB size limit and image-only MIME types
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'avatars',
  'avatars',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
on conflict (id) do update set
  public = true,
  file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

-- Storage RLS Policies
drop policy if exists "avatar upload own folder" on storage.objects;
create policy "avatar upload own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "avatar update own folder" on storage.objects;
create policy "avatar update own folder" on storage.objects
  for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "avatar delete own folder" on storage.objects;
create policy "avatar delete own folder" on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- VN-057: No public listing of objects.
-- Users can only select/list objects inside their own folder (or admins).
-- Direct HTTP image URLs continue to resolve via the public bucket setting.
drop policy if exists "avatar public read" on storage.objects;
drop policy if exists "avatar read own folder" on storage.objects;
create policy "avatar read own folder" on storage.objects
  for select to authenticated
  using (bucket_id = 'avatars' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));


-- ------------------------------------------------------------------------------
-- 7. EXTERNAL NOTIFICATIONS LOG (Email & SMS)
-- ------------------------------------------------------------------------------

create table if not exists public.notifications_log (
  id bigint generated always as identity primary key,
  user_id uuid references public.profiles(id) on delete cascade,
  channel text not null check (channel in ('EMAIL', 'SMS', 'WHATSAPP')),
  recipient text not null,
  subject text,
  message text not null,
  event_type text not null,
  status text not null default 'SENT',
  created_at timestamptz default now()
);

alter table public.notifications_log enable row level security;

drop policy if exists "notifications read own" on public.notifications_log;
create policy "notifications read own" on public.notifications_log
  for select using (user_id = auth.uid() or public.is_admin());

grant select, insert on public.notifications_log to authenticated;


-- ------------------------------------------------------------------------------
-- 8. REALTIME SUBSCRIPTION CONFIGURATION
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


--- // SEED DATA FOR MENU ITEMS (18 Catalog Dishes & Drinks ) ---//
insert into public.menu_items (id, name, category, price, description, is_veg, is_alcohol, image_url, available, sort_order)
values
  (1, 'Paneer Tikka', 'Starters', 220, 'Grilled paneer with Indian spices.', true, false, 'https://tse1.mm.bing.net/th/id/OIP.uxZyx2BrmtT4eMIt88GfnAHaHa?r=0&pid=Api&h=220&P=0', true, 1),
  (2, 'Chicken Tikka', 'Starters', 280, 'Traditional smoky chicken tikka.', false, false, 'https://signatureconcoctions.com/wp-content/uploads/2024/05/Chicken-Tikka-2-819x1024.jpg', true, 2),
  (3, 'Butter Chicken', 'Main Course', 320, 'Creamy traditional chicken curry.', false, false, null, true, 3),
  (4, 'Village Style Veg Curry', 'Main Course', 220, 'Traditional village-style vegetable curry.', true, false, null, true, 4),
  (5, 'Chicken Biryani', 'Biryani', 280, 'Hyderabadi chicken dum biryani.', false, false, 'https://maharajaroyaldining.com/wp-content/uploads/2024/04/Chicken-Dum-Biryani-2.webp', true, 5),
  (6, 'Veg Biryani', 'Biryani', 200, 'Aromatic vegetable biryani.', true, false, null, true, 6),
  (7, 'Gulab Jamun', 'Desserts', 100, 'Traditional Indian sweet.', true, false, null, true, 7),
  (8, 'Chocolate Dessert', 'Desserts', 150, 'Rich chocolate dessert.', true, false, null, true, 8),
  (9, 'Premium Lager Beer', 'Beer', 250, '330 ml | Chilled lager.', false, true, null, true, 9),
  (10, 'Wheat Beer', 'Beer', 300, '330 ml | Smooth wheat beer.', false, true, null, true, 10),
  (11, 'Jim Beam', 'Whisky', 750, '60 ml serving.', false, true, null, true, 11),
  (12, 'Glenmorangie 12 Years', 'Whisky', 1500, '90 ml serving.', false, true, null, true, 12),
  (13, 'Dark Rum', 'Rum', 300, '30 ml serving.', false, true, null, true, 13),
  (14, 'Classic Vodka', 'Vodka', 300, '30 ml serving.', false, true, null, true, 14),
  (15, 'Red Wine', 'Wine', 450, '150 ml glass.', false, true, null, true, 15),
  (16, 'White Wine', 'Wine', 450, '150 ml glass.', false, true, null, true, 16),
  (17, 'Classic Mojito', 'Cocktails', 400, 'Mint, lime and rum.', false, true, 'https://www.cocktails-en-scene.com/wp-content/uploads/2024/11/1731139029_les-essentiels-du-bar-guide-des-cocktails-incontournables-1024x585.jpg', true, 17),
  (18, 'Classic Margarita', 'Cocktails', 450, 'Tequila, lime and orange liqueur.', false, true, 'https://www.cocktails-en-scene.com/wp-content/uploads/2024/11/1731139029_les-essentiels-du-bar-guide-des-cocktails-incontournables-1024x585.jpg', true, 18)
on conflict (id) do update set
  image_url = coalesce(public.menu_items.image_url, excluded.image_url);

select setval('public.menu_items_id_seq', (select coalesce(max(id), 1) from public.menu_items));

-- Reload PostgREST schema cache immediately
notify pgrst, 'reload schema';
