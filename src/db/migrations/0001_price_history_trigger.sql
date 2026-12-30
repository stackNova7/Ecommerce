-- Records every price a version has had. The law requires the lowest price of the last 30 days
-- next to a discount, so this is done by the database and cannot be skipped or edited by the store.
create function record_price() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.price_paise = old.price_paise then
    return new;
  end if;
  update price_history set ends_at = now() where variant_id = new.id and ends_at is null;
  insert into price_history (variant_id, price_paise, starts_at) values (new.id, new.price_paise, now());
  return new;
end $$;
--> statement-breakpoint
create trigger variants_record_price
  after insert or update of price_paise on variants
  for each row execute function record_price();
