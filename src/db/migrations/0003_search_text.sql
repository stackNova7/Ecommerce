-- Puts everything a shopper might type about a product into one line: names, department, details,
-- colours, sizes and SKUs. The database keeps it current whichever screen or upload made the change.
create function product_search_text(p products) returns text
language sql stable set search_path = public as $$
  select lower(concat_ws(' ',
    p.name_en, p.name_hi,
    (select concat_ws(' ', c.name_en, c.name_hi) from categories c where c.id = p.category_id),
    -- Numbers and yes/no answers say nothing without their label, so only words are kept.
    (select string_agg(a.value #>> '{}', ' ') from jsonb_each(p.attributes) a
      where jsonb_typeof(a.value) = 'string'),
    (select string_agg(distinct o.value, ' ') from variants v, jsonb_each_text(v.options) o
      where v.product_id = p.id and v.is_active),
    (select string_agg(v.sku, ' ') from variants v where v.product_id = p.id and v.is_active)
  ))
$$;
--> statement-breakpoint
create function set_product_search_text() returns trigger
language plpgsql set search_path = public as $$
begin
  new.search_text := product_search_text(new);
  return new;
end $$;
--> statement-breakpoint
create trigger products_search_text
  before insert or update on products
  for each row execute function set_product_search_text();
--> statement-breakpoint
create function refresh_product_search_text() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_table_name = 'categories' then
    update products set search_text = '' where category_id = new.id;
  elsif tg_op = 'DELETE' then
    update products set search_text = '' where id = old.product_id;
  else
    update products set search_text = '' where id = new.product_id;
  end if;
  return null;
end $$;
--> statement-breakpoint
create trigger variants_search_text
  after insert or delete or update of sku, options, is_active on variants
  for each row execute function refresh_product_search_text();
--> statement-breakpoint
create trigger categories_search_text
  after update of name_en, name_hi on categories
  for each row execute function refresh_product_search_text();
--> statement-breakpoint
update products set search_text = '';
