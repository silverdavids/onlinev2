const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const protobuf = require('protobufjs');

const exports_ = {};
const source = fs.readFileSync('src/live/liveFeedMapper.ts', 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
vm.runInNewContext(code, { exports: exports_ });
const { applyLiveCodes, applyLiveDiff, mapLiveFeedGame } = exports_;

const market = (n, v, h) => ({ n, h, b: 0, o: [{ n: '1', v, b: 0 }] });
const match = (extra = {}) => mapLiveFeedGame({
  std: 7, bm: 365, cd: 12, b: 0, p: 1, tm: 600, sc: { goal: [1, 0] },
  bt: [market('1x2', 2), market('OU', 1.5, 2.5)], ...extra,
});
const keys = (value) => Array.from(value.markets, (entry) => entry.key);

test('a diff keeps the fields it leaves out', () => {
  const [next] = applyLiveDiff([match({ b: 1 })], { std: '7', tm: 660 });
  assert.equal(next.blocked, true);
  assert.equal(next.homeScore, 1);
  assert.equal(next.minute, 11);
  assert.equal(next.shortCode, 12);
  assert.deepEqual(keys(next), ['1x2|', 'OU|2.5']);
});

test('a bet365 diff replaces the whole market list', () => {
  const [next] = applyLiveDiff([match()], { std: '7', btReplace: true, bt: [market('1x2', 3)] });
  assert.deepEqual(keys(next), ['1x2|']);
  assert.equal(next.markets[0].options[0].odd, 3);
});

test('other bookmakers send changed markets and dropped keys', () => {
  const [changed] = applyLiveDiff([match({ bm: 2 })], { std: '7', btReplace: true, bt: [market('1x2', 3)] });
  assert.deepEqual(keys(changed).sort(), ['1x2|', 'OU|2.5']);
  const [dropped] = applyLiveDiff([match({ bm: 2 })], { std: '7', btReplace: true, btRemove: ['OU|2.5'] });
  assert.deepEqual(keys(dropped), ['1x2|']);
});

test('a score diff updates the score, and unknown matches are ignored', () => {
  const [next] = applyLiveDiff([match()], { std: '7', sc: { GOAL: [2, 1] } });
  assert.deepEqual([next.homeScore, next.awayScore], [2, 1]);
  assert.equal(applyLiveDiff([], { std: '9' }).length, 0);
});

test('codes set the short code', () => {
  assert.equal(applyLiveCodes([match()], { 7: 99 })[0].shortCode, 99);
});

test('odd values are read as doubles, as the live service writes them', () => {
  const { root } = protobuf.parse(fs.readFileSync('public/protos/odd.proto', 'utf8'));
  const { fields } = root.lookupType('bet720_protocol_buffers.Odd');
  assert.equal(fields.v.type, 'double');
  assert.equal(fields.lv.type, 'double');
});
