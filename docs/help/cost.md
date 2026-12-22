# Cost Settings

Configure how project-minder displays costs and how it prices model usage.

## Display Currency

Choose the currency for all cost figures across the dashboard (Usage, Sessions, Stats, and project pages).

- Go to **Settings → Cost**
- Select a currency from the dropdown (30 currencies supported, powered by the Frankfurter API)
- The live exchange rate is shown below the selector
- Costs are stored in USD internally; the conversion is display-only

Exchange rates are cached for 24 hours in `~/.minder/exchange-rates.json`. If the Frankfurter API is unavailable, the last cached rate is used; if no cache exists, costs display in USD.

**Zero-decimal currencies** (JPY, KRW, IDR) show whole numbers with no fractional part.

## Pricing Rule Overrides

Override the per-model rates used to calculate session costs. Useful when Anthropic's published prices differ from what LiteLLM reports, or to model future pricing scenarios.

### Pattern syntax

Use `*` as a wildcard:

| Pattern | Matches |
|---|---|
| `claude-opus-4-7` | Exactly that model |
| `claude-opus-4*` | All Opus 4 variants |
| `*haiku*` | Any model with "haiku" in the name |
| `*` | All models |

Longer patterns take priority. If `claude-opus-4*` and `*` both match a model, the Opus rule wins.

### Rate fields

Each rule has four optional rate fields (USD per 1 million tokens). Leave a field blank to keep the LiteLLM default for that pricing dimension:

- **Input $/M** — input/prompt tokens
- **Output $/M** — output/completion tokens
- **Cache Read $/M** — tokens served from the prompt cache
- **Cache Write $/M** — tokens written into the prompt cache

### How cache writes are priced

Anthropic charges two different rates for writing to the prompt cache, depending
on the cache lifetime the request asked for:

| Cache TTL | Rate | Example (Claude Opus 5, $5/M base) |
| --- | --- | --- |
| 5 minutes (default) | 1.25× base input | $6.25 / M |
| 1 hour | 2× base input | $10 / M |

Minder reads the split from each turn's `usage.cache_creation` breakdown and
bills the two portions separately. **Claude Code writes its prompt cache at the
1-hour TTL**, so on a Claude Code transcript almost every cache-write token is
billed at the 2× rate. Transcripts old enough to predate that breakdown have no
split to read, and their cache writes are priced entirely at the 5-minute rate.

A **Cache Write $/M** override sets the 5-minute rate and scales the 1-hour rate
by the same proportion, preserving the 1.6× relationship between them.

### Long-context (>200K) pricing

A few Claude models charge a premium for prompts over 200,000 tokens. Where that
tier exists, the **whole request** — input, output *and* cache — is billed at the
higher rate, not just the tokens past the boundary. Minder selects the tier per
request, so a session of many ordinary turns is never billed long-context just
because its turns add up to more than 200K.

The tier reaches the cache rates too, which matters more than it sounds: a real
long-context turn arrives as a small amount of new input against a very large
cache read (say 5K input and 220K cache read), so the cache is most of the bill.
The cache multipliers apply on top of the tiered input rate rather than the base
one — for Sonnet 4.5, whose above-200K input is $6/M, that gives $0.60/M cache
read, $7.50/M for 5-minute writes and $12/M for 1-hour writes.

**A 1M context window does not imply a long-context surcharge.** Anthropic's
pricing page states that Claude 4.6 and later include the full 1M window at
standard pricing, so Fable 5.x, Opus 5.x / 4.8 / 4.7 / 4.6 and Sonnet 5.x / 4.6
are billed flat no matter how long the prompt gets. Two exceptions carry a
surcharge:

- The Sonnet 3.5–4.5 lineage, whose 1M window shipped as a priced beta at 2×
  input and 1.5× output above 200K.
- **Haiku 5.5**, whose boundary is **100K**, not 200K: $0.10/M input and $0.50/M
  output up to 100K prompt tokens, and five times that above it.

An **Input $/M**, **Output $/M**, **Cache Read $/M** or **Cache Write $/M**
override scales the matching long-prompt rate by the same proportion, so the tier
keeps its shape rather than leaving long prompts at the provider's list price.

### Fast mode

Fast mode (`speed: "fast"`) trades price for speed, at double the standard rate:

| Model | Fast input | Fast output |
|---|---|---|
| Fable 5.2 | $16/M | $80/M |
| Opus 5.5 and 5.6 | $8/M | $40/M |
| Opus 5 and 4.8 | $10/M | $50/M |

Minder reads `usage.speed` from each turn and prices fast turns from that table,
with each model's usual cache multipliers on top.

Two edges worth knowing:

- Fast pricing is flat across the whole context window, so there is no
  long-context tier stacked on top of it.
- A turn with **no** `speed` recorded is billed at standard rates. Transcripts
  written before the field existed carry no speed at all, and assuming fast
  would inflate historical cost across the board.

Fast mode is unavailable on Opus 4.7 and Opus 4.6 even though they share Opus 5's
pricing family, so those models are always billed standard.

### Advisor calls

When Claude consults the advisor during a turn, the transcript records that call
separately and leaves it out of the turn's own token counts. Minder adds its cost
to the turn that made it, priced at the **advisor model's** rates.

- The cost counts everywhere the session's cost does. In **by-model** breakdowns
  it appears under the model that made the call, not the advisor model.
- Token totals, context fill and cache figures do not include advisor tokens,
  because the advisor runs in its own context window.

### Important notes

- Rule changes apply to **new session ingest immediately** — no restart required.
- **Previously indexed session costs are not retroactively recalculated** when *your* rules change. If you need historical recost, delete `~/.minder/index.db` (all sessions will be re-indexed on next startup, which may take a few minutes). Changes to Minder's own pricing *formula* are different: they bump an internal derivation version, and the next startup re-indexes the corpus by itself so both storage backends agree.
- Click **Reset to defaults** to clear all overrides and return to LiteLLM pricing.

## Usage Quota (Claude Max)

Project Minder can display your Claude Max rolling-window utilization directly in the dashboard.

### How it works

When you authenticate Claude Code via OAuth (the default for Claude Max subscribers), Project Minder reads the access token from `~/.claude/.credentials.json` and makes a single minimal API call to `api.anthropic.com/v1/messages` (1-token Haiku response, ~$0.00001) to read the `anthropic-ratelimit-unified-*` response headers. This data is disk-cached for 5 minutes.

If you use an API key instead of OAuth, or your token has expired, the quota section will show "Not available" with the reason.

### Windows

Anthropic's Max tier exposes two rolling windows:

| Window | What it tracks |
|---|---|
| **5-hour** | The most recent 5-hour sliding window — the binding short-term limit |
| **7-day** | The rolling 7-day window — guards against sustained high usage |

Utilization is expressed as a percentage (0–100 %). The chart colours follow traffic-light semantics: green < 70 %, amber 70–90 %, red ≥ 90 %.

### Schedule mode

The schedule mode controls the active-time fraction used in the 7-day linear projection:

| Mode | Active fraction used in projection |
|---|---|
| **Weekdays (Mon–Fri)** | 5/7 ≈ 71 % of the window is expected active time |
| **Vibe coder** | 70 % — bursty work with frequent breaks |
| **24 × 7** | 100 % — always on |
| **Custom** | 100 % (no specific fraction defined yet) |

The projected utilization is a simple linear extrapolation based on elapsed window time and schedule mode. It helps answer "if I keep working at this rate, where will I land by reset time?"

### Quick status in Integrations

A compact status row in **Settings → Integrations** shows your current subscription type, overall status (● allowed / throttled), and the two window percentages at a glance, with a link to the full burndown chart in Cost.
