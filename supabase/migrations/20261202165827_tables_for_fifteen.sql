begin;

alter table public.guests
  drop constraint guests_id_check,
  add constraint guests_id_check check (id between 0 and 14);

alter table public.banquet_wishes
  drop constraint banquet_wishes_seat_check,
  add constraint banquet_wishes_seat_check check (seat between 1 and 15);

alter table public.banquet_guest_facts
  drop constraint banquet_guest_facts_check,
  add constraint banquet_guest_facts_check check (method is null or amount > 0);

alter table public.banquet_plan
  drop constraint banquet_plan_fee_check,
  add constraint banquet_plan_fee_check check (fee between 0 and 45000),
  drop constraint banquet_plan_table_count_check;

update public.banquet_plan
set table_count = 2, revision = revision + 1
where table_count <> 2;

alter table public.banquet_plan
  add constraint banquet_plan_table_count_check check (table_count = 2);

create table public.banquet_personal_orders (
  guest_id integer primary key references public.guests(id) on delete cascade,
  revision integer not null check (revision > 0),
  items jsonb not null check (jsonb_typeof(items) = 'array')
);

alter table public.banquet_personal_orders enable row level security;
revoke all on public.banquet_personal_orders from public, anon, authenticated;

create function public.banquet_save_personal_order(
  target_guest integer, expected_revision integer, order_items jsonb
)
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  current_revision integer;
begin
  if not exists (select 1 from public.guests g where g.user_id = (select auth.uid()) and g.admin) then
    raise exception using errcode = '42501', message = 'banquet_organizer_required';
  end if;
  perform 1 from public.guests g where g.id = target_guest for update;
  if not found or jsonb_typeof(order_items) is distinct from 'array' or pg_column_size(order_items) > 12000 then
    raise exception using errcode = '22023', message = 'banquet_invalid_personal_order';
  end if;
  if jsonb_array_length(order_items) > 30 or exists (
    select 1 from jsonb_array_elements(order_items) as item
    where jsonb_typeof(item->'name') is distinct from 'string'
      or length(btrim(item->>'name')) not between 1 and 180
      or jsonb_typeof(item->'quantity') is distinct from 'number'
      or (item->>'quantity') !~ '^([1-9]|[12][0-9]|30)$'
  ) then
    raise exception using errcode = '22023', message = 'banquet_invalid_personal_order';
  end if;
  select o.revision into current_revision from public.banquet_personal_orders o where o.guest_id = target_guest;
  current_revision := coalesce(current_revision, 0);
  if expected_revision is distinct from current_revision then
    raise exception using errcode = '40001', message = 'banquet_personal_order_changed';
  end if;
  insert into public.banquet_personal_orders (guest_id, revision, items)
  values (target_guest, current_revision + 1, order_items)
  on conflict (guest_id) do update set revision = excluded.revision, items = excluded.items;
  update public.banquet_signal set revision = revision + 1 where id = 1;
  return current_revision + 1;
end
$$;

revoke execute on function public.banquet_save_personal_order(integer,integer,jsonb) from public, anon;
grant execute on function public.banquet_save_personal_order(integer,integer,jsonb) to authenticated;

create or replace function public.banquet_publish(
  expected_revision integer, approved_menu integer, approved_seats integer[],
  approved_adjustments jsonb, approved_assignments jsonb, approved_fee integer, approved_tables integer default null
)
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  member_id integer;
  old_plan public.banquet_plan;
  new_plan public.banquet_plan;
  item jsonb;
  allocation record;
  dish_counts integer[][] := array[[5,1,1,1,0,0,11],[5,1,1,2,0,0,11],[5,1,1,2,0,0,11],[5,4,3,4,2,0,11]];
  stage integer;
begin
  select g.id into member_id
    from public.guests g where g.user_id = (select auth.uid()) and g.admin for share;
  if member_id is null then
    raise exception using errcode = '42501', message = 'banquet_organizer_required';
  end if;
  if (approved_tables is not null and approved_tables <> 2)
    or approved_menu is null or approved_menu not between 0 and 3 or approved_fee is null or approved_fee not between 0 and 45000
    or cardinality(approved_seats) is distinct from 15 or (select count(distinct n) from unnest(approved_seats) n where n between 0 and 14) <> 15
    or jsonb_typeof(approved_adjustments) is distinct from 'array'
    or jsonb_typeof(approved_assignments) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'banquet_invalid_plan';
  end if;
  if jsonb_array_length(approved_adjustments) > 64 or pg_column_size(approved_assignments) > 4096 then
    raise exception using errcode = '22023', message = 'banquet_invalid_plan';
  end if;
  for item in select value from jsonb_array_elements(approved_adjustments) loop
    if jsonb_typeof(item) <> 'array' or jsonb_array_length(item) <> 4
      or exists (select 1 from jsonb_array_elements(item) v where jsonb_typeof(v) <> 'number' or v::text !~ '^[0-9]{1,5}$') then
      raise exception using errcode = '22023', message = 'banquet_invalid_adjustment';
    end if;
    stage := (item->>0)::integer;
    if stage not between 0 and 6 or (item->>1)::integer >= dish_counts[approved_menu+1][stage+1]
      or (item->>2)::integer > 300 or (item->>3)::integer > 45000 then
      raise exception using errcode = '22023', message = 'banquet_invalid_adjustment';
    end if;
  end loop;
  if exists (
    select 1 from jsonb_array_elements(approved_adjustments) v
    group by v->0, v->1 having count(*) > 1
  ) then
    raise exception using errcode = '22023', message = 'banquet_duplicate_adjustment';
  end if;
  for allocation in select key, value from jsonb_each(approved_assignments) loop
    if allocation.key !~ '^(0|[1-9]|1[0-4])$' or jsonb_typeof(allocation.value) <> 'object'
      or (select count(*) from jsonb_each(allocation.value)) > 2
      or exists (
        select 1 from jsonb_each(allocation.value) a
        where key not in ('salad','hot') or jsonb_typeof(value) <> 'number' or value::text !~ '^[0-9]{1,2}$'
      ) then
      raise exception using errcode = '22023', message = 'banquet_invalid_assignment';
    end if;
    if (allocation.value->>'salad')::integer >= dish_counts[approved_menu+1][2]
      or (allocation.value->>'hot')::integer >= dish_counts[approved_menu+1][3] then
      raise exception using errcode = '22023', message = 'banquet_invalid_assignment';
    end if;
  end loop;

  select * into old_plan from public.banquet_plan where id = 1 for update;
  if old_plan.revision is distinct from expected_revision then
    raise exception using errcode = '40001', message = 'banquet_plan_changed';
  end if;
  update public.banquet_plan
  set revision = revision + 1, menu = approved_menu, seats = approved_seats, fee = approved_fee,
    adjustments = approved_adjustments, assignments = approved_assignments,
    table_count = coalesce(approved_tables, old_plan.table_count)
  where id = 1 returning * into new_plan;
  update public.banquet_signal set revision = revision + 1 where id = 1;
  return new_plan.revision;
end
$$;

create or replace function public.banquet_snapshot()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  member_id integer;
  organizer boolean;
begin
  select g.id, g.admin into member_id, organizer from public.guests g where g.user_id = (select auth.uid());
  if member_id is null then
    raise exception using errcode = '42501', message = 'banquet_membership_required';
  end if;
  return jsonb_build_object(
    'member', member_id, 'admin', organizer,
    'menu_authors', coalesce((select jsonb_object_agg(menu, author) from public.banquet_menu_authors), '{}'::jsonb),
    'guests', (
      select jsonb_agg(jsonb_build_object(
        'id', g.id, 'name', g.profile->>1,
        'drink_group', case
          when g.profile->>2 in ('strong','other','none') then g.profile->>2
          else 'unknown'
        end,
        'profile', case when organizer or g.id = member_id then g.profile else null end
      ) order by g.id)
      from public.guests g
    ),
    'seating_rules', '[]'::jsonb,
    'funding_summary', (
      select jsonb_build_object('paid', count(*) filter (where f.amount > 0), 'collected', coalesce(sum(f.amount), 0))
      from public.banquet_guest_facts f
    ),
    'funding', case when organizer then (
      select jsonb_build_object('records', jsonb_agg(to_jsonb(f) order by f.guest_id))
      from public.banquet_guest_facts f
    ) else null end,
    'plan', (select to_jsonb(p) from public.banquet_plan p where id = 1),
    'wishes', coalesce((
      select jsonb_agg(to_jsonb(w) order by w.guest_id)
      from public.banquet_wishes w where organizer or w.guest_id = member_id
    ), '[]'::jsonb),
    'extra_orders', coalesce((
      select jsonb_agg(to_jsonb(o) order by o.created_at, o.id)
      from public.banquet_extra_orders o where organizer or o.guest_id=member_id
    ), '[]'::jsonb),
    'personal_orders', coalesce((
      select jsonb_agg(to_jsonb(o) order by o.guest_id)
      from public.banquet_personal_orders o where organizer or o.guest_id = member_id
    ), '[]'::jsonb),
    'events', '[]'::jsonb
  );
end
$$;

notify pgrst, 'reload schema';
commit;
