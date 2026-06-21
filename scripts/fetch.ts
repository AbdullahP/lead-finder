// lead-finder — step 1: ingest + score (PLAN.md §3, §6)
//
// Fetches Google Maps businesses for a trade in one Dutch region via the Outscraper
// API (base Google Maps scrape ONLY — no email/contacts enrichment), filters to the
// website-less buying signal, scores them, and upserts into Supabase keyed on place_id.
//
// Run:  npm run fetch                          (defaults: schildersbedrijf, Utrecht, 100)
//       npm run fetch -- --region "Gelderland" --limit 200
//       npm run fetch -- --craft painter --query "schildersbedrijf" --region Utrecht

import { config as loadEnv } from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import {
  scoreLead,
  passesHardFilters,
  type Lead,
  type ScoreContext,
} from '../lib/score.ts';

loadEnv({ path: '.env.local' });

// ---------------------------------------------------------------------------
// Config & secrets
// ---------------------------------------------------------------------------

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v || v.trim() === '') {
    console.error(
      `\n✗ Missing required env var: ${name}\n` +
        `  Add it to .env.local (see .env.example), then re-run.\n`,
    );
    process.exit(1);
  }
  return v.trim();
}

const OUTSCRAPER_API_KEY = requireEnv('OUTSCRAPER_API_KEY');
const SUPABASE_URL = requireEnv('SUPABASE_URL');
const SUPABASE_SERVICE_ROLE_KEY = requireEnv('SUPABASE_SERVICE_ROLE_KEY');

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const SEARCH_TERM = arg('query', 'schildersbedrijf'); // Dutch Google Maps search term
const CRAFT = arg('craft', 'painter'); // trade slug stored on each lead
const REGION = arg('region', 'Utrecht'); // Dutch province / region
const LIMIT = Math.max(1, parseInt(arg('limit', '100'), 10) || 100); // records to fetch

// ---------------------------------------------------------------------------
// Outscraper — Google Maps Search (base scrape only)
// ---------------------------------------------------------------------------

const OUTSCRAPER_BASE = 'https://api.outscraper.cloud';

interface RawPlace {
  place_id?: string;
  google_id?: string;
  name?: string;
  phone?: string;
  full_address?: string;
  address?: string;
  city?: string;
  state?: string; // province for NL listings
  rating?: number | string;
  reviews?: number | string;
  reviews_count?: number | string;
  site?: string; // Outscraper's website field
  website?: string;
  type?: string;
  category?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Calls Outscraper Google Maps Search. Handles both the synchronous 200 response
 * and the asynchronous 202 (poll results_location until finished).
 */
async function outscraperSearch(): Promise<RawPlace[]> {
  const url = new URL('/maps/search-v3', OUTSCRAPER_BASE);
  url.searchParams.set('query', `${SEARCH_TERM}, ${REGION}, Netherlands`);
  url.searchParams.set('limit', String(LIMIT));
  url.searchParams.set('language', 'nl');
  url.searchParams.set('region', 'NL');
  url.searchParams.set('async', 'false'); // try synchronous first
  // NOTE: deliberately no email/contacts enrichment params — base scrape only.

  const headers = { 'X-API-KEY': OUTSCRAPER_API_KEY };

  console.log(
    `→ Outscraper: "${SEARCH_TERM}" in ${REGION}, NL (limit ${LIMIT})…`,
  );
  const res = await fetch(url, { headers });

  if (res.status === 200) {
    const json = (await res.json()) as { data?: unknown };
    return flattenPlaces(json.data);
  }

  if (res.status === 202) {
    const json = (await res.json()) as { results_location?: string };
    if (!json.results_location) {
      throw new Error('Outscraper returned 202 without a results_location.');
    }
    return pollResults(json.results_location, headers);
  }

  const body = await res.text();
  throw new Error(`Outscraper request failed (HTTP ${res.status}): ${body}`);
}

async function pollResults(
  location: string,
  headers: Record<string, string>,
): Promise<RawPlace[]> {
  const maxAttempts = 40; // ~40 * 3s = 2 min
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    await sleep(3000);
    const res = await fetch(location, { headers });
    if (!res.ok) continue;
    const json = (await res.json()) as { status?: string; data?: unknown };
    const status = (json.status ?? '').toLowerCase();
    if (status === 'success' || status === 'finished') {
      return flattenPlaces(json.data);
    }
    process.stdout.write(`  …polling (${attempt}/${maxAttempts}) status=${json.status}\r`);
  }
  throw new Error('Outscraper async job did not finish within the timeout.');
}

/** search-v3 returns data as an array-of-arrays (one inner array per query). */
function flattenPlaces(data: unknown): RawPlace[] {
  if (!Array.isArray(data)) return [];
  const flat: RawPlace[] = [];
  for (const item of data) {
    if (Array.isArray(item)) flat.push(...(item as RawPlace[]));
    else if (item && typeof item === 'object') flat.push(item as RawPlace);
  }
  return flat;
}

// ---------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------

function toNumber(v: number | string | undefined): number | null {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

interface LeadRow extends Lead {
  place_id: string;
  score: number;
}

function mapPlace(raw: RawPlace): (Lead & { place_id: string }) | null {
  const place_id = raw.place_id ?? raw.google_id;
  const name = raw.name;
  if (!place_id || !name) return null; // can't dedupe / use it without these

  return {
    place_id,
    name,
    craft: CRAFT,
    category: raw.type ?? raw.category ?? null,
    phone: raw.phone ?? null,
    address: raw.full_address ?? raw.address ?? null,
    city: raw.city ?? null,
    province: raw.state ?? null,
    rating: toNumber(raw.rating),
    review_count: toNumber(raw.reviews ?? raw.reviews_count) ?? 0,
    website: raw.site ?? raw.website ?? null,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const ctx: ScoreContext = { targetCraft: CRAFT, targetProvince: REGION };

  const raw = await outscraperSearch();
  const mapped = raw.map(mapPlace).filter((l): l is Lead & { place_id: string } => l !== null);

  const qualified = mapped.filter(passesHardFilters);
  const rows: LeadRow[] = qualified.map((lead) => ({
    ...lead,
    score: scoreLead(lead, ctx),
  }));
  rows.sort((a, b) => b.score - a.score);

  // Upsert. Only the columns we send are written; status/created_at keep their
  // defaults on insert and their existing values on update (outreach state preserved).
  let upserted = 0;
  if (rows.length > 0) {
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false },
    });
    const { error, count } = await supabase
      .from('leads')
      .upsert(rows, { onConflict: 'place_id', count: 'exact' });
    if (error) {
      console.error(`\n✗ Supabase upsert failed: ${error.message}`);
      if (error.message.toLowerCase().includes('does not exist')) {
        console.error('  Did you run supabase/schema.sql in the Supabase SQL editor?');
      }
      process.exit(1);
    }
    upserted = count ?? rows.length;
  }

  // Report
  console.log('\n──────────── lead-finder · step 1 ────────────');
  console.log(`  fetched:        ${mapped.length} businesses`);
  console.log(`  website-less:   ${qualified.length} passed hard filters (no site, ≥3 reviews, has phone)`);
  console.log(`  upserted:       ${upserted} into Supabase 'leads'`);
  console.log('──────────────────────────────────────────────\n');

  printTop(rows.slice(0, 30));
}

function printTop(rows: LeadRow[]): void {
  if (rows.length === 0) {
    console.log('No qualifying leads. Try a different --region or raise --limit.');
    return;
  }
  console.log(`Top ${rows.length} by score:\n`);
  const table = rows.map((r) => ({
    name: (r.name ?? '').slice(0, 34),
    city: (r.city ?? '').slice(0, 16),
    phone: r.phone ?? '',
    rating: r.rating ?? '',
    reviews: r.review_count ?? 0,
    score: r.score,
  }));
  console.table(table);
}

main().catch((err) => {
  console.error(`\n✗ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
