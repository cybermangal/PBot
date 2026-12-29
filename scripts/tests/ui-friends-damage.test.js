const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chart, panels, metrics, table } = require("../../ui/personal-history");
const { buildBossHistoryReport } = require("../lib/boss-history");
const index = fs.readFileSync(path.resolve(__dirname, "../../ui/index.html"), "utf8");
const app = fs.readFileSync(path.resolve(__dirname, "../../ui/app.js"), "utf8");
const report = { period: "daily", buckets: [{ at: "2026-10-01T14:00:00Z", damage: 1234, cumulativeDamage: 1234, hits: 2, started: 1, completed: 0 }],
  bosses: [{ bossId: 1, title: '<img src=x onerror=alert(1)>', damage: 1234, hits: 2, started: 1, completed: 0 }],
  timeline: [{ kind: "started", bossId: 1, at: "2026-10-01T14:00:00Z", title: '<script>bad</script>' }] };

test("personal history chart only exposes aggregate and personal damage, including cumulative series", () => {
  const html = chart(report, "damage");
  assert.match(html, /Личный урон за интервал/);
  assert.match(html, /1.?234/);
  assert.doesNotMatch(html, /постановки|Победы|Запросы|history-start-marker/);
  assert.match(html, /tabindex="0"/);
  assert.match(chart(report, "cumulativeDamage"), /polyline/);
  assert.match(chart(report, "completed"), /Общий урон за интервал/);
  assert.doesNotMatch(chart(report, "completed"), /побед|поставлен/i);
  assert.match(chart({ buckets: [{ ...report.buckets[0], bossDamage: 500, cumulativeBossDamage: 500 }] }), /Общий урон за интервал/);
  assert.match(chart(report, "cumulativeBossDamage"), /polyline/);
});

test("boss names and timeline content are escaped; an empty history explains missing data", () => {
  const html = panels(report, "damage");
  assert.doesNotMatch(html, /<img|<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(panels({ buckets: [], bosses: [], timeline: [] }, "damage"), /боёв ещё нет/);
});

test("history UI uses aggregate date and metric controls without a boss filter", () => {
  for (const id of ["personal-history-period", "personal-history-metric", "personal-history-to", "history-date-settings"]) assert.ok(index.includes('id="' + id + '"'));
  assert.ok(index.includes('/personal-history.js'));
  assert.match(app, /apiRequest\("GET", "\/api\/bosses\/history\?"/);
  assert.doesNotMatch(app, /apiRequest\("POST", "\/api\/damage\/intel"/);
  assert.doesNotMatch(index, /data-damage-scope|personal-history-boss|history-clear-boss/);
  assert.doesNotMatch(app, /historyView.selectBoss/);
  assert.doesNotMatch(table(report), /data-history-boss|По боссам|Победы|Запросы/);
  const historyCode = fs.readFileSync(path.resolve(__dirname, "../../ui/personal-history.js"), "utf8");
  assert.doesNotMatch(historyCode, /result.set\("boss"|selectBoss|data-history-boss=/);
  assert.match(index, /option value="bossDamage"/);
  assert.doesNotMatch(index, /option value="defeatedBossHp"/);
  assert.match(app, /Личный урон за период/);
});

test("history distinguishes unknown damage in a single active hour from inactivity and links to a measured day", () => {
  const events = [
    { bossId: 1, sessionId: "legacy", kind: "completed", at: "2026-07-14T01:10:00Z" },
    { bossId: 1, sessionId: "01", kind: "hit", at: "2026-07-13T00:02:00Z" },
    { bossId: 2, sessionId: "02", kind: "boss_progress", fromAt: "2026-07-13T01:10:00Z", at: "2026-07-13T02:10:00Z", damage: 600 },
  ];
  const byEnd = to => buildBossHistoryReport(events, { period: "daily", to, timeZone: "UTC" });
  const partial = byEnd("2026-07-14T00:00:00Z");
  assert.equal(partial.buckets[0].unknownDamageHits, 1);
  assert.equal(partial.buckets[0].progressIntervals, 0);
  assert.equal(partial.buckets[1].progressIntervals, 1);
  assert.equal(partial.buckets[2].progressIntervals, 1);
  const offline = { ...partial, buckets: [partial.buckets[0]] };
  assert.match(chart(offline), /Общий <b>—<\/b>.*Личный <b>—<\/b>/s);
  assert.match(panels(partial), /в 1 из 2 боёв/);
  const legacy = byEnd("2026-07-15T00:00:00Z");
  assert.match(metrics(legacy, "bossDamage"), /Общий урон<\/span><strong>—<\/strong>/);
  assert.match(panels(legacy), /нет замеров снижения HP/);
  assert.doesNotMatch(panels(legacy), /data-history-metric="completed"/);
  assert.doesNotMatch(panels(legacy), /class="history-chart"/);
  const empty = panels(byEnd("2026-07-16T00:00:00Z"));
  assert.match(empty, /data-history-last/);
  assert.match(empty, /data-history-measured="2026-07-13"/);
});

test("history sorts the entire set of fights before paging, with absent health last", () => {
  const fights = Array.from({ length: 25 }, (_, i) => ({
    at: new Date(i * 5000).toISOString(), bossId: i + 1, title: "Босс-" + (i + 1),
    damage: i, bossDamage: i === 1 ? 0 : 25 - i, hits: 3, completed: 1,
  }));
  const payload = { fights, summary: { battles: 30 }, bosses: [] };
  const page = (sort, asc, page) => table(payload, { detail: "fights", sort, asc, page });
  assert.match(page(), /Последняя запись ↓/);
  assert.match(page(), /Показаны последние 25 боёв/);
  assert.match(page(), /<tbody>.*?Босс-25<\/strong>/s);
  assert.equal((page("bossDamage", false, 1).match(/<tr><td><strong>/g) || []).length, 12);
  assert.match(page("bossDamage", true, 2), /3 \/ 3.*Босс-2<\/strong>/s);
  assert.doesNotMatch(page("bossDamage", true, 2), /Босс-1<\/strong>/);
  assert.equal(fights[0].title, "Босс-1");
});

test("history compares the same metric and keeps unknown HP out of the delta", () => {
  const changes = metrics({ ...report,
    summary: { bossDamage: 100, damage: 100, hits: 2, started: 0, completed: 2 },
    previous: { bossDamage: 0, damage: 50, hits: 3, started: 0, completed: 2 },
  }, "cumulativeDamage");
  assert.match(changes, /Общий урон<\/span><strong>100<\/strong>\s*<small class="">Нет сравнения/);
  assert.match(changes, /data-history-metric="damage" aria-pressed="true"/);
  assert.match(changes, /class="gain">\+50/);
  assert.equal((changes.match(/class="history-metric"/g) || []).length, 2);
  assert.doesNotMatch(changes, /Победы|Поставлено|Запросы/);
});

test("history can jump to any page and retains the selected point when switching series", () => {
  const events = Array.from({ length: 525 }, (_, index) => ({
    at: "2026-10-01T04:30:00Z", kind: "hit", damage: 1, sessionId: String(index),
  }));
  const r = buildBossHistoryReport(events, { period: "daily", to: "2026-10-02T00:00:00Z" });
  const html = table(r, { page: 43 });
  assert.match(html, /data-history-jump/);
  assert.match(html, /43" selected>44 \/ 44/);
  assert.equal((html.match(/<tr><td><strong>/g) || []).length, 9);
  const cumulative = chart(r, "cumulativeDamage", 4);
  assert.match(cumulative, /aria-valuenow="4"/);
  assert.match(cumulative, /Общий Σ <b>—<\/b>/);
  assert.match(cumulative, /Личный Σ <b>525<\/b>/);
});

test("calendar shortcuts use local dates and the same clock time for the previous day", () => {
  const { localDay, calendarRange, calendarComparison } = require("../../ui/personal-history");
  const now = new Date(2027, 0, 1, 0, 7, 3, 125);
  assert.equal(localDay(-1, now), "2026-12-31");
  const today = calendarComparison("2027-01-01", now);
  assert.equal(today.previousFrom, calendarRange("2026-12-31").from);
  assert.equal(today.previousTo, new Date(2026, 11, 31, 0, 7, 3, 125).toISOString());
  const yesterday = calendarComparison("2026-12-31", now);
  assert.equal(yesterday.previousTo, calendarRange("2026-12-31").from);
});
