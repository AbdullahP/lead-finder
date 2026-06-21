-- lead-finder — leads table (PLAN.md §3)
-- Run this once in the Supabase SQL editor (Dashboard > SQL Editor > New query).
-- place_id is UNIQUE so re-running the fetch script upserts/dedupes instead of duplicating.

create table if not exists public.leads (
  place_id      text primary key,            -- Google place_id; dedupe key
  name          text not null,
  craft         text not null,               -- target trade slug, e.g. 'painter'
  category      text,                         -- raw Google business type (additive to PLAN §3; see PLAN.md)
  phone         text,
  email         text,                         -- nullable; not populated in step 1 (no enrichment)
  address       text,
  city          text,
  province      text,
  rating        numeric,
  review_count  integer,
  website       text,                         -- NULL/empty IS the buying signal
  score         numeric,
  status        text not null default 'new',  -- new | contacted | replied | won | dead
  mockup_url    text,
  created_at    timestamptz not null default now()
);

-- Helpful for sorting your worklist.
create index if not exists leads_score_idx on public.leads (score desc);
create index if not exists leads_status_idx on public.leads (status);
