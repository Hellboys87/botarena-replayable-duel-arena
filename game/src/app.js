// BotArena app: five screens (Arena, Replay, Leaderboard, Version compare,
// Developer), every one driven by the real duel engine in engine.js.
// Deep links work, e.g. #arena?seed=42&a=sprint&b=taktik&step=18 or
// #replay?seed=42&a=marge&b=bollwerk — handy for sharing a duel.
import {
  BOTS, COMPARE_SEEDS, LEADERBOARD_SEEDS, START_CAPACITY, TIE_RULE,
  botById, compareVersions, exportDuelLog, importDuelLog,
  normaliseSeed, runDuel, runLeaderboard,
} from './engine.js';

const state = {
  screen: 'arena',
  arena: { a: 'sprint', b: 'taktik', seed: 42, step: 0, timer: null },
  replay: { a: 'taktik', b: 'marge', seed: 42 },
  compare: { x: 'taktik', y: 'taktik2' },
  developer: { imported: null, message: '', ok: null },
};

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function botOptions(selectedId) {
  return BOTS.map((bot) => `<option value="${bot.id}"${bot.id === selectedId ? ' selected' : ''}>${escapeHtml(bot.name)}</option>`).join('');
}

function botDot(botId) {
  const bot = botById(botId);
  return `<span class="dot" style="background:${bot.color}"></span>${escapeHtml(bot.name)}`;
}

// Engine reason codes are machine-readable; show players plain language
// instead (e.g. "at-or-below-cost" reads as jargon in the order log).
const INVALID_REASON_LABELS = {
  'not-integer': 'not a whole number',
  'at-or-below-cost': 'at or below cost',
  'above-ceiling': 'above ceiling',
  'insufficient-capacity': 'not enough capacity left',
};

function bidCell(bid, valid, reason, isWinner) {
  if (bid === null || bid === undefined) return '<span class="pass-badge">pass</span>';
  if (!valid) {
    const label = INVALID_REASON_LABELS[reason] || reason;
    return `<span class="invalid-badge" title="Invalid bid — treated as a pass">${bid} · invalid: ${escapeHtml(label)}</span>`;
  }
  return `<b>${bid}</b>${isWinner ? ' <span class="won-badge">wins</span>' : ''}`;
}

function winnerLabel(row) {
  if (!row.winnerBotId) return '<span class="pass-badge">nobody</span>';
  return botDot(row.winnerBotId) + (row.tied ? ' <span class="pass-badge">tie → Seat A</span>' : '');
}

function seedHashChip(duel) {
  return `<span class="chip">seed <b>${duel.seed}</b></span>
          <span class="chip">log hash <b class="mono">#${duel.hash}</b></span>
          <span class="chip">${botDot(duel.botA)} vs ${botDot(duel.botB)}</span>`;
}

function duelControls(prefix, values, extraButtons = '') {
  return `<div class="controls card">
    <div class="field"><label for="${prefix}-a">Bot A (Seat A first)</label>
      <select id="${prefix}-a">${botOptions(values.a)}</select></div>
    <div class="field"><label for="${prefix}-b">Bot B (Seat B first)</label>
      <select id="${prefix}-b">${botOptions(values.b)}</select></div>
    <div class="field"><label for="${prefix}-seed">Seed</label>
      <input id="${prefix}-seed" type="number" value="${values.seed}" step="1"></div>
    <button type="button" class="btn" id="${prefix}-random">🎲 Random seed</button>
    ${extraButtons}
  </div>`;
}

function wireDuelControls(prefix, target, onChange) {
  const read = () => {
    target.a = document.getElementById(`${prefix}-a`).value;
    target.b = document.getElementById(`${prefix}-b`).value;
    target.seed = normaliseSeed(Number(document.getElementById(`${prefix}-seed`).value));
    onChange();
  };
  for (const suffix of ['a', 'b', 'seed']) {
    document.getElementById(`${prefix}-${suffix}`).addEventListener('change', read);
  }
  document.getElementById(`${prefix}-random`).addEventListener('click', () => {
    target.seed = Math.floor(Math.random() * 100000);
    onChange();
  });
}

// ---------------------------------------------------------------------------
// Arena screen: live step-by-step duel through both playings
// ---------------------------------------------------------------------------

function arenaSnapshot(duel, step) {
  // step = orders resolved so far, 0..60. Playing 2 rows follow playing 1.
  const playing = step <= 30 ? 1 : 2;
  const resolvedInPlaying = playing === 1 ? step : step - 30;
  const rows = duel.playings[playing - 1];
  const last = resolvedInPlaying > 0 ? rows[resolvedInPlaying - 1] : null;
  const next = step < 60 ? duel.playings[step < 30 ? 0 : 1][step % 30] : null;
  const seatA = playing === 1 ? duel.botA : duel.botB;
  const seatB = playing === 1 ? duel.botB : duel.botA;
  const totalOf = (botId) => duel.playings.flat()
    .slice(0, step)
    .filter((r) => r.winnerBotId === botId)
    .reduce((sum, r) => sum + r.profit, 0);
  return {
    playing, last, next, seatA, seatB,
    capacityA: last ? last.capacityA : START_CAPACITY,
    capacityB: last ? last.capacityB : START_CAPACITY,
    scoreA: last ? last.scoreA : 0,
    scoreB: last ? last.scoreB : 0,
    totalA: totalOf(duel.botA),
    totalB: totalOf(duel.botB),
  };
}

function cumulativeSeries(duel) {
  const seriesA = [0];
  const seriesB = [0];
  let a = 0;
  let b = 0;
  for (const row of duel.playings.flat()) {
    if (row.winnerBotId === duel.botA) a += row.profit;
    if (row.winnerBotId === duel.botB) b += row.profit;
    seriesA.push(a);
    seriesB.push(b);
  }
  return { seriesA, seriesB };
}

function scoreChartSvg(duel, step) {
  const { seriesA, seriesB } = cumulativeSeries(duel);
  const max = Math.max(10, ...seriesA, ...seriesB);
  const point = (series, i) => `${(i / 60) * 760 + 20},${150 - (series[i] / max) * 130}`;
  const line = (series, upto) => series.slice(0, upto + 1).map((_, i) => point(series, i)).join(' ');
  const botA = botById(duel.botA);
  const botB = botById(duel.botB);
  return `<svg viewBox="0 0 800 175" role="img" aria-label="Cumulative profit chart">
    <line x1="20" y1="150" x2="780" y2="150" stroke="#2a3a58"/>
    <line x1="400" y1="18" x2="400" y2="150" stroke="#2a3a58" stroke-dasharray="4 4"/>
    <text x="400" y="168" fill="#9db0cc" font-size="12" text-anchor="middle">seat swap after order 30</text>
    <polyline points="${line(seriesA, 60)}" fill="none" stroke="${botA.color}" stroke-width="2" opacity="0.28"/>
    <polyline points="${line(seriesB, 60)}" fill="none" stroke="${botB.color}" stroke-width="2" opacity="0.28"/>
    <polyline points="${line(seriesA, step)}" fill="none" stroke="${botA.color}" stroke-width="3.5"/>
    <polyline points="${line(seriesB, step)}" fill="none" stroke="${botB.color}" stroke-width="3.5"/>
  </svg>
  <div class="legend"><span>${botDot(duel.botA)} cumulative profit</span><span>${botDot(duel.botB)} cumulative profit</span><span>faint = full duel, bold = up to current step</span></div>`;
}

function botPanel(seat, botId, capacity, playingScore, totalScore, lastRow, isSeatA) {
  const bot = botById(botId);
  const bid = lastRow ? (isSeatA ? lastRow.bidA : lastRow.bidB) : null;
  const valid = lastRow ? (isSeatA ? lastRow.validA : lastRow.validB) : false;
  const reason = lastRow ? (isSeatA ? lastRow.reasonA : lastRow.reasonB) : '';
  const won = lastRow && lastRow.winner === seat;
  return `<div class="card bot-panel" style="--bot-color:${bot.color}">
    <div class="seat-label">Seat ${seat}${seat === 'A' ? ' · wins ties' : ''}</div>
    <div class="bot-name">${escapeHtml(bot.name)}</div>
    <p class="bot-tag">${escapeHtml(bot.tagline)}</p>
    <div class="big-stats">
      <div><div class="num">${totalScore}</div><div class="cap">duel profit</div></div>
      <div><div class="num">${playingScore}</div><div class="cap">this playing</div></div>
      <div><div class="num">${capacity}<span style="font-size:17px;color:var(--muted)">/${START_CAPACITY}</span></div><div class="cap">capacity left</div></div>
    </div>
    <div class="capacity-bar"><div class="capacity-fill" style="width:${(capacity / START_CAPACITY) * 100}%"></div></div>
    <div class="bid-line">${lastRow
      ? `Last sealed bid: <span class="bid">${bidCell(bid, valid, reason, won)}</span>${won ? ` <b class="pos">+${lastRow.profit} profit</b>` : ''}`
      : 'Waiting for the first order…'}</div>
  </div>`;
}

function orderRowsTable(duel, uptoStep, highlightStep = -1) {
  let html = '';
  let flatIndex = 0;
  duel.playings.forEach((rows, p) => {
    const seatA = p === 0 ? duel.botA : duel.botB;
    const seatB = p === 0 ? duel.botB : duel.botA;
    html += `<tr class="section-row"><td colspan="9">Playing ${p + 1} — Seat A: ${escapeHtml(botById(seatA).name)} · Seat B: ${escapeHtml(botById(seatB).name)} · capacity reset to ${START_CAPACITY} each</td></tr>`;
    for (const row of rows) {
      if (flatIndex >= uptoStep) break;
      html += `<tr${flatIndex === highlightStep ? ' class="current"' : ''}>
        <td>#${row.index + 1}</td><td>${row.size}</td><td>${row.ceiling}</td><td>${row.cost}</td>
        <td>${bidCell(row.bidA, row.validA, row.reasonA, row.winner === 'A')}</td>
        <td>${bidCell(row.bidB, row.validB, row.reasonB, row.winner === 'B')}</td>
        <td>${winnerLabel(row)}</td><td>${row.winner ? '+' + row.profit : '—'}</td>
        <td>${row.capacityA} / ${row.capacityB}</td></tr>`;
      flatIndex += 1;
    }
  });
  return `<div class="scroll-table"><table>
    <thead><tr><th>Order</th><th>Size</th><th>Ceiling</th><th>Cost</th>
    <th>Seat A bid</th><th>Seat B bid</th><th>Winner</th><th>Profit</th><th>Capacity A/B</th></tr></thead>
    <tbody>${html || '<tr><td colspan="9">No orders resolved yet — press Step or Play.</td></tr>'}</tbody></table></div>`;
}

export function renderArenaScreen() {
  const { a, b, seed, step } = state.arena;
  const duel = runDuel(seed, a, b);
  const snap = arenaSnapshot(duel, step);
  const focus = snap.last || snap.next;
  const verdict = step === 60
    ? (duel.winner ? `🏆 ${botById(duel.winner).name} wins the duel ${duel.totals[0].score}–${duel.totals[1].score}`
      : `🤝 Draw, ${duel.totals[0].score}–${duel.totals[1].score}`)
    : snap.last
      ? (snap.last.winnerBotId
        ? `${botById(snap.last.winnerBotId).name} took order #${snap.last.index + 1} for +${snap.last.profit} profit`
        : `Order #${snap.last.index + 1} went to nobody — no valid bid`)
      : 'Press Step or Play to open the duel';
  document.getElementById('screen-arena').innerHTML = `
    <h2 class="screen-title">Arena — live duel</h2>
    <p class="screen-sub">Two bots, 30 sealed-bid delivery orders, played twice with seats swapped.
    Lowest valid bid wins; profit = bid − 3×size. Step through it or let it play.</p>
    ${duelControls('arena', state.arena, seedHashChip(duel))}
    <p class="rule-note">⚖️ Tie rule: <b>${escapeHtml(TIE_RULE)}</b></p>
    <div class="versus">
      ${botPanel('A', snap.seatA, snap.capacityA, snap.scoreA, snap.playing === 1 ? snap.totalA : snap.totalB, snap.last, true)}
      <div class="vs-badge">VS</div>
      ${botPanel('B', snap.seatB, snap.capacityB, snap.scoreB, snap.playing === 1 ? snap.totalB : snap.totalA, snap.last, false)}
    </div>
    <div class="card order-card">
      <div class="order-title">Playing ${snap.playing} of 2 · ${snap.last ? `order #${snap.last.index + 1} resolved` : 'next order'}${step === 30 ? ' · seats swap next' : ''}</div>
      <div class="order-facts">
        <div><div class="num">${focus.size}</div><div class="cap">order size</div></div>
        <div><div class="num">${focus.ceiling}</div><div class="cap">ceiling price</div></div>
        <div><div class="num">${focus.cost}</div><div class="cap">cost (3 × size)</div></div>
        <div><div class="num">${step}<span style="font-size:19px;color:var(--muted)">/60</span></div><div class="cap">orders resolved</div></div>
      </div>
      <div class="order-verdict">${escapeHtml(verdict)}</div>
    </div>
    <div class="transport">
      <button type="button" class="btn" id="arena-reset">⏮ Reset</button>
      <button type="button" class="btn" id="arena-back" ${step === 0 ? 'disabled' : ''}>◀ Back</button>
      <button type="button" class="btn primary" id="arena-step" ${step === 60 ? 'disabled' : ''}>Step ▶</button>
      <button type="button" class="btn warn" id="arena-play">${state.arena.timer ? '⏸ Pause' : '▶ Play'}</button>
      <button type="button" class="btn" id="arena-finish" ${step === 60 ? 'disabled' : ''}>Finish ⏭</button>
      <div class="progress"><div class="progress-fill" style="width:${(step / 60) * 100}%"></div></div>
      <span class="chip">seed <b>${duel.seed}</b> · hash <b class="mono">#${duel.hash}</b></span>
    </div>
    <div class="card chart-wrap">${scoreChartSvg(duel, step)}</div>
    <h3>Order log</h3>
    ${orderRowsTable(duel, step, step - 1)}
    ${step === 60 ? `<div class="card" style="margin-top:14px"><p class="result-banner">${escapeHtml(verdict)}</p><ul class="reasons">${duel.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul></div>` : ''}`;
  wireDuelControls('arena', state.arena, () => { stopArenaPlayback(); state.arena.step = 0; renderArenaScreen(); });
  const go = (nextStep) => { state.arena.step = Math.max(0, Math.min(60, nextStep)); renderArenaScreen(); };
  document.getElementById('arena-reset').addEventListener('click', () => { stopArenaPlayback(); go(0); });
  document.getElementById('arena-back').addEventListener('click', () => { stopArenaPlayback(); go(step - 1); });
  document.getElementById('arena-step').addEventListener('click', () => go(step + 1));
  document.getElementById('arena-finish').addEventListener('click', () => { stopArenaPlayback(); go(60); });
  document.getElementById('arena-play').addEventListener('click', () => {
    if (state.arena.timer) { stopArenaPlayback(); renderArenaScreen(); return; }
    if (state.arena.step >= 60) state.arena.step = 0;
    state.arena.timer = setInterval(() => {
      state.arena.step += 1;
      if (state.arena.step >= 60) stopArenaPlayback();
      renderArenaScreen();
    }, 650);
    renderArenaScreen();
  });
}

function stopArenaPlayback() {
  if (state.arena.timer) clearInterval(state.arena.timer);
  state.arena.timer = null;
}

// ---------------------------------------------------------------------------
// Replay screen: instant full replay with giant seed + hash
// ---------------------------------------------------------------------------

export function renderReplayScreen() {
  const { a, b, seed } = state.replay;
  const duel = runDuel(seed, a, b);
  const headline = duel.winner
    ? `🏆 ${botById(duel.winner).name} wins ${duel.totals[0].score}–${duel.totals[1].score}`
    : `🤝 Draw ${duel.totals[0].score}–${duel.totals[1].score}`;
  document.getElementById('screen-replay').innerHTML = `
    <h2 class="screen-title">Replay — same seed, same duel</h2>
    <p class="screen-sub">Enter a seed and two bots: the full 60-order log (30 orders × 2 seat-swapped
    playings) is recomputed instantly. Anyone with this seed and hash can verify the duel.</p>
    ${duelControls('replay', state.replay, '<button type="button" class="btn primary" id="replay-run">↻ Run replay</button>')}
    <div class="seed-banner">
      <div><div class="label">Seed</div><div class="giant">${duel.seed}</div></div>
      <div><div class="label">Log hash (FNV-1a)</div><div class="giant hash">#${duel.hash}</div></div>
      <div><div class="label">Duel</div><div class="giant" style="font-size:34px">${escapeHtml(botById(a).name)} vs ${escapeHtml(botById(b).name)}</div></div>
    </div>
    <p class="rule-note">⚖️ Tie rule: <b>${escapeHtml(TIE_RULE)}</b></p>
    <div class="card" style="margin-bottom:14px">
      <p class="result-banner">${escapeHtml(headline)}</p>
      <ul class="reasons">${duel.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>
      <div class="score-bars">
        ${duel.totals.map((t) => `<div class="score-bar-row"><span>${botDot(t.botId)}</span>
          <div class="score-bar-track"><div class="score-bar-fill" style="width:${Math.max(2, (t.score / Math.max(1, duel.totals[0].score, duel.totals[1].score)) * 100)}%;background:${botById(t.botId).color}"></div></div>
          <b>${t.score}</b></div>`).join('')}
      </div>
    </div>
    ${orderRowsTable(duel, 60)}`;
  wireDuelControls('replay', state.replay, renderReplayScreen);
  document.getElementById('replay-run').addEventListener('click', renderReplayScreen);
}

// ---------------------------------------------------------------------------
// Leaderboard screen: round-robin over a fixed seed set
// ---------------------------------------------------------------------------

export function renderLeaderboardScreen() {
  const board = runLeaderboard();
  const maxPoints = Math.max(1, ...board.rows.map((r) => r.points));
  document.getElementById('screen-leaderboard').innerHTML = `
    <h2 class="screen-title">Leaderboard — round-robin</h2>
    <p class="screen-sub">Every bot duels every other bot on the fixed seed set
    <b class="mono">${board.seeds.join(', ')}</b> (${board.duels} seat-swapped duels,
    ${board.duels * 60} orders). Win = 3 points, draw = 1. Fully deterministic — re-running changes nothing.</p>
    <div class="card">
      <table>
        <thead><tr><th>#</th><th>Bot</th><th>Played</th><th>W</th><th>D</th><th>L</th>
        <th>Points</th><th>Avg score / duel</th><th>Total score</th><th>Orders won</th><th style="text-align:left">Points bar</th></tr></thead>
        <tbody>
        ${board.rows.map((row, i) => `<tr>
          <td>${i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : i + 1}</td>
          <td style="text-align:left"><b>${botDot(row.botId)}</b><br><span style="color:var(--muted);font-size:12px">${escapeHtml(botById(row.botId).tagline)}</span></td>
          <td>${row.played}</td><td>${row.wins}</td><td>${row.draws}</td><td>${row.losses}</td>
          <td><b style="font-size:17px">${row.points}</b></td><td>${row.avgScore}</td>
          <td>${row.totalScore}</td><td>${row.ordersWon}</td>
          <td style="min-width:150px"><div class="score-bar-track"><div class="score-bar-fill" style="width:${(row.points / maxPoints) * 100}%;background:${botById(row.botId).color}"></div></div></td>
        </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <div class="grid-2" style="margin-top:14px">
      ${BOTS.map((bot) => `<div class="card"><b>${botDot(bot.id)}</b> — ${escapeHtml(bot.tagline)}
        <p style="color:var(--muted);margin:7px 0 0;font-size:14px;line-height:1.5">${escapeHtml(bot.strategy)}</p></div>`).join('')}
    </div>`;
}

// ---------------------------------------------------------------------------
// Version comparison screen: bot X vs variant Y, same opponents and seeds
// ---------------------------------------------------------------------------

export function renderCompareScreen() {
  const { x, y } = state.compare;
  const opponents = BOTS.map((b) => b.id).filter((id) => id !== x && id !== y).slice(0, 3);
  const result = compareVersions(x, y, opponents, COMPARE_SEEDS);
  const diffClass = (d) => (d > 0 ? 'pos' : d < 0 ? 'neg' : '');
  const diffText = (d) => (d > 0 ? `+${d}` : `${d}`);
  const verdict = result.totalDiff === 0
    ? `${botById(x).name} and ${botById(y).name} score identically on this fixture set.`
    : `${botById(result.totalDiff > 0 ? y : x).name} outscores the other by ${Math.abs(result.totalDiff)} total profit on identical fixtures.`;
  document.getElementById('screen-compare').innerHTML = `
    <h2 class="screen-title">Version comparison</h2>
    <p class="screen-sub">Pick a bot and a variant (default: <b>Taktik v1 vs Taktik v2</b> — same adaptive
    brain, tuned parameters). Both face the same 3 opponents on the same seeds
    <b class="mono">${COMPARE_SEEDS.join(', ')}</b>, so every difference is the version change, not luck.</p>
    <div class="controls card">
      <div class="field"><label for="compare-x">Bot X (baseline)</label><select id="compare-x">${botOptions(x)}</select></div>
      <div class="field"><label for="compare-y">Variant Y</label><select id="compare-y">${botOptions(y)}</select></div>
      <span class="chip">opponents: ${opponents.map((id) => botDot(id)).join(' · ')}</span>
      <span class="chip">seeds <b class="mono">${COMPARE_SEEDS.join(', ')}</b></span>
    </div>
    <div class="card" style="margin-bottom:14px">
      <p class="result-banner">${escapeHtml(verdict)}</p>
      <table>
        <thead><tr><th>Opponent</th><th>${escapeHtml(botById(x).name)} score</th><th>${escapeHtml(botById(y).name)} score</th>
        <th>Diff (Y − X)</th><th>Duels won X</th><th>Duels won Y</th><th>Duels</th></tr></thead>
        <tbody>
        ${result.perOpponent.map((row) => `<tr>
          <td style="text-align:left"><b>${botDot(row.opponentId)}</b></td>
          <td>${row.scoreX}</td><td>${row.scoreY}</td>
          <td class="${diffClass(row.diff)}">${diffText(row.diff)}</td>
          <td>${row.winsX}</td><td>${row.winsY}</td><td>${row.duels}</td></tr>`).join('')}
        <tr><td style="text-align:left"><b>Total</b></td><td><b>${result.totalX}</b></td><td><b>${result.totalY}</b></td>
          <td class="${diffClass(result.totalDiff)}"><b>${diffText(result.totalDiff)}</b></td><td></td><td></td><td>${result.perOpponent.length * COMPARE_SEEDS.length} each</td></tr>
        </tbody>
      </table>
    </div>
    <h3>Changed orders (${result.changedOrders.length}) — bid or outcome differed</h3>
    <div class="scroll-table tall"><table>
      <thead><tr><th>Seed</th><th>Opponent</th><th>Playing</th><th>Order</th><th>Size</th><th>Ceiling</th>
      <th>${escapeHtml(botById(x).name)} bid → outcome</th><th>${escapeHtml(botById(y).name)} bid → outcome</th></tr></thead>
      <tbody>
      ${result.changedOrders.slice(0, 80).map((c) => `<tr>
        <td>${c.seed}</td><td style="text-align:left">${botDot(c.opponentId)}</td><td>${c.playing}</td>
        <td>#${c.index + 1}</td><td>${c.size}</td><td>${c.ceiling}</td>
        <td>${c.bidX ?? 'pass'} → ${c.outcomeX}${c.profitX ? ` (+${c.profitX})` : ''}</td>
        <td>${c.bidY ?? 'pass'} → ${c.outcomeY}${c.profitY ? ` (+${c.profitY})` : ''}</td></tr>`).join('')
        || '<tr><td colspan="8">No order changed — the two versions bid identically on these fixtures.</td></tr>'}
      </tbody></table></div>
    ${result.changedOrders.length > 80 ? `<p class="screen-sub">Showing the first 80 of ${result.changedOrders.length} changed orders.</p>` : ''}`;
  document.getElementById('compare-x').addEventListener('change', (e) => { state.compare.x = e.target.value; renderCompareScreen(); });
  document.getElementById('compare-y').addEventListener('change', (e) => { state.compare.y = e.target.value; renderCompareScreen(); });
}

// ---------------------------------------------------------------------------
// Developer screen: bot interface, log export and import with hash check
// ---------------------------------------------------------------------------

const BOT_INTERFACE_CODE = `// A BotArena bot is one pure function. No DOM, no clock, no Math.random:
// the same state must always produce the same bid, or replays diverge.
function myBot(state) {
  // state = {
  //   seed, playing (1|2), seat ('A'|'B'), botId, opponentId,
  //   orderIndex (0..29), ordersLeft,
  //   order: { size, ceiling }, cost,          // cost = 3 * size
  //   capacity, opponentCapacity,              // units left, starts at 24
  //   myScore, opponentScore,                  // profit this playing
  //   history: [ ...rows of orders already resolved this playing ]
  // }
  if (state.capacity < state.order.size) return null;   // pass
  if (state.order.ceiling <= state.cost) return null;   // no valid bid exists
  const margin = Math.ceil((state.order.ceiling - state.cost) / 2);
  return state.cost + margin;  // integer, > cost and <= ceiling
}
// Return value: an integer bid, or null to pass.
// Invalid (treated as a pass): bid <= cost, bid > ceiling,
// non-integer, or capacity < order size. Lowest valid bid wins;
// equal valid bids go to Seat A.`;

export function exportCurrentDuelLog() {
  const duel = runDuel(state.arena.seed, state.arena.a, state.arena.b);
  return { duel, text: exportDuelLog(duel) };
}

export function importDuelLogFromText(text) {
  const result = importDuelLog(text);
  state.developer.imported = result.ok ? result.duel : null;
  state.developer.ok = result.ok ? result.matches : false;
  state.developer.message = result.message;
  renderDeveloperScreen();
}

export function renderDeveloperScreen() {
  const { duel, text } = exportCurrentDuelLog();
  const imported = state.developer.imported;
  document.getElementById('screen-developer').innerHTML = `
    <h2 class="screen-title">Developer — write your own bot</h2>
    <p class="screen-sub">Bots are pure functions of visible state plus the seed. The built-ins
    (${BOTS.map((b) => escapeHtml(b.name)).join(', ')}) all implement exactly this interface.</p>
    <div class="grid-2">
      <div>
        <h3>Bot interface</h3>
        <pre class="code">${escapeHtml(BOT_INTERFACE_CODE)}</pre>
      </div>
      <div>
        <h3>State object</h3>
        <div class="card"><dl class="kv">
          <dt class="mono">seed</dt><dd>duel seed (uint32); orders derive from it</dd>
          <dt class="mono">playing / seat</dt><dd>1 or 2; 'A' or 'B' (Seat A wins ties)</dd>
          <dt class="mono">orderIndex / ordersLeft</dt><dd>0–29; orders remaining incl. current</dd>
          <dt class="mono">order</dt><dd>{ size 1–5, ceiling 8–28 }</dd>
          <dt class="mono">cost</dt><dd>3 × size; a valid bid must exceed it</dd>
          <dt class="mono">capacity</dt><dd>your units left this playing (starts 24)</dd>
          <dt class="mono">opponentCapacity</dt><dd>opponent units left this playing</dd>
          <dt class="mono">myScore / opponentScore</dt><dd>profit so far this playing</dd>
          <dt class="mono">history</dt><dd>resolved rows: bids, winner, profit, capacities</dd>
        </dl></div>
        <h3>Return-value rules</h3>
        <div class="card"><ul class="reasons">
          <li>Return an <b>integer bid</b> or <b>null</b> to pass.</li>
          <li>Valid only if <b>cost &lt; bid ≤ ceiling</b> and <b>capacity ≥ size</b>.</li>
          <li>Lowest valid bid wins, spends <b>size</b> capacity, scores <b>bid − cost</b>.</li>
          <li>No valid bid: the order goes to nobody. Equal bids: <b>Seat A</b>.</li>
          <li>Determinism: derive any randomness from the seed (see Zufall-fix).</li>
        </ul></div>
      </div>
    </div>
    <h3>Duel log export</h3>
    <p class="screen-sub">The current Arena duel (${escapeHtml(botById(duel.botA).name)} vs ${escapeHtml(botById(duel.botB).name)},
    seed ${duel.seed}, hash <b class="mono">#${duel.hash}</b>) as JSON:</p>
    <textarea class="log-box" id="dev-export" readonly>${escapeHtml(text)}</textarea>
    <div class="transport">
      <button type="button" class="btn primary" id="dev-download">⬇ Download duel-log.json</button>
      <button type="button" class="btn" id="dev-copy">⧉ Copy JSON</button>
      <span class="chip" id="dev-copy-status"></span>
    </div>
    <h3>Duel log import &amp; hash verification</h3>
    <p class="screen-sub">Paste a duel log (or load the file): BotArena replays it from its seed and bots,
    re-renders the true log and verifies the claimed hash.</p>
    <textarea class="log-box" id="dev-import" placeholder="Paste a BotArena duel log JSON here…"></textarea>
    <div class="transport">
      <button type="button" class="btn primary" id="dev-import-run">Import &amp; verify hash</button>
      <label class="btn" for="dev-import-file">Load from file…</label>
      <input type="file" id="dev-import-file" accept=".json,application/json" style="display:none">
    </div>
    ${state.developer.message ? `<p class="${state.developer.ok ? 'verify-ok' : 'verify-bad'}">${escapeHtml(state.developer.message)}</p>` : ''}
    ${imported ? `<p class="result-banner">${imported.winner ? `🏆 ${escapeHtml(botById(imported.winner).name)} wins ${imported.totals[0].score}–${imported.totals[1].score}` : `🤝 Draw ${imported.totals[0].score}–${imported.totals[1].score}`}
      <span class="chip">seed <b>${imported.seed}</b></span> <span class="chip">hash <b class="mono">#${imported.hash}</b></span></p>
      ${orderRowsTable(imported, 60)}` : ''}`;
  document.getElementById('dev-download').addEventListener('click', () => {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `botarena-duel-seed-${duel.seed}-${duel.hash}.json`;
    link.click();
    URL.revokeObjectURL(url);
  });
  document.getElementById('dev-copy').addEventListener('click', async () => {
    const status = document.getElementById('dev-copy-status');
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = 'Copied ✓';
    } catch {
      document.getElementById('dev-export').select();
      status.textContent = 'Selected — press Ctrl+C';
    }
  });
  document.getElementById('dev-import-run').addEventListener('click', () => {
    importDuelLogFromText(document.getElementById('dev-import').value);
  });
  document.getElementById('dev-import-file').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (file) importDuelLogFromText(await file.text());
  });
}

// ---------------------------------------------------------------------------
// Screen routing and deep links
// ---------------------------------------------------------------------------

const RENDERERS = {
  arena: renderArenaScreen,
  replay: renderReplayScreen,
  leaderboard: renderLeaderboardScreen,
  compare: renderCompareScreen,
  developer: renderDeveloperScreen,
};

export function showScreen(name) {
  if (!RENDERERS[name]) name = 'arena';
  if (name !== 'arena') stopArenaPlayback();
  state.screen = name;
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.classList.toggle('is-active', tab.dataset.screen === name);
  });
  document.querySelectorAll('.screen').forEach((section) => {
    section.classList.toggle('is-active', section.id === `screen-${name}`);
  });
  RENDERERS[name]();
}

function applyDeepLink() {
  const hash = window.location.hash.replace(/^#/, '');
  const [name, query] = hash.split('?');
  const params = new URLSearchParams(query || '');
  const pickBot = (value, fallback) => (BOTS.some((b) => b.id === value) ? value : fallback);
  if (params.has('seed')) {
    const seed = normaliseSeed(Number(params.get('seed')));
    state.arena.seed = seed;
    state.replay.seed = seed;
  }
  state.arena.a = pickBot(params.get('a'), state.arena.a);
  state.arena.b = pickBot(params.get('b'), state.arena.b);
  state.replay.a = pickBot(params.get('a'), state.replay.a);
  state.replay.b = pickBot(params.get('b'), state.replay.b);
  state.compare.x = pickBot(params.get('x'), state.compare.x);
  state.compare.y = pickBot(params.get('y'), state.compare.y);
  if (params.has('step')) {
    state.arena.step = Math.max(0, Math.min(60, Number(params.get('step')) || 0));
  }
  showScreen(RENDERERS[name] ? name : 'arena');
}

document.getElementById('tie-rule-footer').textContent = `⚖️ ${TIE_RULE}`;
document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    window.location.hash = tab.dataset.screen;
    showScreen(tab.dataset.screen);
  });
});
window.addEventListener('hashchange', applyDeepLink);
applyDeepLink();
