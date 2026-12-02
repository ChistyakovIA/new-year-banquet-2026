begin;

create table public.banquet_table_menu (
  id integer primary key check (id = 1),
  revision integer not null default 0,
  rows jsonb not null default '[]' check (jsonb_typeof(rows) = 'array'),
  seating_decisions jsonb not null default '{}',
  menu_notes jsonb not null default '{}'
);

insert into public.banquet_table_menu (id) values (1);
alter table public.banquet_table_menu enable row level security;
revoke all on public.banquet_table_menu from public, anon, authenticated;
revoke execute on function public.banquet_save_wish(integer,integer,integer,integer,text,text,text,jsonb) from public, anon, authenticated;

create function public.banquet_save_table_menu(expected_revision integer, menu_rows jsonb)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  row jsonb;
  version integer;
  allowed_ids integer[];
begin
  if not exists (select 1 from public.guests where user_id = (select auth.uid()) and admin) then
    raise exception using errcode = '42501', message = 'banquet_organizer_required';
  end if;
  if jsonb_typeof(menu_rows) is distinct from 'array' or pg_column_size(menu_rows) > 26000 then
    raise exception using errcode = '22023', message = 'banquet_invalid_table_menu';
  end if;
  if jsonb_array_length(menu_rows) > 60 then
    raise exception using errcode = '22023', message = 'banquet_invalid_table_menu';
  end if;
  for row in select value from jsonb_array_elements(menu_rows) loop
    if jsonb_typeof(row) <> 'object'
       or row->>'table' is null or row->>'table' not in ('1','2')
       or row->>'kind' is null or row->>'kind' not in ('food','alcohol')
       or jsonb_typeof(row->'name') is distinct from 'string' or length(btrim(row->>'name')) not between 1 and 150
       or jsonb_typeof(row->'unit') is distinct from 'string' or length(btrim(row->>'unit')) not between 1 and 30
       or (row->>'quantity' is not null and row->>'quantity' !~ '^[1-9][0-9]{0,2}$')
       or (row->>'price_cents' is not null and row->>'price_cents' !~ '^(0|[1-9][0-9]{0,6})$')
       or jsonb_typeof(row->'guest_ids') is distinct from 'array'
    then
      raise exception using errcode = '22023', message = 'banquet_invalid_table_menu';
    end if;
    select case when row->>'table' = '1' then seats[1:9] else seats[10:15] end
      into allowed_ids from public.banquet_plan where id=1;
    if jsonb_array_length(row->'guest_ids') > cardinality(allowed_ids) or exists (
      select 1 from jsonb_array_elements(row->'guest_ids') as guest
      where jsonb_typeof(guest) <> 'number' or not exists (
        select 1 from unnest(allowed_ids) id where id::text = guest::text
      )
    ) or (select count(distinct guest) from jsonb_array_elements(row->'guest_ids') guest)
      <> jsonb_array_length(row->'guest_ids') then
      raise exception using errcode = '22023', message = 'banquet_invalid_table_guests';
    end if;
  end loop;
  update public.banquet_table_menu set rows=menu_rows, revision=revision+1
    where id=1 and revision=expected_revision returning revision into version;
  if not found then raise exception using errcode='40001', message='banquet_table_menu_changed'; end if;
  update public.banquet_signal set revision=revision+1 where id=1;
  return version;
end
$$;
revoke execute on function public.banquet_save_table_menu(integer,jsonb) from public, anon;
grant execute on function public.banquet_save_table_menu(integer,jsonb) to authenticated;

create function public.banquet_publish_seats(expected_revision integer, ordered_seats integer[])
returns integer
language plpgsql security definer set search_path=''
as $$
declare version integer;
begin
  if not exists (select 1 from public.guests where user_id=(select auth.uid()) and admin) then
    raise exception using errcode='42501', message='banquet_organizer_required';
  end if;
  if cardinality(ordered_seats) is distinct from 15
    or (select count(distinct g.id) from unnest(ordered_seats) p(id) join public.guests g on g.id=p.id) <> 15 then
    raise exception using errcode='22023', message='banquet_invalid_seats';
  end if;
  update public.banquet_plan set seats=ordered_seats, revision=revision+1
    where id=1 and revision=expected_revision returning revision into version;
  if not found then raise exception using errcode='40001', message='banquet_plan_changed'; end if;
  update public.banquet_signal set revision=revision+1 where id=1;
  return version;
end
$$;
revoke execute on function public.banquet_publish_seats(integer,integer[]) from public, anon;
grant execute on function public.banquet_publish_seats(integer,integer[]) to authenticated;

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
    'table_menu', (
      select jsonb_build_object(
        'revision', t.revision,
        'serving', coalesce((
          select jsonb_agg(to_jsonb(d) order by d."table", d.stage, d.name)
          from (
            select case when pos <= 9 then 1 else 2 end as "table",
              coalesce(item->>'stage','hot') stage, item->>'name' name, sum((item->>'quantity')::integer) quantity
            from public.banquet_plan p
            cross join lateral unnest(p.seats) with ordinality s(guest_id,pos)
            join public.banquet_personal_orders orders on orders.guest_id=s.guest_id
            cross join lateral jsonb_array_elements(orders.items) item
            where p.id=1
            group by 1,2,3
          ) d
        ), '[]'::jsonb),
        'rows', case when organizer then t.rows else coalesce((
          select jsonb_agg((r.value - 'guest_ids') || jsonb_build_object(
            'participants', split.total,
            'my_share_cents', case when split.position is not null and split.total > 0
              then ((r.value->>'price_cents')::bigint * (r.value->>'quantity')::bigint) / split.total
                 + case when split.position <= ((r.value->>'price_cents')::bigint * (r.value->>'quantity')::bigint) % split.total
                        then 1 else 0 end
              else null end
          ) order by r.ordinality)
          from jsonb_array_elements(t.rows) with ordinality r
          cross join public.banquet_plan p
          cross join lateral (
            select count(*) total, max(number) filter (where id = member_id) position
            from (
              select id, row_number() over(order by id) number
              from unnest(case when r.value->>'table'='1' then p.seats[1:9] else p.seats[10:15] end) id
              where r.value->>'kind'='food' or r.value->'guest_ids' @> jsonb_build_array(id)
            ) s
          ) split
          where p.id=1
        ), '[]'::jsonb) end,
        'seating_decisions', case when organizer then t.seating_decisions else '{}'::jsonb end,
        'notes', jsonb_build_object(
          'tables', coalesce(t.menu_notes->'tables','{}'::jsonb),
          'guests', case when organizer then coalesce(t.menu_notes->'guests','{}'::jsonb)
            else jsonb_build_object(member_id::text,t.menu_notes->'guests'->member_id::text) end
        )
      ) from public.banquet_table_menu t where t.id=1
    ),
    'events', '[]'::jsonb
  );
end
$$;

notify pgrst, 'reload schema';
commit;
