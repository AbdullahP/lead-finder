# lead-finder — Technical Advisory & PLAN.md

## Context

You're validating a lead-gen idea: find small Dutch trade businesses (start with
painters / schildersbedrijven) that are **listed on Google Maps but have no website**,
then offer to build them one. A Maps listing with reviews but no website link is a strong
buying signal — active, spending to be found, visible gap.

This document is the deliverable: a researched recommendation. **No production code is
written yet.** The single execution step at the end is to commit this as `PLAN.md` in the
repo root. Everything below reflects verified 2025/2026 facts (sources inline).

**Decisions locked with you:**
- Data source for validation: **Outscraper free tier** (no Google Cloud billing).
- Eventual outreach channel: **email**, automated (possibly via Make.com); costs OK.
- Honest caveat baked in: no-website businesses are the *hardest* to find an email for, so
  the plan treats **phone as the always-present contact** and email as best-effort.

---

## 1. Data source options

| Approach | Cost | Returns reviews+website? | Setup friction | ToS / legal risk | Reliability |
|---|---|---|---|---|---|
| **Google Places API (New)** | Free caps then $17–$35 /1k (see §4) | Yes (`websiteUri`, `rating`, `userRatingCount`) | **High** — needs Cloud billing **+ credit card** even for free tier | Low (official API), but caching/display ToS limits | High, authoritative |
| **OSM / Overpass** | Free | **No reviews/ratings**; `website` tag often just absent (not "no website") | Low (no account) | ODbL share-alike if you redistribute enriched data | **Low for small Dutch trades** — undercounts home/mobile businesses |
| **Outscraper (3rd-party Maps data)** | **500 free records/mo**, then $3/1k, $1/1k >100k | **Yes** — website, rating, review count, phone, address in one call | **Very low** — email signup, API key, no GCP | Medium (provider absorbs scraping; you're their customer) | High — mirrors Google Maps |
| **DIY browser scraping (Puppeteer/Playwright)** | Free infra + your time | Yes if you parse it | Medium build, high maintenance | **Highest** — direct Google Maps ToS breach; brittle to layout changes | Fragile |

**Key verified facts:**
- **Google Places API (New)** still **requires a billing account with a credit card** even to
  use the post-Feb-2025 free monthly caps (10k Essentials / 5k Pro / **1k Enterprise** calls).
  The `websiteUri` field lives in the **Enterprise** field-mask SKU — the most expensive tier.
  That's exactly the friction you wanted to avoid for validation.
  (developers.google.com/maps/documentation/places/web-service/usage-and-billing)
- **OSM/Overpass** is genuinely free and queryable (`craft=painter`, `[!"website"]` filter
  works — sample below), but it **has no review counts** (rating proposals were rejected) and
  **systematically undercounts** small trades with no storefront. Half your scoring signal
  (reviews) simply isn't there. Good as a *free supplement*, not a sole source.
- **Outscraper** returns the full record (name, phone, address, rating, review count, website
  field) and gives **500 free Google Maps records per month with no Google Cloud account**.
  (outscraper.com/pricing)

**Picks:**
- **(a) Zero-budget validation → Outscraper free tier.** 500 free records/month covers
  20–50 qualified leads many times over, needs no billing setup, and returns the review +
  website signal you score on. Use **OSM/Overpass as a free cross-check** when handy.
- **(b) Scaled phase → Google Places API (New)** once volume justifies setting up billing and
  you want first-party data/freshness, **or** stay on Outscraper at $1–3/1k if you'd rather not
  run the API yourself. At your likely scale, Outscraper stays cheaper and lower-maintenance
  well past validation.

Avoid DIY browser scraping — highest ToS risk and maintenance for no advantage over Outscraper.

---

## 2. Lead qualification (scoring)

You want website-less businesses ranked so a painter with 40 reviews beats one with 2. After
filtering to `website is empty`, score each lead 0–100:

```
score =  40 * review_volume_factor      # demand / activity — the strongest signal
       + 20 * rating_factor             # quality (and credibility of the review count)
       + 20 * category_fit              # how well the trade converts for you
       + 20 * region_fit                # proximity / target area

review_volume_factor = min(review_count, 50) / 50        # saturates at 50 reviews
rating_factor        = clamp((rating - 3.5) / 1.5, 0, 1) # 3.5★ = 0, 5.0★ = 1
category_fit         = 1.0 painter (your beachhead) → lower for later trades
region_fit           = 1.0 in target province → taper by distance
```

**Rationale:** review count is the activity signal (they're paying attention to their Maps
presence), so it gets the most weight and saturates so a 200-review outlier doesn't dominate.
Rating gates out the chronically-bad and de-risks fake-review listings. Category and region let
you focus the beachhead. Keep it a transparent weighted sum in a spreadsheet/SQL view — no ML.

**Hard filters before scoring:** `website` empty/null, `review_count >= 3` (drops dead
listings), has a phone number. Sort by score, work the top of the list.

---

## 3. Technical stack (minimal)

You already run Supabase + Vercel + Next.js. Lean into it; add nothing new.

| Need | Choice | Why |
|---|---|---|
| Query data source | **Outscraper REST API** via a tiny Node/TS script (`scripts/fetch.ts`) | One HTTP call per `craft + city`; returns full records. No SDK lock-in. |
| Filter missing-website | Plain TS filter + scoring function (`lib/score.ts`) | It's a weighted sum; no library. |
| Enrich | Comes back in the same Outscraper payload (name, phone, address, rating, reviews) | No separate enrichment call for core fields. |
| Store | **Supabase table `leads`** | You already use it; gives SQL sorting, dedupe by `place_id`, a status column for outreach tracking. Start here — skip CSV-only. |
| Export | Supabase → CSV via dashboard, or a `/leads` Next.js page with a "download CSV" button | Clean list you can act on; the page doubles as your outreach console later. |

**Minimal `leads` schema:** `place_id (unique)`, `name`, `craft`, `phone`, `email (nullable)`,
`address`, `city`, `province`, `rating`, `review_count`, `website (null = the signal)`,
`score`, `status` (`new`/`contacted`/`replied`/`won`/`dead`), `mockup_url`, `created_at`.

`place_id` unique constraint = free dedupe across repeated runs. This is barely more work than
CSV and immediately gives you sorting, dedupe, and outreach state — worth it.

---

## 4. Cost analysis (monthly, by lookup volume)

"Lookup" = one business record returned.

| Volume | Outscraper (recommended) | Google Places API (New) | OSM/Overpass |
|---|---|---|---|
| **100** | **€0** (within 500 free/mo) | €0 within free caps **but** billing acct required; Text Search Enterprise ~$35/1k → ~$3.50 if over | €0 |
| **1,000** | **~$1.50** (500 free + 500 × $3/1k) | Search + Details w/ `websiteUri` (Enterprise SKU) ≈ $35/1k search + $25/1k details ≈ **~$60** after free caps | €0 |
| **10,000** | **~$28.50** (500 free + 9,500 × $3/1k) | ≈ **$500–600** (Enterprise-tier search + details, past free caps) | €0 |

Notes:
- Google's $300 new-customer trial credit can absorb early Places usage, but the **credit card +
  billing account requirement** is the real cost during validation — it's friction, not euros.
- Outscraper **email enrichment is billed separately** and, critically, mostly works by scraping
  the business's *own website* — which your targets don't have (see §5/§6). Budget for it only
  where a Facebook/Instagram page exists.
- **Cheapest viable path: Outscraper free tier → spillover at $3/1k.** You can run the entire
  validation (and a good chunk of early scaling) for **under €30/month.**

---

## 5. "Wow" outreach angle — auto-generated mockup

**Feasibility: high, and it's your real differentiator.** You already have Next.js + Tailwind +
Vercel — the perfect stack for this.

**Simplest approach (recommended):**
1. Build **one** polished, generic "painter business" template as a Next.js dynamic route:
   `/preview/[place_id]`, populated from the lead's real `name`, `city`, `phone`, `rating`,
   `review_count`, and a stock trade hero image. Tailwind for a clean modern look.
2. Each lead gets a **personalized live URL** (`leadfinder.vercel.app/preview/<place_id>`) you
   drop into outreach: *"I built a quick example site for {{name}} — have a look: <link>."*
   A live, real, their-name site beats a screenshot and beats a pitch.
3. Optional polish: an LLM (Claude) writes 2–3 sentences of bespoke copy per lead from its
   category/reviews to make each preview feel hand-made. Cheap, high perceived effort.
4. If you want an image for the email body, generate it with **Vercel OG image** (already in your
   stack, zero extra infra) or a screenshot service (screenshotone/Puppeteer) against the
   preview URL.

**Effort:** ~1 day for the template + dynamic route. Marginal cost per lead ≈ €0 (Vercel hosting;
optional ~$0.01 of Claude tokens for custom copy). This is where your dev skill compounds.

---

## 6. Recommended next step (build this first)

**Build the Outscraper → Supabase ingestion + scoring script, run it once for
`craft=painter` across one Dutch region, and hand-verify the top ~30 leads.**

Concretely, the first thing to build:
1. `scripts/fetch.ts` — call Outscraper Google Maps for "schildersbedrijf" in, say, the Utrecht
   or Gelderland region (free tier), upsert results into a Supabase `leads` table keyed on
   `place_id`.
2. `lib/score.ts` — the §2 weighted score; compute it on insert.
3. A SQL view / quick `/leads` page sorted by score, filtered to `website is null`.

**Why this first:** it's the smallest thing that proves the *core hypothesis* — that enough
website-less painters with real review counts actually exist in your target region to be worth
pursuing — **before** you invest in the mockup generator or any email automation. If the top 30
look like real, reachable, genuinely-website-less businesses, you've validated the data engine
and can move to outreach. If they don't, you've spent €0 and one script to learn that.

**Sequence after that:** (1) manually phone/WhatsApp 5–10 of the top leads to test the pitch →
(2) build the `/preview/[place_id]` mockup template → (3) layer email enrichment + Make.com
automation last, since email is the hardest/most-failure-prone piece for this exact audience.

---

### Open risk to watch
Email-first automation fights the grain of the niche: **no-website businesses usually have no
discoverable email.** Phone is near-universal in the data; email is sparse and often only
reachable via KvK registration or a Facebook page. Validate that you can actually *get* emails
for a meaningful share of top leads before committing the automation build — otherwise lead with
phone/WhatsApp for the manual validation round and treat email automation as phase 2.

---

## Execution checklist (once approved)
- [ ] Save this document as `PLAN.md` in the repo root.
- [ ] Create Outscraper account, grab API key, store in `.env.local` (and Vercel env).
- [ ] Create Supabase `leads` table with the §3 schema + unique `place_id`.
- [ ] Write `scripts/fetch.ts` (Outscraper → upsert) and `lib/score.ts`.
- [ ] Run once for painters in one region; export top ~30 and eyeball them.
