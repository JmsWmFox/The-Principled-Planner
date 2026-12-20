create table if not exists public.decision_research_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  usage_date date not null,
  request_count integer not null check (request_count between 1 and 8),
  primary key (user_id, usage_date)
);

alter table public.decision_research_usage enable row level security;
revoke all on public.decision_research_usage from anon, authenticated;

create or replace function public.consume_decision_research_quota()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  next_count integer;
begin
  if auth.uid() is null then
    return false;
  end if;

  insert into public.decision_research_usage (user_id, usage_date, request_count)
  values (auth.uid(), (now() at time zone 'utc')::date, 1)
  on conflict (user_id, usage_date)
  do update
    set request_count = public.decision_research_usage.request_count + 1
    where public.decision_research_usage.request_count < 8
  returning request_count into next_count;

  return found;
end;
$$;

revoke all on function public.consume_decision_research_quota() from public, anon;
grant execute on function public.consume_decision_research_quota() to authenticated;
