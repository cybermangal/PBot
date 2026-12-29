"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ObjectiveTools = require("../../ui/objectives");

function loadView() {
  const source = fs.readFileSync(path.resolve(__dirname, "../../ui/zaruba.js"), "utf8");
  const context = { ObjectiveTools, formatNumber: String, escapeHtml: String, zarubaModeIconUrl: () => "/mode.png" };
  return vm.runInNewContext(source + "\nZarubaView", context);
}

const view = loadView();

test("Zaruba timer closes an elapsed round locally without enabling a claim or a restart", () => {
  const round = { active: true, endTime: 123000, canStart: false, canClaim: false };
  assert.equal(view.roundAt({ round }, 122999), round);
  const closed = view.roundAt({ round }, 123000);
  assert.equal(closed.active, false);
  assert.equal(closed.canClaim, false);
  assert.equal(closed.canStart, false);
  assert.equal(closed.expired, true);
  assert.equal(round.active, true);
  assert.equal(view.clockLabel(3600001), "01:00:01");
  assert.equal(view.clockLabel(-100), "00:00:00");
});

test("Zaruba shows a single next mode, limits and level gates without a second selection button", () => {
  const modes = [
    { id: 1, name: "Пацанский", unlocked: true, remaining: null, reward: 10 },
    { id: 2, name: "Блатной", unlocked: true, remaining: 0, max: 15, reward: 20, exhausted: true },
    { id: 3, name: "Авторитетный", unlocked: false, lockReason: "Нужен уровень Заруб 60" },
    { id: 4, name: "Воровской", unlocked: true, remaining: 7, max: 15, reward: 54 },
  ];
  const html = view.modesHtml(modes, "2", false);
  assert.equal((html.match(/<button/g) || []).length, 4);
  assert.equal((html.match(/aria-pressed="true"/g) || []).length, 1);
  assert.match(html, /data-zaruba-mode="2" aria-pressed="true" disabled/);
  assert.match(html, /Нужен уровень Заруб 60/);
  assert.match(html, /Осталось 7 из 15/);
  assert.match(html, /Без лимита/);
  assert.match(html, /\+54 печаток/);
  assert.match(view.modeHint(modes[1], true, true), /закончились/);
  assert.doesNotMatch(view.modeHint(modes[1], true, true), /Автозапуск использует/);
});

test("Zaruba ready manual hit is separate from auto queue, another battle, and an existing queued task", () => {
  const task = { taskId: "z", targetId: 13, kind: "boss", automationPolicy: { allowed: false },
    execution: { status: "ready", currentBoss: { id: 60, title: "Ява" } } };
  const entry = view.taskView(task, { known: true }, []);
  assert.equal(entry.status, "active");
  assert.equal(entry.queueAllowed, true);
  assert.match(entry.waiting, /Ява/);
  const active = view.taskView({ ...task, targetId: 60 }, { known: true }, []);
  assert.equal(active.inBattle, true);
  assert.equal(active.queueAllowed, false);
  const queued = view.taskView(task, { known: true }, [{ bossId: 13, serverTaskId: "z" }]);
  assert.equal(queued.queued, true);
  assert.equal(queued.queueAllowed, false);
  assert.equal(view.taskView({ ...task, skipPending: true }, { known: true }, []).queueAllowed, false);
});

test("Zaruba displays rewards from the game and distinguishes an unverified claim", () => {
  const pendingReward = { signetReward: 20, oreEarned: 2, xpReward: 5 };
  assert.equal(view.rewardLine(pendingReward), "+20 печаток · +2 руды · +5 опыта");
  assert.equal(view.rewardLine({}), "");
  const header = view.roundInfo({ pendingReward }, { claimReady: true, canClaim: false }, "");
  assert.match(header, /20 печаток/);
  assert.match(header, /Проверьте награду/);
  assert.doesNotMatch(header, /Заберите награду/);
});

test("Zaruba summary keeps free-only policy, daily rubles and level cap distinct", () => {
  const policy = { enabled: true, autoStart: true, claimRewards: true, maxLevel: 20, selectedMode: 2 };
  assert.match(view.automationSummary({ ...policy, rublesDailyLimit: 0 }), /Без трат рублей/);
  assert.match(view.automationSummary({ ...policy, rublesDailyLimit: 30, rublesCommitted: 11 }), /11 \/ 30/);
  assert.match(view.startHint(policy, { unlocked: true }, { level: 20 }), /Достигнут/);
  assert.match(view.startHint(policy, { unlocked: true, name: "Блатной" }, { level: 19 }), /Блатной/);
});

test("Zaruba routes an open boss task to its battle reward once, with no claim action", () => {
  const reward = { ready: true, title: "Ява", count: 2 };
  const task = { execution: { bossReward: reward } };
  const text = view.bossRewardNotice([task, task], { active: true });
  assert.equal(text.match(/data-objective-link/g)?.length, 1);
  assert.match(text, /Ява · Всего 2/);
  assert.match(text, /"mode":"reward"/);
  assert.doesNotMatch(text, /claim|data-zaruba-action/);
  reward.ready = false;
  assert.match(view.bossRewardNotice([task], { active: true }), /начисляет/);
  assert.equal(view.bossRewardNotice([task], { active: false }), "");
  assert.equal(view.bossRewardNotice([{ ...task, completed: true }], { active: true }), "");
});

test("a tagged Zaruba boss only offers to add missing prerequisites and avoids repeating plan costs", () => {
  const task = { taskId: "target", targetId: 13, kind: "boss", execution: { queueable: true } };
  const existing = [{ serverTaskId: "target", bossId: 13 }];
  const taskPlan = (keyFights, blocked = false) => view.taskView(task, { known: true }, existing,
    () => ({ keyFights, blocked }));
  assert.equal(taskPlan(0).queueAllowed, false);
  assert.equal(taskPlan(0, true).queueAllowed, false);
  assert.equal(taskPlan(0, true).status, "blocked");
  assert.equal(taskPlan(3).status, "active");
  assert.equal(taskPlan(3).queueAllowed, true);
  assert.equal(taskPlan(3).preview.keyFights, 3);
  assert.deepEqual([...view.stepDetails({ strategy: "wait_profit", profitRespect: 100 })], []);
  assert.deepEqual([...view.stepDetails({ strategy: "master_minimum", steps: 4, energy: 55, points: 90 })],
    ["4 шаг.", "+90 к цели"]);
  assert.deepEqual([...view.stepDetails({ strategy: "prison_minimum", steps: 2, energy: 9, points: 40 })],
    ["+40 к цели"]);
});
