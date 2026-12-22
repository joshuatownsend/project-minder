import type { AdvisorUsage } from "./types";
import { extractCacheCreate1hTokens } from "./cacheTtl";

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Advisor calls recorded in one assistant message's `usage.iterations`.
 *
 * When Claude consults the advisor mid-message, the transcript records the call
 * as an `advisor_message` iteration with its own `model` and token counts, and
 * leaves it out of the message's top-level `usage`. On the reference corpus the
 * top-level figures equalled the sum of the `message` iterations alone in all
 * 1,759 advisor-bearing records, so these tokens have to be ADDED.
 *
 * Every transcript line of a message repeats the same `iterations`. Callers must
 * read them once per `message.id`, the same rule as the rest of `usage`.
 *
 * `fallback_message` iterations are ignored on purpose: for those, the top-level
 * usage already is the fallback's own.
 *
 * Returns undefined when there are none, so ordinary turns carry no extra field.
 */
export function extractAdvisorUsage(usage: unknown): AdvisorUsage[] | undefined {
  const iterations = (usage as { iterations?: unknown } | null | undefined)?.iterations;
  if (!Array.isArray(iterations)) return undefined;
  const calls: AdvisorUsage[] = [];
  for (const it of iterations) {
    if (it?.type !== "advisor_message" || typeof it.model !== "string" || !it.model) continue;
    calls.push({
      model: it.model,
      inputTokens: count(it.input_tokens),
      outputTokens: count(it.output_tokens),
      cacheCreateTokens: count(it.cache_creation_input_tokens),
      cacheCreate1hTokens: extractCacheCreate1hTokens(it),
      cacheReadTokens: count(it.cache_read_input_tokens),
    });
  }
  return calls.length > 0 ? calls : undefined;
}
