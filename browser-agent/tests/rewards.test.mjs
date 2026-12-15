import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRewards, parsePrograms, parseIncome, rewardsText, MONETIZATION } from '../dist/rewards.js';
import { opensOwnWindow } from '../dist/jobs.js';
import { Operation } from '../dist/operation.js';

const program = (id, name, button, extra = {}) => ({ m10n_project: id, name, requirements_met: 0, total_requirements: 0, web_page_info: { button_text: button }, access_restriction_info: { is_access_restricted: false }, ...extra });
const live = program(7, 'LIVE rewards', 'View');
const answer = (active = [], eligible = [], ineligible = []) => ({ status_code: 0, active_m10n_programs: active, eligible_to_apply_m10n_programs: eligible, ineligible_to_apply_m10n_programs: ineligible });

test('Creator Rewards state from the list the program is in', () => {
  const crp = (button, extra) => program(9, 'Creator Rewards Program', button, extra);
  assert.deepEqual(parsePrograms(answer([live], [], [crp('Ineligible', { requirements_met: 3, total_requirements: 4 })])), { status: 'ineligible', met: 3, total: 4, button: 'Ineligible' });
  assert.equal(parsePrograms(answer([live], [crp('Join')])).status, 'eligible');
  assert.equal(parsePrograms(answer([live, crp('View')])).status, 'joined');
  assert.equal(parsePrograms(answer([crp('View', { access_restriction_info: { is_access_restricted: true } })])).restricted, true);
  assert.deepEqual(parsePrograms(answer([live])), { status: 'unavailable' });
  assert.equal(rewardsText({ status: 'ineligible', met: 3, total: 4 }), 'Chưa đủ điều kiện (3/4 điều kiện)');
});

test('an error or an unknown answer is never read as "no program"', () => {
  for (const bad of [null, 'x', {}, { status_code: 8 }, { status_code: 0 }, answer(), { ...answer([live]), status_code: 3016030 }]) assert.equal(parsePrograms(bad), null);
  assert.equal(parseIncome({ status_code: 3016030 }), null);
  assert.deepEqual(parseIncome({ status_code: 0, seven_d_income: { formatted: '$1.20' }, thirty_d_income: { formatted: '$9.00' } }), { income7: '$1.20', income30: '$9.00' });
});

function studio(replies, landing = MONETIZATION) {
  const s = { url: 'https://www.tiktok.com/', handlers: new Set(), visits: 0 };
  return { s, page: {
    url: () => s.url, on: (_e, h) => s.handlers.add(h), off: (_e, h) => s.handlers.delete(h),
    goto: async () => { s.url = landing; for (const [path, body] of replies[s.visits++] ?? []) for (const h of s.handlers) void h({ url: () => `https://www.tiktok.com/tiktok/v1/creator/m10n_center/${path}?aid=1`, json: async () => body }); },
  } };
}
const op = () => new Operation(() => true);

test('reads the page\'s own answers, ignoring its failed first income call', async () => {
  const { s, page } = studio([[['reward_analytics', { status_code: 3016030 }], ['all_programs', answer([live], [program(9, 'Creator Rewards Program', 'Join')])], ['reward_analytics', { status_code: 0, thirty_d_income: { formatted: '$0.00' } }]]]);
  const steps = [];
  assert.deepEqual(await checkRewards(page, op(), t => steps.push(t), 200), { status: 'eligible', button: 'Join', income30: '$0.00' });
  assert.equal(steps.at(-1), 'Đủ điều kiện, có nút Join'); assert.equal(s.handlers.size, 0, 'stops listening');
});

test('opens the page again once; signed out and no answer are different errors; a stop is immediate', async () => {
  const second = studio([[], [['all_programs', answer([live])]]]);
  assert.equal((await checkRewards(second.page, op(), undefined, 100)).status, 'unavailable'); assert.equal(second.s.visits, 2);
  await assert.rejects(checkRewards(studio([]).page, op(), undefined, 50), /REWARDS_FAILED/);
  await assert.rejects(checkRewards(studio([], 'https://www.tiktok.com/login').page, op(), undefined, 50), /REWARDS_MANUAL/);
  await assert.rejects(checkRewards(studio([]).page, new Operation(() => false), undefined, 50));
});

test('the job opens its own window unless one is open', () => {
  assert.ok(opensOwnWindow({ kind: 'rewards' })); assert.ok(!opensOwnWindow({ kind: 'rewards', reuse: true }));
});
