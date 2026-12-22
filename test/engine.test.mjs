// BotArena engine tests. Run: node test/engine.test.mjs
import assert from 'node:assert/strict';
import {
  BOTS, COMPARE_SEEDS, LEADERBOARD_SEEDS, ORDERS_PER_DUEL, START_CAPACITY,
  compareVersions, exportDuelLog, generateOrders, importDuelLog,
  resolveOrder, runDuel, runLeaderboard, validateBid,
} from '../game/src/engine.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

// --- Order generation -------------------------------------------------------
test('orders: 30 per duel, size 1-5, ceiling 8-28', () => {
  for (const seed of [0, 1, 42, 7777, 999999]) {
    const orders = generateOrders(seed);
    assert.equal(orders.length, ORDERS_PER_DUEL);
    for (const order of orders) {
      assert.ok(order.size >= 1 && order.size <= 5, `size ${order.size}`);
      assert.ok(order.ceiling >= 8 && order.ceiling <= 28, `ceiling ${order.ceiling}`);
    }
  }
});

// --- Determinism ------------------------------------------------------------
test('determinism: same seed + bots = identical log and hash', () => {
  const first = runDuel(42, 'sprint', 'taktik');
  const second = runDuel(42, 'sprint', 'taktik');
  assert.equal(first.hash, second.hash);
  assert.deepEqual(first.playings, second.playings);
  assert.deepEqual(first.totals, second.totals);
  assert.match(first.hash, /^[0-9a-f]{8}$/);
});

test('determinism: different seed or bots change the hash', () => {
  const base = runDuel(42, 'sprint', 'taktik');
  assert.notEqual(runDuel(43, 'sprint', 'taktik').hash, base.hash);
  assert.notEqual(runDuel(42, 'marge', 'taktik').hash, base.hash);
});

test('determinism: Zufall-fix replays exactly (seeded pseudo-random)', () => {
  const a = runDuel(2024, 'zufall', 'bollwerk');
  const b = runDuel(2024, 'zufall', 'bollwerk');
  assert.equal(a.hash, b.hash);
  assert.deepEqual(a.playings, b.playings);
});

// --- Seat swap --------------------------------------------------------------
test('seat-swap: identical orders both playings, seats exchanged', () => {
  const duel = runDuel(137, 'sprint', 'marge');
  assert.equal(duel.playings.length, 2);
  for (let i = 0; i < ORDERS_PER_DUEL; i++) {
    const p1 = duel.playings[0][i];
    const p2 = duel.playings[1][i];
    assert.equal(p1.size, p2.size);
    assert.equal(p1.ceiling, p2.ceiling);
    assert.equal(p1.size, duel.orders[i].size);
    assert.equal(p1.ceiling, duel.orders[i].ceiling);
  }
  // Winner bot ids in playing 2 come from the swapped seats: a Seat A win in
  // playing 2 belongs to botB, a Seat B win to botA.
  for (const row of duel.playings[1]) {
    if (row.winner === 'A') assert.equal(row.winnerBotId, duel.botB);
    if (row.winner === 'B') assert.equal(row.winnerBotId, duel.botA);
  }
});

test('seat-swap: capacity resets to 24 for each playing', () => {
  const duel = runDuel(42, 'sprint', 'zufall');
  for (const rows of duel.playings) {
    let capA = START_CAPACITY;
    let capB = START_CAPACITY;
    for (const row of rows) {
      if (row.winner === 'A') capA -= row.size;
      if (row.winner === 'B') capB -= row.size;
      assert.equal(row.capacityA, capA);
      assert.equal(row.capacityB, capB);
      assert.ok(capA >= 0 && capB >= 0, 'capacity never negative');
    }
  }
});

// --- Bid validity rules -----------------------------------------------------
const order = { index: 0, size: 3, ceiling: 20 }; // cost 9

test('validity: bid at or below cost is invalid', () => {
  assert.deepEqual(validateBid(9, order, 24), { valid: false, reason: 'at-or-below-cost' });
  assert.equal(validateBid(5, order, 24).valid, false);
  assert.equal(validateBid(10, order, 24).valid, true);
});

test('validity: bid above ceiling is invalid, at ceiling is valid', () => {
  assert.deepEqual(validateBid(21, order, 24), { valid: false, reason: 'above-ceiling' });
  assert.equal(validateBid(20, order, 24).valid, true);
});

test('validity: insufficient capacity is invalid', () => {
  assert.deepEqual(validateBid(12, order, 2), { valid: false, reason: 'insufficient-capacity' });
  assert.equal(validateBid(12, order, 3).valid, true);
});

test('validity: pass and non-integer bids are invalid', () => {
  assert.equal(validateBid(null, order, 24).reason, 'pass');
  assert.equal(validateBid(12.5, order, 24).reason, 'not-integer');
});

test('resolution: lowest valid bid wins and scores bid - 3*size', () => {
  const result = resolveOrder(order, 14, 11, 24, 24);
  assert.equal(result.winner, 'B');
  assert.equal(result.profit, 11 - 9);
  const flipped = resolveOrder(order, 11, 14, 24, 24);
  assert.equal(flipped.winner, 'A');
  assert.equal(flipped.profit, 2);
});

test('resolution: invalid low bid cannot steal the order', () => {
  // Seat A bids below cost (invalid), Seat B bids valid: B wins.
  const result = resolveOrder(order, 9, 18, 24, 24);
  assert.equal(result.winner, 'B');
  assert.equal(result.checkA.valid, false);
});

test('resolution: no valid bid = order to nobody', () => {
  assert.equal(resolveOrder(order, null, null, 24, 24).winner, null);
  assert.equal(resolveOrder(order, 9, 25, 24, 24).winner, null);
  // Impossible order: size 5 (cost 15), ceiling 8 — no bid can be valid.
  const impossible = { index: 0, size: 5, ceiling: 8 };
  assert.equal(resolveOrder(impossible, 12, 16, 24, 24).winner, null);
  assert.equal(resolveOrder(impossible, 16, 16, 24, 24).profit, 0);
});

test('resolution: equal valid bids go to Seat A (fixed tie rule)', () => {
  const result = resolveOrder(order, 13, 13, 24, 24);
  assert.equal(result.winner, 'A');
  assert.equal(result.tied, true);
  assert.equal(result.profit, 13 - 9);
});

test('duel accounting: totals equal the sum of won-order profits', () => {
  const duel = runDuel(7777, 'taktik', 'bollwerk');
  for (const total of duel.totals) {
    const rows = duel.playings.flat().filter((r) => r.winnerBotId === total.botId);
    assert.equal(total.score, rows.reduce((s, r) => s + r.profit, 0));
    assert.equal(total.ordersWon, rows.length);
    assert.equal(total.capacityUsed, rows.reduce((s, r) => s + r.size, 0));
  }
  const [t1, t2] = duel.totals;
  assert.equal(duel.winner, t1.score === t2.score ? null : t1.score > t2.score ? t1.botId : t2.botId);
});

// --- Bots -------------------------------------------------------------------
test('bots: at least 4 built-ins, all deterministic pure bidders', () => {
  assert.ok(BOTS.length >= 4);
  const ids = BOTS.map((b) => b.id);
  for (const id of ['sprint', 'marge', 'taktik', 'zufall']) assert.ok(ids.includes(id), id);
  for (const bot of BOTS) {
    const duel = runDuel(42, bot.id, 'sprint');
    for (const row of duel.playings.flat()) {
      for (const [bid, valid] of [[row.bidA, row.validA], [row.bidB, row.validB]]) {
        if (bid !== null && valid) {
          assert.ok(bid > row.cost && bid <= row.ceiling, `${bot.id} bid ${bid}`);
        }
      }
    }
  }
});

// --- Leaderboard math -------------------------------------------------------
test('leaderboard: points = 3W + D, played and totals consistent', () => {
  const board = runLeaderboard();
  const pairs = (BOTS.length * (BOTS.length - 1)) / 2;
  assert.equal(board.duels, pairs * LEADERBOARD_SEEDS.length);
  assert.deepEqual(board.seeds, LEADERBOARD_SEEDS);
  let totalPoints = 0;
  for (const row of board.rows) {
    assert.equal(row.points, 3 * row.wins + row.draws, row.botId);
    assert.equal(row.played, row.wins + row.draws + row.losses, row.botId);
    assert.equal(row.played, (BOTS.length - 1) * LEADERBOARD_SEEDS.length, row.botId);
    assert.ok(Math.abs(row.avgScore - row.totalScore / row.played) < 0.06, row.botId);
    totalPoints += row.points;
  }
  // Each duel awards 3 points total (3+0) or 2 (1+1 for a draw).
  const draws = board.rows.reduce((s, r) => s + r.draws, 0) / 2;
  assert.equal(totalPoints, 3 * (board.duels - draws) + 2 * draws);
  for (let i = 1; i < board.rows.length; i++) {
    assert.ok(board.rows[i - 1].points >= board.rows[i].points, 'sorted by points');
  }
});

test('leaderboard: deterministic across runs', () => {
  assert.deepEqual(runLeaderboard().rows, runLeaderboard().rows);
});

// --- Version comparison -----------------------------------------------------
test('compare: Taktik v1 vs v2 diffs are internally consistent', () => {
  const opponents = ['sprint', 'marge', 'bollwerk'];
  const result = compareVersions('taktik', 'taktik2', opponents, COMPARE_SEEDS);
  assert.equal(result.perOpponent.length, 3);
  assert.equal(result.totalDiff, result.totalY - result.totalX);
  assert.equal(result.totalX, result.perOpponent.reduce((s, r) => s + r.scoreX, 0));
  assert.equal(result.totalY, result.perOpponent.reduce((s, r) => s + r.scoreY, 0));
  for (const row of result.perOpponent) {
    assert.equal(row.diff, row.scoreY - row.scoreX);
    // Cross-check scores against direct duels on the same fixtures.
    let expectX = 0;
    let expectY = 0;
    for (const seed of COMPARE_SEEDS) {
      expectX += runDuel(seed, 'taktik', row.opponentId).totals[0].score;
      expectY += runDuel(seed, 'taktik2', row.opponentId).totals[0].score;
    }
    assert.equal(row.scoreX, expectX);
    assert.equal(row.scoreY, expectY);
  }
  // Every listed changed order really differs in bid or outcome.
  for (const change of result.changedOrders) {
    assert.ok(change.bidX !== change.bidY || change.outcomeX !== change.outcomeY);
    const duelX = runDuel(change.seed, 'taktik', change.opponentId);
    const rowX = duelX.playings[change.playing - 1][change.index];
    assert.equal(change.bidX, change.playing === 1 ? rowX.bidA : rowX.bidB);
    assert.equal(change.size, rowX.size);
    assert.equal(change.ceiling, rowX.ceiling);
  }
});

test('compare: identical versions produce zero diff and no changed orders', () => {
  const result = compareVersions('taktik', 'taktik', ['sprint'], [42]);
  assert.equal(result.totalDiff, 0);
  assert.equal(result.changedOrders.length, 0);
});

// --- Export / import --------------------------------------------------------
test('export/import: round-trip verifies the hash', () => {
  const duel = runDuel(42, 'sprint', 'taktik');
  const imported = importDuelLog(exportDuelLog(duel));
  assert.equal(imported.ok, true);
  assert.equal(imported.matches, true);
  assert.equal(imported.computedHash, duel.hash);
  assert.deepEqual(imported.duel.playings, duel.playings);
});

test('export/import: tampered log fails hash verification', () => {
  const duel = runDuel(42, 'sprint', 'taktik');
  const tampered = JSON.parse(exportDuelLog(duel));
  tampered.playings[0][0].profit += 100;
  const imported = importDuelLog(JSON.stringify(tampered));
  assert.equal(imported.ok, true);
  assert.equal(imported.matches, false);
  assert.equal(imported.duel.hash, duel.hash, 'replay shows the true log');
});

test('export/import: garbage input is rejected cleanly', () => {
  assert.equal(importDuelLog('not json').ok, false);
  assert.equal(importDuelLog('{"app":"Other"}').ok, false);
});

console.log(`\nAll ${passed} BotArena engine tests passed.`);
