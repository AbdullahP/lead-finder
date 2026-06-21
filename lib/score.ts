// Lead scoring + hard filters — PLAN.md §2.
//
// score = 40*review_volume_factor + 20*rating_factor
//       + 20*category_fit         + 20*region_fit
//
//   review_volume_factor = min(review_count, 50) / 50      (saturates at 50 reviews)
//   rating_factor        = clamp((rating - 3.5) / 1.5, 0, 1)  (3.5★ = 0, 5.0★ = 1)
//   category_fit         = 1.0 when the lead matches the target craft
//   region_fit           = 1.0 in the target province, lower otherwise
//
// Hard filters applied BEFORE scoring: website empty/null, review_count >= 3, phone present.

export interface Lead {
  name: string;
  craft: string; // target trade slug we searched for, e.g. 'painter'
  category: string | null; // raw Google business type
  phone: string | null;
  address: string | null;
  city: string | null;
  province: string | null;
  rating: number | null;
  review_count: number | null;
  website: string | null;
}

export interface ScoreContext {
  /** Trade slug we searched for, e.g. 'painter'. */
  targetCraft: string;
  /** Province we targeted, e.g. 'Utrecht'. Compared case-insensitively to lead.province. */
  targetProvince: string;
}

const clamp = (v: number, min: number, max: number): number =>
  Math.min(Math.max(v, min), max);

const isBlank = (v: string | null | undefined): boolean => !v || v.trim() === '';

/** A lead is worth scoring only if it has the buying signal and is reachable. */
export function passesHardFilters(lead: Lead): boolean {
  const websiteEmpty = isBlank(lead.website);
  const hasPhone = !isBlank(lead.phone);
  const enoughReviews = (lead.review_count ?? 0) >= 3;
  return websiteEmpty && hasPhone && enoughReviews;
}

export function reviewVolumeFactor(reviewCount: number | null): number {
  return Math.min(reviewCount ?? 0, 50) / 50;
}

export function ratingFactor(rating: number | null): number {
  if (rating == null) return 0;
  return clamp((rating - 3.5) / 1.5, 0, 1);
}

export function categoryFit(lead: Lead, ctx: ScoreContext): number {
  return lead.craft.toLowerCase() === ctx.targetCraft.toLowerCase() ? 1.0 : 0.6;
}

export function regionFit(lead: Lead, ctx: ScoreContext): number {
  if (isBlank(lead.province)) return 0.6; // unknown province — partial credit
  return lead.province!.toLowerCase().includes(ctx.targetProvince.toLowerCase())
    ? 1.0
    : 0.6;
}

/** Final 0–100 lead score. Round to one decimal for readability. */
export function scoreLead(lead: Lead, ctx: ScoreContext): number {
  const raw =
    40 * reviewVolumeFactor(lead.review_count) +
    20 * ratingFactor(lead.rating) +
    20 * categoryFit(lead, ctx) +
    20 * regionFit(lead, ctx);
  return Math.round(raw * 10) / 10;
}
