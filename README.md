# BotArena — a replayable duel arena for autonomous bots

[![make.fun · u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![rank](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/Hellboys87/botarena-replayable-duel-arena/rank.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![reward](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/Hellboys87/botarena-replayable-duel-arena/reward.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)

BotArena pits deterministic bidding bots against each other in sealed-bid
delivery-order duels. Every screen — live arena, replay, leaderboard, version
comparison, developer tools — is driven by the same real duel engine
(`game/src/engine.js`). There is no build step, no network request, no
external font or script: plain static files that open in desktop Chrome from
any static server.

## Run it

```sh
node serve.ts            # serves game/ on http://localhost:8080
# or: python3 -m http.server 8080 --directory game
```

Then open <http://localhost:8080>. Deep links work too, e.g.
`#arena?seed=42&a=sprint&b=taktik&step=18` or `#replay?seed=42&a=taktik&b=marge`.

## Duel rules (exactly as implemented)

- A duel is **30 delivery orders** generated deterministically from a seed.
  Each order has **size 1–5** and a **ceiling price of 8–28**.
- The same 30 orders are **played twice**; in playing 2 the bots **swap seats**.
- Each bot starts **each playing with 24 capacity units**. Cost is **3/unit**.
- Per order both bots bid **sealed**. A bid is valid only when it is an integer
  **above cost (3 × size)**, **at or below the ceiling**, and the bot still has
  **capacity ≥ size**. Anything else is a pass / invalid bid.
- The **lowest valid bid wins**: the winner spends `size` capacity and scores
  `bid − 3 × size` profit. **No valid bid: the order goes to nobody** (a large
  order with a low ceiling may have no bid above cost).
- **Tie rule: equal valid bids go to Seat A.** Because the bots swap seats for
  playing 2, each bot holds the tie priority for exactly one playing. The rule
  is shown on the Arena and Replay screens and in every exported log.
- Higher **total profit across both playings** wins the duel; a draw is possible.

## Screens

1. **Arena** — pick Bot A, Bot B and a seed (or randomise), then step / play /
   pause / go back through all 60 orders. Per-order sealed bids, winner,
   capacity bars, running duel score, order size/ceiling/cost, a cumulative
   profit chart and the full order log.
2. **Replay** — enter seed + bots for an instant full replay: all 60 order
   rows across both playings, the final result with win/loss reasons (total
   profit, orders won, capacity efficiency, unclaimed orders, tie decisions),
   and the seed + log hash in large type.
3. **Leaderboard** — round-robin: every bot vs every other bot over the fixed
   seed set `11, 42, 137, 2024, 7777, 31337` (90 seat-swapped duels). W/D/L,
   points (win 3, draw 1), average score per duel, sorted.
4. **Version comparison** — bot X vs variant Y (default **Taktik v1 vs
   Taktik v2**) against the same 3 opponents on the same seeds
   `42, 137, 2024, 7777`: per-opponent score difference and the list of
   changed orders where the bid or outcome differed.
5. **Developer** — the bot interface as a JS function signature with example
   code, the state object fields, return-value rules, JSON export of the duel
   log (download + copy) and import (paste or file) that replays the imported
   log and verifies its hash.

## Built-in bots

All bots are pure functions of visible state + seed — no clock, no
`Math.random`, so replays are bit-identical.

- **Sprint** — aggressive early, protective late: bids low to bank volume in
  the first 10 orders, then raises prices as capacity drains.
- **Marge** — margin-focused: passes on thin orders and bids near the ceiling,
  so every win pays well per capacity unit.
- **Taktik v1** — adaptive: tracks opponent wins and capacity from the visible
  history, undercuts when losing the order race, chases late when behind.
- **Taktik v2** — the same adaptive brain with tuned parameters (higher base
  bid, gentler undercut, bigger capacity reserve); the comparison screen
  measures whether the tuning helps.
- **Zufall-fix** — seeded pseudo-random bids, derived from duel seed + playing
  + seat + order index, so its chaos replays exactly.
- **Bollwerk** — capacity fortress: refuses bulky thin orders early and keeps
  capacity in reserve for rich late orders.

## Determinism and the log hash

Orders come from a hand-written **mulberry32** PRNG seeded by the duel seed.
Same seed + same bots ⇒ identical orders, bids, log and hash, in the browser
and in Node. Each duel log carries a short **FNV-1a hash** (8 hex characters)
over its canonical JSON; the seed + hash pair shown on Arena/Replay is enough
for anyone to reproduce and verify the duel, and the Developer screen's import
recomputes and checks it.

## Developer interface (summary)

```js
function myBot(state) {
  // state: { seed, playing, seat, botId, opponentId, orderIndex, ordersLeft,
  //          order: { size, ceiling }, cost, capacity, opponentCapacity,
  //          myScore, opponentScore, history }
  if (state.capacity < state.order.size) return null;  // pass
  if (state.order.ceiling <= state.cost) return null;  // no valid bid exists
  return state.cost + Math.ceil((state.order.ceiling - state.cost) / 2);
}
```

Return an integer bid or `null` to pass. Invalid bids (≤ cost, > ceiling,
non-integer, insufficient capacity) count as passes. Full documentation,
export and import live on the Developer screen.

## Tests

```sh
node test/engine.test.mjs
```

23 tests covering order generation, determinism (same seed ⇒ same hash/log),
seat-swap (identical orders, capacity reset to 24), bid validity and
resolution (below-cost / above-ceiling / insufficient-capacity invalid,
lowest valid wins, no-valid = nobody, Seat A tie rule), leaderboard math
(points = 3W + D), version-comparison diff correctness, and duel-log
export/import hash verification including tamper detection.

## Layout

- `game/` — the app: `index.html`, `src/engine.js` (duel engine, bots,
  leaderboard, comparison, log export/import), `src/app.js` (five screens),
  `src/style.css`. No build step.
- `main.ts` — hands the entry in: copies `game/` + `screenshots/` to
  `/output` and writes `dossier.json` with the vendored make.fun library.
- `serve.ts` — tiny static server for local play. `shots.json` — screenshot
  deep links. `test/` — Node engine tests. `vendor/` — make.fun game library.

MIT licensed; see `LICENSE`. No real money, tokens, wallets, payments,
sign-in, tracking or network requests anywhere in the app.
