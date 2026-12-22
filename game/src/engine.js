// BotArena duel engine: sealed-bid delivery-order duels, fully deterministic.
// Pure functions only — no DOM, no network, no clock. The same module drives
// every screen in the browser and the Node test suite in test/.
//
// Duel rules (exactly as implemented below):
//   * A duel is 30 delivery orders generated deterministically from a seed.
//     Each order has size 1-5 and a ceiling price of 8-28.
//   * The same 30 orders are played twice. In playing 2 the bots swap seats.
//   * Each bot starts EACH playing with 24 capacity units. Cost is 3/unit.
//   * Per order both bots bid sealed. A bid is valid only when it is an
//     integer above cost (3 * size), at or below the ceiling, and the bot
//     still has capacity >= size. Anything else is a pass / invalid bid.
//   * The lowest valid bid wins the order: the winner spends `size` capacity
//     and scores `bid - 3 * size` profit. No valid bid: nobody gets it.
//   * Equal valid bids: Seat A wins the tie. Because the bots swap seats for
//     playing 2, each bot holds the tie priority for exactly one playing.
//   * Higher total profit across both playings wins the duel; a draw is
//     possible.
//
// Bot interface (see also the Developer screen):
//   bid(state) -> integer bid | null (pass)
//   state = { seed, playing, seat, orderIndex, ordersLeft, order, cost,
//             capacity, opponentCapacity, myScore, opponentScore, history }
// A bot must be a pure function of that visible state plus the seed.

export const ORDERS_PER_DUEL = 30;
export const START_CAPACITY = 24;
export const COST_PER_UNIT = 3;
export const TIE_RULE = 'Equal valid bids: Seat A wins the tie (bots swap seats for playing 2, so each bot holds tie priority once).';
export const LEADERBOARD_SEEDS = [11, 42, 137, 2024, 7777, 31337];
export const COMPARE_SEEDS = [42, 137, 2024, 7777];

// ---------------------------------------------------------------------------
// Deterministic randomness and hashing
// ---------------------------------------------------------------------------

/** Normalise any seed input (number or string) to a uint32. */
export function normaliseSeed(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) return Math.trunc(seed) >>> 0;
  const text = String(seed ?? '');
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: tiny seeded PRNG, identical in every JS engine. */
export function mulberry32(seed) {
  let a = normaliseSeed(seed);
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a 32-bit hash of a string, as 8 hex characters. */
export function fnv1aHex(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Stable JSON: object keys sorted, so hashes never depend on key order. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

/** Short log hash shown next to every seed: FNV-1a over the canonical log. */
export function hashDuelLog(logWithoutHash) {
  return fnv1aHex(canonicalJson(logWithoutHash));
}

// ---------------------------------------------------------------------------
// Order generation
// ---------------------------------------------------------------------------

/** The 30 orders of a duel, generated deterministically from the seed. */
export function generateOrders(seed) {
  const rng = mulberry32(normaliseSeed(seed) ^ 0x9e3779b9);
  const orders = [];
  for (let i = 0; i < ORDERS_PER_DUEL; i++) {
    orders.push({
      index: i,
      size: 1 + Math.floor(rng() * 5), // 1..5 capacity units
      ceiling: 8 + Math.floor(rng() * 21), // 8..28 max price
    });
  }
  return orders;
}

export function orderCost(order) {
  return COST_PER_UNIT * order.size;
}

// ---------------------------------------------------------------------------
// Bid validity and order resolution
// ---------------------------------------------------------------------------

/**
 * Validate one sealed bid. Returns { valid, reason } where reason is one of
 * 'ok' | 'pass' | 'not-integer' | 'at-or-below-cost' | 'above-ceiling' |
 * 'insufficient-capacity'.
 */
export function validateBid(bid, order, capacity) {
  if (bid === null || bid === undefined) return { valid: false, reason: 'pass' };
  if (!Number.isInteger(bid)) return { valid: false, reason: 'not-integer' };
  if (capacity < order.size) return { valid: false, reason: 'insufficient-capacity' };
  if (bid <= orderCost(order)) return { valid: false, reason: 'at-or-below-cost' };
  if (bid > order.ceiling) return { valid: false, reason: 'above-ceiling' };
  return { valid: true, reason: 'ok' };
}

/**
 * Resolve one order from two sealed bids. Seat A wins equal valid bids.
 * Returns { winner: 'A' | 'B' | null, profit, checkA, checkB, tied }.
 */
export function resolveOrder(order, bidA, bidB, capacityA, capacityB) {
  const checkA = validateBid(bidA, order, capacityA);
  const checkB = validateBid(bidB, order, capacityB);
  let winner = null;
  let tied = false;
  if (checkA.valid && checkB.valid) {
    if (bidA < bidB) winner = 'A';
    else if (bidB < bidA) winner = 'B';
    else { winner = 'A'; tied = true; } // fixed tie priority: Seat A
  } else if (checkA.valid) winner = 'A';
  else if (checkB.valid) winner = 'B';
  const winningBid = winner === 'A' ? bidA : winner === 'B' ? bidB : null;
  return {
    winner,
    tied,
    checkA,
    checkB,
    profit: winner ? winningBid - orderCost(order) : 0,
  };
}

// ---------------------------------------------------------------------------
// Built-in bots. Each bid(state) is a pure function of visible state + seed.
// ---------------------------------------------------------------------------

function clampBid(state, raw) {
  const { order } = state;
  const cost = orderCost(order);
  if (state.capacity < order.size) return null;
  if (order.ceiling <= cost) return null; // no bid can be both > cost and <= ceiling
  const bid = Math.round(raw);
  if (bid <= cost) return cost + 1 <= order.ceiling ? cost + 1 : null;
  return Math.min(bid, order.ceiling);
}

function bidAtFraction(state, fraction) {
  const cost = orderCost(state.order);
  return clampBid(state, cost + Math.max(1, (state.order.ceiling - cost) * fraction));
}

// Sprint: aggressive low bids early to bank orders while capacity is full,
// then protects its remaining capacity with higher bids late.
function sprintBid(state) {
  const { orderIndex, capacity, order } = state;
  if (capacity < order.size) return null;
  let fraction = orderIndex < 10 ? 0.48 : orderIndex < 20 ? 0.64 : 0.8;
  if (capacity <= 6) fraction = Math.max(fraction, 0.85); // scarce: charge more
  if (order.size >= 4 && orderIndex >= 20 && capacity < 10) return null; // save room
  return bidAtFraction(state, fraction);
}

// Marge: margin-focused. Skips thin orders entirely and bids close to the
// ceiling, so every order it does win pays well per capacity unit.
function margeBid(state) {
  const { order, capacity } = state;
  const cost = orderCost(order);
  const headroom = order.ceiling - cost;
  if (capacity < order.size || headroom <= 0) return null;
  const profitPerUnitAtCeiling = headroom / order.size;
  const scarcity = capacity <= 8 ? 2.6 : capacity <= 14 ? 1.9 : 1.3;
  if (profitPerUnitAtCeiling < scarcity) return null; // too thin: pass
  const discount = capacity > 16 ? 0.42 : capacity > 8 ? 0.3 : 0.16;
  return bidAtFraction(state, 1 - discount);
}

// Taktik: adaptive. Reads the visible history — opponent wins, opponent
// capacity, score gap — and undercuts harder late when behind, while
// charging more when the opponent is nearly out of capacity.
function makeTaktikBid(params) {
  return function taktikBid(state) {
    const { order, capacity, opponentCapacity, orderIndex, history } = state;
    if (capacity < order.size) return null;
    const oppWins = history.filter((r) => r.winnerBotId === state.opponentId).length;
    const myWins = history.filter((r) => r.winnerBotId === state.botId).length;
    let fraction = params.base;
    if (opponentCapacity <= 5) fraction += params.oppScarceBonus; // they cannot take much
    if (opponentCapacity >= 18 && orderIndex < 12) fraction -= 0.08; // contest early
    if (oppWins > myWins + 2) fraction -= params.undercut; // losing the order race
    const behind = state.opponentScore - state.myScore;
    if (orderIndex >= 20 && behind > 0) fraction -= params.lateChase; // chase late
    if (orderIndex >= 20 && behind < -12) fraction += 0.18; // protect a lead
    if (capacity <= params.reserve && orderIndex < 24 && order.size >= 4) return null;
    return bidAtFraction(state, Math.min(0.95, Math.max(0.05, fraction)));
  };
}

const taktikV1Bid = makeTaktikBid({ base: 0.72, undercut: 0.12, lateChase: 0.18, oppScarceBonus: 0.18, reserve: 5 });
// Taktik v2: same brain, tuned parameters — higher base bid (capacity is
// scarce, cheap wins waste it), gentler undercut, bigger capacity reserve.
// The Version comparison screen measures whether the tuning actually helps.
const taktikV2Bid = makeTaktikBid({ base: 0.8, undercut: 0.08, lateChase: 0.12, oppScarceBonus: 0.14, reserve: 8 });

// Zufall-fix: seeded pseudo-random bids. The random draw is derived from
// seed + playing + seat + order index, so replays are bit-identical.
function zufallBid(state) {
  const key = `${state.seed}|${state.playing}|${state.seat}|${state.orderIndex}|zufall`;
  const rng = mulberry32(normaliseSeed(key));
  const draw = rng();
  if (draw < 0.1) return null; // occasional pass
  return bidAtFraction(state, 0.38 + rng() * 0.57);
}

// Bollwerk: capacity guardian. Only small, rich orders early; spends its
// saved capacity on the best late orders instead of filling up on crumbs.
function bollwerkBid(state) {
  const { order, capacity, orderIndex } = state;
  const cost = orderCost(order);
  if (capacity < order.size || order.ceiling <= cost) return null;
  const rich = (order.ceiling - cost) / order.size >= 2.2;
  if (orderIndex < 14 && !rich && order.size >= 3) return null; // wait for better
  if (orderIndex < 8 && capacity - order.size < 14) return null; // keep a fortress
  const fraction = rich ? 0.7 : orderIndex >= 22 ? 0.55 : 0.78;
  return bidAtFraction(state, fraction);
}

export const BOTS = [
  { id: 'sprint', name: 'Sprint', color: '#ffb454', tagline: 'Aggressive early, protective late',
    strategy: 'Bids just above cost for the first 10 orders to bank volume, then raises prices as its capacity drains.', bid: sprintBid },
  { id: 'marge', name: 'Marge', color: '#7ee787', tagline: 'Margin first, volume second',
    strategy: 'Passes on thin orders and bids near the ceiling, so every win pays well per capacity unit.', bid: margeBid },
  { id: 'taktik', name: 'Taktik v1', color: '#58c7f3', tagline: 'Adaptive: reads the opponent',
    strategy: 'Tracks opponent wins and capacity from the visible history, undercuts when losing the order race and chases late when behind.', bid: taktikV1Bid },
  { id: 'taktik2', name: 'Taktik v2', color: '#b392f0', tagline: 'Taktik, tuned for scarce capacity',
    strategy: 'Same adaptive brain as v1 with a higher base bid, gentler undercut and a bigger capacity reserve.', bid: taktikV2Bid },
  { id: 'zufall', name: 'Zufall-fix', color: '#f778ba', tagline: 'Seeded pseudo-random',
    strategy: 'Draws each bid from a PRNG seeded by duel seed + playing + seat + order, so its chaos replays exactly.', bid: zufallBid },
  { id: 'bollwerk', name: 'Bollwerk', color: '#ffa198', tagline: 'Capacity fortress',
    strategy: 'Refuses bulky thin orders early and keeps capacity in reserve for rich late orders.', bid: bollwerkBid },
];

export function botById(id) {
  return BOTS.find((b) => b.id === id) || BOTS[0];
}

// ---------------------------------------------------------------------------
// Playing and duel execution
// ---------------------------------------------------------------------------

function botViewState(ctx, seat) {
  const mine = seat === 'A';
  return {
    seed: ctx.seed,
    playing: ctx.playing,
    seat,
    botId: mine ? ctx.botA.id : ctx.botB.id,
    opponentId: mine ? ctx.botB.id : ctx.botA.id,
    orderIndex: ctx.order.index,
    ordersLeft: ORDERS_PER_DUEL - ctx.order.index,
    order: { size: ctx.order.size, ceiling: ctx.order.ceiling },
    cost: orderCost(ctx.order),
    capacity: mine ? ctx.capacityA : ctx.capacityB,
    opponentCapacity: mine ? ctx.capacityB : ctx.capacityA,
    myScore: mine ? ctx.scoreA : ctx.scoreB,
    opponentScore: mine ? ctx.scoreB : ctx.scoreA,
    history: ctx.rows.slice(),
  };
}

/** Play the 30 orders once with botA in Seat A and botB in Seat B. */
export function runPlaying(orders, botA, botB, seed, playing) {
  const rows = [];
  let capacityA = START_CAPACITY;
  let capacityB = START_CAPACITY;
  let scoreA = 0;
  let scoreB = 0;
  for (const order of orders) {
    const ctx = { seed, playing, order, rows, botA, botB, capacityA, capacityB, scoreA, scoreB };
    const bidA = botA.bid(botViewState(ctx, 'A'));
    const bidB = botB.bid(botViewState(ctx, 'B'));
    const result = resolveOrder(order, bidA, bidB, capacityA, capacityB);
    if (result.winner === 'A') { capacityA -= order.size; scoreA += result.profit; }
    if (result.winner === 'B') { capacityB -= order.size; scoreB += result.profit; }
    rows.push({
      playing,
      index: order.index,
      size: order.size,
      ceiling: order.ceiling,
      cost: orderCost(order),
      bidA: bidA ?? null,
      bidB: bidB ?? null,
      validA: result.checkA.valid,
      validB: result.checkB.valid,
      reasonA: result.checkA.reason,
      reasonB: result.checkB.reason,
      winner: result.winner,
      winnerBotId: result.winner === 'A' ? botA.id : result.winner === 'B' ? botB.id : null,
      tied: result.tied,
      profit: result.profit,
      capacityA,
      capacityB,
      scoreA,
      scoreB,
    });
  }
  return rows;
}

function totalsFor(botId, playings) {
  let score = 0;
  let ordersWon = 0;
  let capacityUsed = 0;
  for (const rows of playings) {
    for (const row of rows) {
      if (row.winnerBotId === botId) {
        score += row.profit;
        ordersWon += 1;
        capacityUsed += row.size;
      }
    }
  }
  return {
    botId,
    score,
    ordersWon,
    capacityUsed,
    profitPerUnit: capacityUsed ? Math.round((score / capacityUsed) * 100) / 100 : 0,
  };
}

/** Human-readable reasons for the duel outcome, shown on Arena and Replay. */
export function duelReasons(duel) {
  const [first, second] = duel.totals;
  const name = (id) => botById(id).name;
  const reasons = [];
  if (duel.winner === null) {
    reasons.push(`Draw: both bots scored ${first.score} total profit across the two playings.`);
  } else {
    const win = duel.winner === first.botId ? first : second;
    const lose = duel.winner === first.botId ? second : first;
    reasons.push(`${name(win.botId)} wins on total profit, ${win.score} to ${lose.score} (+${win.score - lose.score}) across both playings.`);
    reasons.push(`Orders won: ${name(first.botId)} ${first.ordersWon} · ${name(second.botId)} ${second.ordersWon} of ${ORDERS_PER_DUEL * 2}.`);
    reasons.push(`Capacity efficiency: ${name(first.botId)} ${first.profitPerUnit} profit/unit (${first.capacityUsed} units used) · ${name(second.botId)} ${second.profitPerUnit} profit/unit (${second.capacityUsed} units used).`);
  }
  const unclaimed = duel.playings.flat().filter((r) => r.winner === null).length;
  const ties = duel.playings.flat().filter((r) => r.tied).length;
  reasons.push(`${unclaimed} of ${ORDERS_PER_DUEL * 2} orders went to nobody (no valid bid). ${ties} order(s) were decided by the Seat A tie rule.`);
  return reasons;
}

/**
 * Run a full duel: playing 1 with botId1 in Seat A, playing 2 seat-swapped.
 * Same seed + same bots always produce the identical log and hash.
 */
export function runDuel(seed, botId1, botId2) {
  const cleanSeed = normaliseSeed(seed);
  const bot1 = botById(botId1);
  const bot2 = botById(botId2);
  const orders = generateOrders(cleanSeed);
  const playing1 = runPlaying(orders, bot1, bot2, cleanSeed, 1);
  const playing2 = runPlaying(orders, bot2, bot1, cleanSeed, 2); // seats swapped
  const totals = [totalsFor(bot1.id, [playing1, playing2]), totalsFor(bot2.id, [playing1, playing2])];
  const winner = totals[0].score === totals[1].score ? null
    : totals[0].score > totals[1].score ? bot1.id : bot2.id;
  const duel = {
    app: 'BotArena',
    version: 1,
    seed: cleanSeed,
    botA: bot1.id,
    botB: bot2.id,
    tieRule: TIE_RULE,
    orders,
    playings: [playing1, playing2],
    totals,
    winner,
  };
  duel.hash = hashDuelLog(duel);
  duel.reasons = duelReasons(duel);
  return duel;
}

// ---------------------------------------------------------------------------
// Leaderboard: round-robin over a fixed seed set
// ---------------------------------------------------------------------------

/** Every bot vs every other bot, one seat-swapped duel per seed. 3/1/0 pts. */
export function runLeaderboard(botIds = BOTS.map((b) => b.id), seeds = LEADERBOARD_SEEDS) {
  const table = new Map(botIds.map((id) => [id, {
    botId: id, played: 0, wins: 0, draws: 0, losses: 0,
    points: 0, totalScore: 0, ordersWon: 0,
  }]));
  let duels = 0;
  for (let i = 0; i < botIds.length; i++) {
    for (let j = i + 1; j < botIds.length; j++) {
      for (const seed of seeds) {
        const duel = runDuel(seed, botIds[i], botIds[j]);
        duels += 1;
        for (const total of duel.totals) {
          const row = table.get(total.botId);
          row.played += 1;
          row.totalScore += total.score;
          row.ordersWon += total.ordersWon;
          if (duel.winner === null) { row.draws += 1; row.points += 1; }
          else if (duel.winner === total.botId) { row.wins += 1; row.points += 3; }
          else row.losses += 1;
        }
      }
    }
  }
  const rows = [...table.values()].map((row) => ({
    ...row,
    avgScore: row.played ? Math.round((row.totalScore / row.played) * 10) / 10 : 0,
  }));
  rows.sort((a, b) => b.points - a.points || b.avgScore - a.avgScore || b.wins - a.wins
    || botById(a.botId).name.localeCompare(botById(b.botId).name));
  return { seeds: seeds.slice(), duels, rows };
}

// ---------------------------------------------------------------------------
// Version comparison: bot X vs variant Y against the same opponents/seeds
// ---------------------------------------------------------------------------

function focalBid(row, playing) {
  return playing === 1 ? row.bidA : row.bidB; // focal bot: Seat A, then Seat B
}

/**
 * Run X and Y against the same opponents on the same seeds and diff them:
 * per-opponent score difference plus every order whose bid or outcome changed.
 */
export function compareVersions(botXId, botYId, opponentIds, seeds = COMPARE_SEEDS) {
  const perOpponent = [];
  const changedOrders = [];
  let totalX = 0;
  let totalY = 0;
  for (const opponentId of opponentIds) {
    let scoreX = 0;
    let scoreY = 0;
    let winsX = 0;
    let winsY = 0;
    for (const seed of seeds) {
      const duelX = runDuel(seed, botXId, opponentId);
      const duelY = runDuel(seed, botYId, opponentId);
      scoreX += duelX.totals[0].score;
      scoreY += duelY.totals[0].score;
      if (duelX.winner === botXId) winsX += 1;
      if (duelY.winner === botYId) winsY += 1;
      for (let p = 0; p < 2; p++) {
        for (let i = 0; i < ORDERS_PER_DUEL; i++) {
          const rowX = duelX.playings[p][i];
          const rowY = duelY.playings[p][i];
          const bidX = focalBid(rowX, p + 1);
          const bidY = focalBid(rowY, p + 1);
          const outcomeX = rowX.winnerBotId === botXId ? 'won' : rowX.winnerBotId === null ? 'nobody' : 'lost';
          const outcomeY = rowY.winnerBotId === botYId ? 'won' : rowY.winnerBotId === null ? 'nobody' : 'lost';
          if (bidX !== bidY || outcomeX !== outcomeY) {
            changedOrders.push({
              seed, opponentId, playing: p + 1, index: i,
              size: rowX.size, ceiling: rowX.ceiling,
              bidX, bidY, outcomeX, outcomeY,
              profitX: outcomeX === 'won' ? rowX.profit : 0,
              profitY: outcomeY === 'won' ? rowY.profit : 0,
            });
          }
        }
      }
    }
    totalX += scoreX;
    totalY += scoreY;
    perOpponent.push({
      opponentId, scoreX, scoreY, diff: scoreY - scoreX,
      winsX, winsY, duels: seeds.length,
    });
  }
  return {
    botX: botXId, botY: botYId, seeds: seeds.slice(),
    perOpponent, changedOrders, totalX, totalY, totalDiff: totalY - totalX,
  };
}

// ---------------------------------------------------------------------------
// Duel log export / import with hash verification
// ---------------------------------------------------------------------------

/** Serialise a duel log to pretty JSON for download or copy-paste. */
export function exportDuelLog(duel) {
  return JSON.stringify(duel, null, 2);
}

/**
 * Import a duel log (paste or file), replay it from its seed + bots, and
 * verify the claimed hash against the freshly computed one.
 */
export function importDuelLog(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, message: `Not valid JSON: ${err.message}` };
  }
  if (!parsed || parsed.app !== 'BotArena' || typeof parsed.seed !== 'number'
      || !parsed.botA || !parsed.botB || !Array.isArray(parsed.playings)) {
    return { ok: false, message: 'Not a BotArena duel log (missing app, seed, botA, botB or playings).' };
  }
  const replayed = runDuel(parsed.seed, parsed.botA, parsed.botB);
  const claimedHash = String(parsed.hash || '');
  const matches = claimedHash === replayed.hash
    && canonicalJson(parsed.playings) === canonicalJson(replayed.playings);
  return {
    ok: true,
    matches,
    claimedHash,
    computedHash: replayed.hash,
    duel: replayed,
    message: matches
      ? `Hash verified: replaying seed ${replayed.seed} reproduces log #${replayed.hash} exactly.`
      : `Hash mismatch: log claims #${claimedHash || '(none)'}, replay computes #${replayed.hash}. Showing the true replay.`,
  };
}
