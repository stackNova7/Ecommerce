-- Runs after every migration, so new tables are never left open.
-- The store connects as zuno_app, which can read and write rows but cannot change tables.
-- Supabase's public roles get nothing.
do $$
declare t record; r text;
begin
  if not exists (select from pg_roles where rolname = 'zuno_app') then
    create role zuno_app nologin;
  end if;
  grant usage on schema public to zuno_app;

  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t.tablename);
    execute format('grant select, insert, update, delete on public.%I to zuno_app', t.tablename);
    execute format('drop policy if exists store on public.%I', t.tablename);
    execute format('create policy store on public.%I to zuno_app using (true) with check (true)', t.tablename);
    foreach r in array array['anon', 'authenticated'] loop
      if exists (select from pg_roles where rolname = r) then
        execute format('revoke all on public.%I from %I', t.tablename, r);
      end if;
    end loop;
  end loop;

  -- Price history is evidence. Only the price trigger may write it.
  revoke insert, update, delete on public.price_history from zuno_app;
  revoke all on function public.record_price() from public;

  -- An invoice that somebody has is never changed or removed. It can only be marked as cancelled.
  revoke update, delete on public.invoices from zuno_app;
  grant update (cancelled_at) on public.invoices to zuno_app;
  revoke update, delete on public.credit_notes from zuno_app;

  -- What was said in a complaint stays as it was said.
  revoke update on public.complaint_messages from zuno_app;

  -- Nobody can tidy up the list of who changed what.
  revoke update, delete on public.audit_log from zuno_app;
end $$;
