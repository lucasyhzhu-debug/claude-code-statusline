// Tests for statusline-vbw.cjs — no dependencies, run with: node --test
//
// Each case runs the statusline in a throwaway cwd with TMPDIR/TEMP/TMP pointed
// at a per-case scratch dir. That isolates the script's own fast/slow caches so
// cases can't poison each other, and lets us pre-seed the slow cache so no test
// ever makes a network call to the usage API.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'statusline-vbw.cjs');

const PAYLOAD = JSON.stringify({
  model: { display_name: 'Opus 5' },
  workspace: { current_dir: '.' },
  session_id: 'test-session',
  context_window: {
    used_percentage: 42,
    context_window_size: 200000,
    current_usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 9000 },
  },
  cost: { total_cost_usd: 1.25, total_duration_ms: 65000, total_lines_added: 7, total_lines_removed: 3 },
});

// Strip ANSI escapes so assertions read against plain text
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

let caseCounter = 0;

function makeCase() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `sl-test-${caseCounter++}-`));
  const cwd = path.join(root, 'work');
  const tmp = path.join(root, 'tmp');
  fs.mkdirSync(cwd);
  fs.mkdirSync(tmp);
  // Pre-seed the slow cache: fetchOk 'noauth' means "no token", so the script
  // skips the usage API entirely and the test stays offline + deterministic.
  fs.writeFileSync(
    path.join(tmp, 'gsd-sl-slow.json'),
    JSON.stringify({
      fivePct: 0, fiveEpoch: 0, weekPct: 0, weekEpoch: 0, sonnetPct: -1,
      extraEnabled: false, extraPct: -1, extraUsedC: 0, extraLimitC: 0, fetchOk: 'noauth',
    })
  );
  return { root, cwd, tmp };
}

// Same payload with a different model display_name, for badge cases
const withModel = (display_name) =>
  JSON.stringify({ ...JSON.parse(PAYLOAD), model: { display_name } });

function run(c, payload = PAYLOAD) {
  const res = spawnSync(process.execPath, [SCRIPT], {
    cwd: c.cwd,
    input: payload,
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: c.tmp, TEMP: c.tmp, TMP: c.tmp },
  });
  return res;
}

function gitInit(cwd) {
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'hello\n');
  git('add', 'a.txt');
  git('commit', '-qm', 'init');
  return git;
}

test('exits 0 and prints exactly four lines', () => {
  const c = makeCase();
  const res = run(c);
  assert.strictEqual(res.status, 0, `stderr: ${res.stderr}`);
  const lines = res.stdout.split('\n');
  assert.strictEqual(lines[lines.length - 1], '', 'output should end with a newline');
  assert.strictEqual(lines.length - 1, 4, `expected 4 lines, got ${lines.length - 1}`);
  assert.ok(!res.stdout.includes('\r\n'), 'must not emit CRLF — the parser expects \\n');
});

test('no git and no .planning renders "no project"', () => {
  const c = makeCase();
  const line1 = plain(run(c).stdout.split('\n')[0]);
  assert.strictEqual(line1, 'Opus │ no project');
});

test('line 1 never contains the [GSD] title', () => {
  const c = makeCase();
  gitInit(c.cwd);
  fs.mkdirSync(path.join(c.cwd, '.planning'));
  const line1 = plain(run(c).stdout.split('\n')[0]);
  assert.ok(!line1.includes('[GSD]'), `line 1 still has the title: ${line1}`);
});

test('line 1 never contains the P<phase>/<total> indicator', () => {
  const c = makeCase();
  gitInit(c.cwd);
  fs.mkdirSync(path.join(c.cwd, '.planning'));
  fs.writeFileSync(path.join(c.cwd, '.planning', 'STATE.md'), 'Phase: 2 / 5\n');
  const line1 = plain(run(c).stdout.split('\n')[0]);
  assert.ok(!/\bP\d+(\/\d+)?\b/.test(line1), `phase indicator leaked into line 1: ${line1}`);
});

test('line 1 starts with the model badge, then the branch, no leading whitespace', () => {
  const c = makeCase();
  gitInit(c.cwd);
  const line1 = plain(run(c).stdout.split('\n')[0]);
  assert.ok(/^Opus │ main\b/.test(line1), `expected to start with "Opus │ main": ${JSON.stringify(line1)}`);
});

test('model badge leads line 1 with a per-family color', () => {
  const cases = [
    ['Opus 5 (1M context)', 'Opus', '\x1b[35m'],
    ['Sonnet 5', 'Sonnet', '\x1b[36m'],
    ['Haiku 4.5', 'Haiku', '\x1b[32m'],
    ['Fable 5', 'Fable', '\x1b[33m'],
  ];
  for (const [displayName, badge, color] of cases) {
    const c = makeCase();
    const raw = run(c, withModel(displayName)).stdout.split('\n')[0];
    assert.ok(
      raw.startsWith(`\x1b[1m${color}${badge}\x1b[0m`),
      `expected bold ${badge} in ${JSON.stringify(color)}: ${JSON.stringify(raw.slice(0, 40))}`
    );
    assert.ok(plain(raw).startsWith(`${badge} │`), `badge should lead line 1: ${plain(raw)}`);
  }
});

test('unknown model falls back to its first word, dimmed', () => {
  const c = makeCase();
  const raw = run(c, withModel('Weird Model X')).stdout.split('\n')[0];
  assert.ok(
    raw.startsWith('\x1b[2mWeird\x1b[0m'),
    `expected dim "Weird": ${JSON.stringify(raw.slice(0, 40))}`
  );
});

test('git dirty/staged/churn indicators render', () => {
  const c = makeCase();
  const git = gitInit(c.cwd);
  fs.appendFileSync(path.join(c.cwd, 'a.txt'), 'modified\n');
  fs.writeFileSync(path.join(c.cwd, 'b.txt'), 'staged\n');
  git('add', 'b.txt');
  const line1 = plain(run(c).stdout.split('\n')[0]);
  assert.match(line1, /~1/, `expected 1 modified file: ${line1}`);
  assert.match(line1, /\+1/, `expected 1 staged file: ${line1}`);
  assert.match(line1, /\+7-3/, `expected session churn +7-3: ${line1}`);
});

test('separators never double up or dangle', () => {
  const c = makeCase();
  gitInit(c.cwd);
  fs.mkdirSync(path.join(c.cwd, '.planning'));
  const line1 = plain(run(c).stdout.split('\n')[0]);
  assert.ok(!/│\s*│/.test(line1), `doubled separator: ${line1}`);
  assert.ok(!/│\s*$/.test(line1), `trailing separator: ${line1}`);
  assert.ok(!/^\s*│/.test(line1), `leading separator: ${line1}`);
});

test('.planning project shows model profile and plan counts', () => {
  const c = makeCase();
  gitInit(c.cwd);
  const phaseDir = path.join(c.cwd, '.planning', 'phases', '01-setup');
  fs.mkdirSync(phaseDir, { recursive: true });
  fs.writeFileSync(path.join(c.cwd, '.planning', 'config.json'), JSON.stringify({ model_profile: 'quality' }));
  fs.writeFileSync(path.join(phaseDir, 'a-PLAN.md'), '');
  fs.writeFileSync(path.join(phaseDir, 'b-PLAN.md'), '');
  fs.writeFileSync(path.join(phaseDir, 'a-SUMMARY.md'), '');
  const line1 = plain(run(c).stdout.split('\n')[0]);
  assert.match(line1, /1\/2plans/, `expected plan counts: ${line1}`);
  assert.match(line1, /quality/, `expected model profile: ${line1}`);
  // The badge now carries the model, so the profile segment must not repeat it
  assert.strictEqual(line1.match(/Opus/g).length, 1, `model should appear once: ${line1}`);
});

test('running execution state shows a build progress bar', () => {
  const c = makeCase();
  gitInit(c.cwd);
  fs.mkdirSync(path.join(c.cwd, '.planning'));
  fs.writeFileSync(
    path.join(c.cwd, '.planning', '.execution-state.json'),
    JSON.stringify({
      status: 'running', wave: 1, total_waves: 2,
      plans: [
        { status: 'complete', title: 'done thing' },
        { status: 'running', title: 'current thing' },
      ],
    })
  );
  const line1 = plain(run(c).stdout.split('\n')[0]);
  assert.match(line1, /Build:/, line1);
  assert.match(line1, /1\/2 plans/, line1);
  assert.match(line1, /Wave 1\/2/, line1);
  assert.match(line1, /current thing/, line1);
});

test('in-progress todo is appended to line 1', () => {
  const c = makeCase();
  // The script looks for todos under the real home dir, so point HOME/USERPROFILE
  // at the scratch root and plant a todo file matching the session id.
  const todos = path.join(c.root, '.claude', 'todos');
  fs.mkdirSync(todos, { recursive: true });
  fs.writeFileSync(
    path.join(todos, 'test-session-agent-1.json'),
    JSON.stringify([
      { status: 'completed', content: 'old task' },
      { status: 'in_progress', content: 'the live task' },
    ])
  );
  const res = spawnSync(process.execPath, [SCRIPT], {
    cwd: c.cwd,
    input: PAYLOAD,
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: c.tmp, TEMP: c.tmp, TMP: c.tmp, HOME: c.root, USERPROFILE: c.root },
  });
  const line1 = plain(res.stdout.split('\n')[0]);
  assert.match(line1, /the live task/, line1);
});

test('context bar reflects the reported percentage', () => {
  const c = makeCase();
  const line2 = plain(run(c).stdout.split('\n')[1]);
  assert.match(line2, /^Ctx: /, line2);
  assert.match(line2, /\b42%/, `expected 42% from the payload: ${line2}`);
  assert.match(line2, /10\.0K\/200\.0K/, `expected 1000+9000 used of 200K: ${line2}`);
});

test('missing token reports limits as N/A rather than failing', () => {
  const c = makeCase();
  const line3 = plain(run(c).stdout.split('\n')[2]);
  assert.match(line3, /Limits: N\/A/, line3);
});

test('cache hit rate is computed from the payload', () => {
  const c = makeCase();
  const line4 = plain(run(c).stdout.split('\n')[3]);
  // cache_read 9000 of (1000 input + 0 write + 9000 read) = 90%
  assert.match(line4, /Cache: 90% 9\.0Kr\/0w/, line4);
  assert.match(line4, /1m 5s/, `expected formatted duration: ${line4}`);
});

test('malformed stdin degrades gracefully instead of crashing', () => {
  const c = makeCase();
  const res = spawnSync(process.execPath, [SCRIPT], {
    cwd: c.cwd,
    input: 'not json at all',
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: c.tmp, TEMP: c.tmp, TMP: c.tmp },
  });
  assert.strictEqual(res.status, 0, `stderr: ${res.stderr}`);
  assert.match(res.stdout, /statusline parse error/);
});

test('empty stdin still renders without crashing', () => {
  const c = makeCase();
  const res = spawnSync(process.execPath, [SCRIPT], {
    cwd: c.cwd,
    input: '',
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: c.tmp, TEMP: c.tmp, TMP: c.tmp },
  });
  assert.strictEqual(res.status, 0, `stderr: ${res.stderr}`);
  assert.strictEqual(res.stdout.split('\n').length - 1, 4);
});

// --- Pace marker -----------------------------------------------------------
// The marker is the whole point of the usage bars: it says where the spend
// should be if the window burned evenly. It used to render as a bright-white
// copy of the character it replaced, which on a dark theme is invisible.

const MARKER = '\x1b[97m▎\x1b[0m';

// Seed the slow cache with a live 'ok' reading. `fivePct`/`weekPct` set the
// fill; the epochs set where the marker lands, since pace is elapsed-time.
function seedUsage(c, { fivePct, fivePace, weekPct, weekPace }) {
  const now = Math.floor(Date.now() / 1000);
  fs.writeFileSync(
    path.join(c.tmp, 'gsd-sl-slow.json'),
    JSON.stringify({
      fivePct,
      fiveEpoch: now + Math.round(5 * 3600 * (1 - fivePace / 100)),
      weekPct,
      weekEpoch: now + Math.round(7 * 86400 * (1 - weekPace / 100)),
      sonnetPct: -1,
      extraEnabled: false, extraPct: -1, extraUsedC: 0, extraLimitC: 0,
      fetchOk: 'ok',
    })
  );
}

test('both usage bars carry a visible pace marker', () => {
  const c = makeCase();
  seedUsage(c, { fivePct: 8, fivePace: 30, weekPct: 41, weekPace: 60 });
  const [, l2, l3] = run(c).stdout.split('\n');

  for (const [label, line] of [['5h', l2], ['7dy', l3]]) {
    const hits = line.split(MARKER).length - 1;
    assert.strictEqual(hits, 1, `${label} bar should have exactly one marker, got ${hits}`);
    // The glyph must differ from its neighbours, or it reads as part of the bar
    assert.ok(!line.includes('\x1b[97m█') && !line.includes('\x1b[97m░'),
      `${label} bar is tinting a fill/empty glyph instead of drawing a rule`);
  }
});

test('the marker sits at the elapsed-time position, not the spend position', () => {
  const c = makeCase();
  // 5h window 30% elapsed over a 25-cell bar => index 7, whatever the spend is
  seedUsage(c, { fivePct: 8, fivePace: 30, weekPct: 41, weekPace: 60 });
  const bar = run(c).stdout.split('\n')[1];
  const cells = bar.slice(bar.indexOf('5h: ') + 4).match(/\x1b\[[0-9;]*m[█░▎]\x1b\[0m/g);
  assert.strictEqual(cells.length, 25, 'usage bar should be 25 cells wide');
  assert.strictEqual(cells[7], MARKER, `marker landed at ${cells.indexOf(MARKER)}, expected 7`);
});

test('fill past the marker turns magenta to flag over-pace spend', () => {
  const c = makeCase();
  // 60% spent with only 30% of the window elapsed — ahead of pace
  seedUsage(c, { fivePct: 60, fivePace: 30, weekPct: 41, weekPace: 60 });
  const bar = run(c).stdout.split('\n')[1];
  const cells = bar.slice(bar.indexOf('5h: ') + 4).match(/\x1b\[[0-9;]*m[█░▎]\x1b\[0m/g);
  assert.strictEqual(cells[7], MARKER, 'marker should still be at index 7');
  assert.ok(cells.slice(0, 7).every(x => x === '\x1b[33m█\x1b[0m'),
    'fill before the marker should keep its level colour (amber at 60%)');
  assert.ok(cells.slice(8, 15).every(x => x === '\x1b[35m█\x1b[0m'),
    'fill past the marker should be magenta');
});

test('a bar with no pace data renders no marker at all', () => {
  const c = makeCase();
  // fetchOk 'noauth' is the default seed — no usage reading, so no pace
  const out = run(c).stdout;
  assert.ok(!out.includes(MARKER), 'marker drawn without a usage reading to place it');
});
