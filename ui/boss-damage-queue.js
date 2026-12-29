"use strict";

const BossDamageQueue = (() => {
  let worker = null;
  let timer = null;
  let preview = null;
  let signature = "";
  const visible = () => $("#boss-queue-auto-dialog")?.open && !$("#boss-damage-panel").hidden;
  const account = () => String(state.auth?.auth?.selfUserId || state.activeStorageAccountId || "");
  const estimate = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format;
  const rulesKey = "pbot.boss.damage.rules.v1";
  // Fight presets are independent of whether today's combo has been published.
  const defaults = Object.freeze({
    10: "odin", 11: "odin",       // Циклоп, Раиса
    5: "auto", 6: "auto",        // Шайба, Бурят
    21: "blotnoy", 15: "auto",   // Бандяк, Борзов
  });
  let custom = {};
  let showAll = false;
  let folded = false;
  let editedBoss = null;
  let lastRules = "";
  let history = null;

  function ruleFor(candidate, overrides) {
    const id = Number(candidate.id);
    // The global switches on the ordinary queue never change this draft.
    const settings = state.bossQueueSettings || {};
    const local = custom[id];
    return {
      mode: local?.mode || defaults[id] || overrides.get(id) || AUTO_BOSS_QUEUE_MODE,
      combo: local?.combo || (settings.rulesByBossId?.[id]?.combo === "none" ? "none" : "auto"),
      autoKillSolo: resolveBossAutoQueueRule(id, settings).autoKillSolo,
    };
  }

  // The damage tab is a draft. In particular its combo switch must not rewrite
  // the running queue, which the regular global combo switch intentionally does.
  function choicesFor(candidate, rule, settings, actions) {
    const bossId = Number(candidate.id);
    const modes = (candidate.availableModes || []).filter(mode => rule.mode === AUTO_BOSS_QUEUE_MODE
      ? mode !== "brigade" && !isSoloBossMode(mode) : mode === rule.mode);
    const comboModes = [];
    if (settings.combo && rule.combo !== "none") {
      for (const key of resolveBossComboModes(candidate)) {
        if ((rule.combo === "auto" || rule.combo === key) && hasBossComboTemplate(bossId, key)) comboModes.push(key);
      }
    }
    if (!comboModes.length) comboModes.push("");
    return modes.flatMap(mode => {
      const hp = resolveBossModeHp(candidate.baseHp, mode);
      if (!Number.isSafeInteger(hp) || hp <= 0) return [];
      const tiers = getBossDamageRewardTiers(getBossRewardMode(bossId, "battle", mode)?.damageScaling);
      const options = comboModes.map(comboMode => {
        const entry = withBossRunQueueHitTypes({
          bossId, mode, comboMode, autoKillSolo: rule.autoKillSolo, skipCombo: !comboMode,
        });
        // A lethal hit before the final step prevents the combo reward.
        const hits = entry.hitTypes || [];
        const prefix = hits.slice(0, -1).map(type => actions.find(action => action.key === type)?.damage);
        const earlyDamage = prefix.reduce((sum, damage) => sum + Math.max(0, Number(damage) || 0), 0);
        const headroom = comboMode && prefix.every(d => d != null && Number.isFinite(Number(d)))
          ? hp - earlyDamage : null;
        const rewardKeys = getBossQueueProjectedRewardKeys(candidate, entry, actions, { assumeVictory: true });
        const personal = getBossQueueProjectedPersonalDamage(entry, candidate, actions);
        const extraTattoos = tiers.filter(tier => tier.personalDamage <= personal).at(-1)?.rewards.tattoo || 0;
        return { mode, hp, comboMode, comboHits: hits.length, headroom,
          comboEarns: Boolean(comboMode) && earlyDamage < hp, extraTattoos,
          autoKillSolo: rule.autoKillSolo, rewardKeys };
      });
      // Do not sacrifice a finishable combo for one that our own prefix kills.
      // The optimizer uses this order only on otherwise equivalent choices.
      const viable = options.filter(fight => fight.comboEarns);
      return (viable.length ? viable : options).sort((a, b) => a.comboHits - b.comboHits);
    });
  }

  // Keep the worker input small and account-free. Only missing items, numeric
  // bonuses and the derived fight choices are needed for the search.
  function rewardGroup(group) {
    if (!group) return null;
    const missing = getBossRewardMissingItems(group).filter(item => item && !item.owned)
      .map(({ type, id, combatStatsBonus, requiredDamageSharePercent, viaBox }) =>
        ({ type, id, combatStatsBonus, requiredDamageSharePercent, viaBox }));
    return { key: group.key, missing };
  }

  function buildInput(settings) {
    const dashboard = state.bossDashboard;
    const rewards = dashboard?.rewards;
    if (!account() || String(dashboard?.selfUserId || "") !== account()
      || rewards?.unavailable || rewards?.pending || !rewards?.bosses?.length) {
      return { error: "Для подбора нужны данные коллекции. Обновите каталог боссов.", reload: true };
    }
    const candidates = getBossAutoQueueCandidates();
    const selected = getBossRunQueueSelectedIds(candidates);
    if (!selected?.size) return { error: "Отметьте боссов на вкладке «Участники»." };
    const overrides = getBossRunQueueModeOverrides();
    const rewardMap = new Map(rewards.bosses.map(row => [Number(row.id), row]));
    const actions = dashboard.actions || [];
    const bosses = candidates.map(candidate => {
      const id = Number(candidate.id);
      const rule = ruleFor(candidate, overrides);
      const enabled = selected.has(id) && canPlanBossCandidateWithKeys(candidate);
      const choices = enabled ? choicesFor(candidate, rule, settings, actions) : [];
      const drops = choices.length ? rewardMap.get(id) : null;
      return {
        id, stock: candidate.ownBossKeysOwned ?? candidate.ownedTargetKeys, source: getBossAttackKeyBudgetId(candidate),
        required: candidate.keyBypassed ? 0 : candidate.requiredKeys,
        limit: enabled ? getBossCandidateRemainingToday(candidate) ?? 1 : 0,
        choices,
        rewards: drops ? {
          globalDrop: rewardGroup(drops.globalDrop),
          battleModes: (drops.battleModes || []).filter(group => choices.some(f => f.mode === group.key)).map(rewardGroup),
          comboModes: (drops.comboModes || []).filter(group => choices.some(f => f.comboEarns && f.comboMode === group.key)).map(rewardGroup),
        } : null,
      };
    });
    // A partial catalog can report a key balance on the target alone. All
    // targets of the same source must still spend from a single balance.
    const sources = new Map(bosses.map(row => [row.id, row]));
    for (const candidate of candidates) {
      const source = getBossAttackKeyBudgetId(candidate);
      if (!source) continue;
      if (!sources.has(source)) {
        const row = { id: source, limit: 0, choices: [] };
        sources.set(source, row);
        bosses.push(row);
      }
      sources.get(source).stock ??= candidate.keysOwned ?? candidate.ownedSourceKeys;
    }
    const cheapest = Math.min(...bosses.flatMap(row => row.choices.map(f => f.hp)));
    if (!Number.isFinite(cheapest)) return { error: "У выбранных боссов нет доступных боёв. Проверьте режимы и дневные лимиты." };
    if (cheapest > settings.budget) return { error: "На самый дешёвый из выбранных боёв нужно " + formatNumber(cheapest) + " урона." };
    return { budget: settings.budget, bosses };
  }

  function emptyReason(input) {
    let first = null;
    for (const boss of input.bosses) {
      if (!boss.limit || !boss.rewards) continue;
      const { globalDrop, battleModes, comboModes } = boss.rewards;
      for (const fight of boss.choices) {
        if (first && first.hp <= fight.hp) continue;
        if (globalDrop?.missing.length || battleModes.some(m => m.key === fight.mode && m.missing.length)
          || comboModes.some(m => fight.comboEarns && m.key === fight.comboMode && m.missing.length)) {
          first = { boss, hp: fight.hp };
        }
      }
    }
    if (!first) return "В выбранных режимах и доступных комбо нет недостающих вещей. Проверьте участников и настройки комбо.";
    const { boss, hp } = first;
    const map = getBossQueueCandidateMap();
    const title = "«" + (map.get(boss.id)?.title || "№" + boss.id) + "»";
    if (hp > input.budget) return "Самый дешёвый бой с недостающими вещами — " + title + ". Нужно хотя бы " + formatNumber(hp) + " урона.";
    const source = input.bosses.find(row => row.id === boss.source);
    if (source && boss.required > (source.stock || 0)) {
      const label = map.get(source.id)?.title || map.get(boss.id)?.keySourceBossTitle || "№" + source.id;
      const reason = title + " требует ключи «" + label + "» · есть " + formatNumber(source.stock || 0) + " из " + formatNumber(boss.required) + ". ";
      if (boss.id === source.id) return reason + "На первый бой не хватает ключей.";
      if (!source.limit) return reason + "Проверьте источник ключей на вкладке «Участники» и его дневной лимит.";
      return reason + "Не удаётся собрать их до этого боя в пределах бюджета и лимитов.";
    }
    return "Нет доступных новых вещей в пределах бюджета. Проверьте ключи, выбранных участников и режимы.";
  }

  function readDraft() {
    const raw = $("#boss-damage-budget").value.trim();
    const budget = BossDamagePlan.parseBudget(raw);
    $("#boss-damage-budget").setAttribute("aria-invalid", String(Boolean(raw) && !budget));
    if (!budget) return { error: raw ? "Укажите положительный целый урон, например 250 млн." : "Введите урон, чтобы увидеть план без запуска боёв." };
    const input = buildInput({ budget, combo: $("#boss-damage-combo").checked });
    return input.error ? input : { input, key: JSON.stringify([account(), input]) };
  }

  function median(samples) {
    if (!samples.length) return 0;
    const values = [...samples].sort((a, b) => a - b);
    const middle = Math.floor(values.length / 2);
    return (values[middle] + values[Math.floor((values.length - 1) / 2)]) / 2;
  }

  // A finished fight is evidence about its duration, not about who killed
  // the boss. Keep statistics advisory and out of the optimizer and save key.
  function fightTimes(fights) {
    const byMode = new Map();
    for (const fight of fights || []) {
      if (!fight.completed || fight.surrendered || !fight.startedAt || !fight.finishedAt) continue;
      const duration = Date.parse(fight.finishedAt) - Date.parse(fight.startedAt);
      if (!(duration > 0) || !fight.bossId || !fight.mode) continue;
      const key = fight.bossId + "/" + fight.mode;
      if (!byMode.has(key)) byMode.set(key, []);
      byMode.get(key).push(duration);
    }
    return byMode;
  }

  function comboDurationEstimate() {
    const automation = state.bossDashboard?.automation;
    const activity = automation?.accountId && String(automation.accountId) !== account()
      ? [] : automation?.recentActivity || [];
    const perHit = [];
    const byLength = new Map();
    for (const record of activity) {
      const length = record.item?.hitTypes?.length;
      const elapsed = Number(record.comboElapsedMs);
      // Do not learn speed from truncated sequences or solo finishers.
      if (!length || !record.item.comboMode || record.item.skipCombo || !record.comboRewards?.length
        || !Number.isFinite(elapsed) || elapsed <= 0) continue;
      if (!byLength.has(length)) byLength.set(length, []);
      byLength.get(length).push(elapsed);
      perHit.push(elapsed / length);
    }
    const typicalHit = median(perHit);
    return length => byLength.has(length) ? median(byLength.get(length)) : typicalHit * length;
  }

  const seconds = ms => estimate(Math.max(1, Math.round(ms / 100)) / 10) + " с";

  function timingNote(fight, comboMs) {
    const solo = isSoloBossMode(fight.mode);
    const parts = [formatBossModeLabel(fight.mode), "комбо «" + formatComboModeLabel(fight.comboMode) + "»",
      fight.comboHits + " " + russianPlural(fight.comboHits, "удар", "удара", "ударов")];
    if (!fight.comboEarns) {
      return { text: parts.join(" · "), warning: "Босс может погибнуть от ваших ударов до конца комбо" };
    }
    if (solo) {
      parts.push("без урона друзей");
      return { text: parts.join(" · ") };
    }
    if (comboMs > 0) parts[parts.length - 1] += " ≈ " + seconds(comboMs);
    const times = history?.times.get(fight.bossId + "/" + fight.mode) || [];
    const early = times.filter(ms => ms < comboMs).length;
    if (times.length) {
      parts.push((times.length === 1 ? "прошлый бой " : "медиана боя ") + seconds(median(times)));
    }
    const warning = times.length === 1 ? "Бой короче комбо" : "Короче комбо — " + early + " из " + times.length + " боёв";
    return { text: parts.join(" · "), warning: early ? warning : "" };
  }

  function showTimings() {
    if (!preview || !visible()) return;
    const duration = comboDurationEstimate();
    for (const node of $("#boss-damage-mode-list").querySelectorAll("[data-damage-timing]")) {
      const fight = preview.entries[Number(node.dataset.damageTiming)];
      if (!fight) continue;
      const note = timingNote(fight, duration(fight.comboHits));
      node.innerHTML = escapeHtml(note.text) + (note.warning ? " · <strong>" + escapeHtml(note.warning) + "</strong>" : "");
    }
  }

  async function loadTimings() {
    const owner = account();
    if (history || !owner || !preview?.entries.some(f => f.comboMode && !isSoloBossMode(f.mode))) return;
    const request = { times: new Map() };
    history = request;
    try {
      const data = await apiRequest("GET", "/api/bosses/history?period=weekly&view=damage");
      if (request !== history || owner !== account() || String(data?.accountId) !== owner) return;
      request.times = fightTimes(data.fights);
      showTimings();
    } catch {
      // History is optional. The damage preview must work while it is unavailable.
    }
  }

  function option(value, label, active, disabled = false) {
    return '<option value="' + escapeHtml(value) + '"' + (active === value ? " selected" : "")
      + (disabled ? " disabled" : "") + '>' + escapeHtml(label) + '</option>';
  }

  function modeControls(boss, rule, entries) {
    const id = Number(boss.id);
    const title = escapeHtml(boss.title || "№" + id);
    const available = boss.availableModes || [];
    const battle = [option("auto", "Авто", rule.mode)];
    for (const mode of available) {
      const hp = resolveBossModeHp(boss.baseHp, mode);
      battle.push(option(mode, formatBossModeLabel(mode) + (hp ? " · " + formatBossCompactNumber(hp) + " HP" : ""), rule.mode));
    }
    if (rule.mode !== "auto" && !available.includes(rule.mode)) {
      battle.push(option(rule.mode, formatBossModeLabel(rule.mode) + " · недоступен", rule.mode, true));
    }
    const comboModes = resolveBossComboModes(boss);
    const enabled = $("#boss-damage-combo").checked;
    const ready = comboModes.some(mode => hasBossComboTemplate(id, mode));
    const combo = [option("auto", ready ? "Авто" : "Авто · нет шаблона", rule.combo), option("none", "Не пробивать", rule.combo)];
    for (const mode of new Set([...comboModes, rule.combo])) {
      if (mode === "auto" || mode === "none") continue;
      const length = getBossComboTemplate(id, mode)?.sequence.length;
      const missing = getBossRewardMissingItems(getBossRewardMode(id, "combo", mode)).length;
      const loot = missing > 0 ? " · " + missing + " " + russianPlural(missing, "вещь", "вещи", "вещей") : "";
      const label = formatComboModeLabel(mode) + (length ? " · " + length + " уд." : " · нет шаблона") + loot;
      combo.push(option(mode, label, rule.combo, !length));
    }
    const timing = new Map();
    for (const { fight, index } of entries) {
      if (fight.comboMode) timing.set(fight.mode + "/" + fight.comboMode, index);
    }
    const selected = entries.length ? "×" + entries.length : "вне плана";
    const note = !comboModes.length ? "Комбо нет" : !enabled ? "Отключено" : "";
    return '<div class="boss-damage-rule"><div><strong>' + title + '</strong> <span>' + selected + '</span></div>'
      + '<label><span>Режим боя</span><select data-damage-boss="' + id + '" data-damage-rule="mode" aria-label="Режим боя · ' + title + '">'
      + battle.join("") + '</select></label>'
      + '<label><span>Комбо</span><select data-damage-boss="' + id + '" data-damage-rule="combo" aria-label="Комбо · ' + title + '"'
      + (!enabled || !comboModes.length ? " disabled" : "") + '>'
      + (note ? option("auto", note, "auto") : combo.join("")) + '</select></label>'
      + [...timing.values()].map(index => '<small data-damage-timing="' + index + '"></small>').join("") + '</div>';
  }

  function renderRules() {
    const root = $("#boss-damage-rules");
    const list = $("#boss-damage-mode-list");
    const candidates = getBossAutoQueueCandidates();
    const selected = getBossRunQueueSelectedIds(candidates);
    const eligible = candidates.filter(boss => selected?.has(Number(boss.id))
      && (defaults[boss.id] || resolveBossComboModes(boss).length || custom[boss.id]))
      .sort((a, b) => a.baseHp - b.baseHp || a.id - b.id);
    if (!eligible.length || !account() || String(state.bossDashboard?.selfUserId) !== account()) {
      root.hidden = true;
      lastRules = "";
      list.innerHTML = "";
      return;
    }
    const byBoss = new Map();
    for (const [index, fight] of (preview?.entries || []).entries()) {
      if (!byBoss.has(fight.bossId)) byBoss.set(fight.bossId, []);
      byBoss.get(fight.bossId).push({ fight, index });
    }
    const visibleBosses = eligible.filter(boss => showAll || byBoss.has(Number(boss.id)) || Number(boss.id) === editedBoss);
    const toggle = $("#boss-damage-show-all");
    toggle.hidden = folded || (showAll ? !preview : visibleBosses.length === eligible.length);
    toggle.textContent = showAll ? "Только в плане" : "Показать всех (" + eligible.length + ")";
    toggle.setAttribute("aria-expanded", String(showAll));
    $("#boss-damage-reset").hidden = !Object.keys(custom).length;
    list.hidden = folded || !visibleBosses.length;
    $("#boss-damage-mode-hint").hidden = list.hidden;
    $("#boss-damage-rules-title").setAttribute("aria-expanded", String(!list.hidden));
    const overrides = getBossRunQueueModeOverrides();
    const active = document.activeElement?.dataset;
    const markup = visibleBosses.map(boss =>
      modeControls(boss, ruleFor(boss, overrides), byBoss.get(Number(boss.id)) || [])).join("");
    root.hidden = false;
    if (lastRules !== markup) {
      list.innerHTML = markup;
      lastRules = markup;
      if (active?.damageRule) {
        const selector = '[data-damage-boss="' + Number(active.damageBoss) + '"][data-damage-rule="' + active.damageRule + '"]';
        list.querySelector(selector)?.focus({ preventScroll: true });
      }
    }
    showTimings();
  }

  function saveRules() {
    if (account() && account() === String(state.activeStorageAccountId)) {
      try {
        writeAccountStorage(rulesKey, JSON.stringify(custom));
      } catch {
        // Private browsing may disable storage. Session edits still apply.
      }
    }
    refresh(true);
  }

  function changeRule(event) {
    const { damageBoss, damageRule } = event.target.dataset;
    const id = Number(damageBoss);
    const boss = getBossQueueCandidateMap().get(id);
    if (!boss || !["mode", "combo"].includes(damageRule) || state.bossQueueBuilding
      || !account() || String(state.bossDashboard?.selfUserId) !== account()) return;
    const allowed = damageRule === "mode" ? ["auto", ...boss.availableModes] : ["auto", "none", ...resolveBossComboModes(boss)];
    if (!allowed.includes(event.target.value)) return;
    custom[id] = { ...custom[id], [damageRule]: event.target.value };
    editedBoss = id;
    saveRules();
  }

  function summarize(plan) {
    return "Яд ≈ +" + estimate(plan.totals.poison) + " · Самопал ≈ +" + estimate(plan.totals.gunshot)
      + (plan.totals.knife ? " · Финка ≈ +" + estimate(plan.totals.knife) : "");
  }

  function missingRewards(row) {
    if (!row.score.items) return "";
    const sources = [
      ["За победу", getBossRewardBoss(row.bossId)?.globalDrop],
      ["За бой", getBossRewardMode(row.bossId, "battle", row.mode)],
      ["За комбо", row.comboEarns && getBossRewardMode(row.bossId, "combo", row.comboMode)],
    ];
    const seen = new Set();
    const lines = new Map();
    for (const [source, group] of sources) {
      for (const item of getBossRewardMissingItems(group)) {
        const id = item.type + ":" + item.id;
        if (item.owned || seen.has(id)) continue;
        seen.add(id);
        const name = item.name || item.setName ? getBossRewardItemLabel(item) : "№" + item.id;
        const origin = item.viaBox ? "Из ящика" : source;
        const label = [origin, getBossRewardSetTypeLabel(item.type), name].join(" · ");
        const stats = addBossRewardWeaponBonuses({}, item.combatStatsBonus);
        const bonus = formatBossRewardWeaponBonuses(stats);
        const key = label + "/" + bonus;
        if (!lines.has(key)) lines.set(key, { label, bonus, count: 0, ...stats });
        lines.get(key).count++;
      }
    }
    if (!lines.size) return "";
    const details = [...lines.values()].sort((a, b) => (b.poison || 0) - (a.poison || 0)
      || (b.gunshot || 0) - (a.gunshot || 0) || (b.knife || 0) - (a.knife || 0));
    return '<details class="boss-damage-loot"><summary>Не хватает сейчас · ' + seen.size + '</summary>'
      + details.map(item => '<div><span>' + escapeHtml(item.label) + (item.count > 1 ? ' ×' + item.count : '')
        + '</span><span>' + (item.count > 1 ? 'за штуку ' : '') + escapeHtml(item.bonus) + '</span></div>').join("")
      + '</details>';
  }

  function render(plan) {
    const map = getBossQueueCandidateMap();
    const usedKeys = new Set(plan.entries.map(entry => map.get(entry.bossId))
      .filter(boss => boss?.requiredKeys && !boss.keyBypassed).map(getBossAttackKeyBudgetId));
    const rows = [];
    for (const [index, entry] of plan.entries.entries()) {
      let row = rows.at(-1);
      const key = [entry.bossId, entry.mode, entry.comboMode, Boolean(entry.score.items)].join("/");
      if (row?.key !== key) {
        row = { ...entry, key, count: 0, poison: 0, gunshot: 0, knife: 0, start: index + 1 };
        rows.push(row);
      }
      row.count++;
      for (const stat of ["poison", "gunshot", "knife"]) row[stat] += entry.score[stat];
    }
    const totals = ["poison", "gunshot", "knife"].map(key =>
      '<div><span>' + escapeHtml(BOSS_WEAPON_LABELS[key]) + '</span><strong>≈ +' + estimate(plan.totals[key]) + '</strong></div>');
    const body = rows.map(row => {
      const boss = map.get(row.bossId);
      const combo = row.comboMode ? "комбо «" + formatComboModeLabel(row.comboMode) + "»" : "без комбо";
      const finish = !isSoloBossMode(row.mode) ? "" : row.autoKillSolo === false ? " · добивание вручную" : " · автодобивание";
      const extra = row.extraTattoos ? " · доп. наколки за урон ×" + formatNumber(row.extraTattoos * row.count) : "";
      const benefit = ["poison", "gunshot", "knife"].filter(key => row[key] > 0)
        .map(key => BOSS_WEAPON_LABELS[key] + " +" + estimate(row[key])).join(" · ");
      const earned = usedKeys.has(row.bossId) && row.rewardKeys > 0 ? "Ключи +" + formatNumber(row.rewardKeys * row.count) : "";
      const reason = [benefit || (row.score.items ? "Для коллекции" : ""), earned].filter(Boolean).join(" · ");
      const keyCost = boss?.requiredKeys && !boss.keyBypassed
        ? " · ключи «" + (map.get(Number(boss.keySourceBossId))?.title || "№" + boss.keySourceBossId) + "» ×" + formatNumber(boss.requiredKeys * row.count) : "";
      const number = row.count === 1 ? row.start : row.start + "–" + (row.start + row.count - 1);
      const cost = formatNumber(row.hp) + " HP" + (row.count > 1 ? " × " + row.count : "");
      const buffer = row.comboEarns && !isSoloBossMode(row.mode) && row.headroom > 0
        ? '<small>Перед последним ударом без урона друзей останется ≈ ' + formatNumber(row.headroom) + ' HP</small>' : "";
      return '<li><span>' + number + '</span><div><strong>' + escapeHtml(boss?.title || "#" + row.bossId)
        + (row.count > 1 ? " ×" + row.count : "") + '</strong><small>' + escapeHtml(formatBossModeLabel(row.mode) + " · " + combo + finish + keyCost + extra)
        + '</small></div><div class="boss-damage-cost"><strong>' + cost + '</strong><small>'
        + escapeHtml(reason) + '</small></div>' + buffer + missingRewards(row) + '</li>';
    });
    const target = $("#boss-damage-preview");
    const warning = state.bossDashboard?.rewards?.outdated ? '<p class="inline-note">Часть данных коллекции из кэша. Перед заменой перепроверим их.</p>' : "";
    const interrupted = plan.entries.some(entry => entry.comboMode && !entry.comboEarns);
    const manualSolo = new Set(rows.filter(row => isSoloBossMode(row.mode) && row.autoKillSolo === false)
      .map(row => map.get(row.bossId)?.title || "№" + row.bossId));
    const summary = $("#boss-damage-estimate");
    summary.innerHTML = '<div class="boss-damage-totals">' + totals.join("") + '</div>'
      + '<p class="inline-note">Оценка при выпадении вещей. Реальная прибавка зависит от наград.</p>'
      + (manualSolo.size ? '<p class="inline-note"><strong>Без автодобивания — ' + escapeHtml([...manualSolo].join(", "))
        + '.</strong> Если у босса останутся HP, бой нужно закончить вручную.</p>' : "")
      + warning + (interrupted ? '<p class="inline-note">В части боёв HP может закончиться до последнего удара комбо. Их комбо-награды не учтены.</p>' : "");
    summary.hidden = false;
    target.innerHTML = '<div class="boss-damage-list-head"><strong>Порядок боёв</strong><span>HP за бой · бонусы за строку</span></div>'
      + '<ol class="boss-damage-list">' + body.join("") + '</ol>';
    target.hidden = false;
    $("#boss-damage-status").textContent = "В плане " + formatNumber(plan.spent) + " из " + formatNumber(plan.budget) + " HP · остаток " + formatNumber(plan.remaining);
    $("#boss-damage-count").textContent = "Боёв " + formatNumber(plan.entries.length) + " · " + formatBossCompactNumber(plan.spent) + " HP";
    $("#boss-damage-apply").disabled = false;
    renderRules();
    void loadTimings();
  }

  function clear(message = "") {
    clearTimeout(timer);
    worker?.terminate();
    worker = null;
    signature = "";
    preview = null;
    $("#boss-damage-estimate").hidden = true;
    $("#boss-damage-estimate").innerHTML = "";
    $("#boss-damage-preview").hidden = true;
    $("#boss-damage-preview").innerHTML = "";
    $("#boss-damage-status").textContent = message;
    $("#boss-damage-count").textContent = "";
    $("#boss-damage-apply").disabled = true;
  }

  function refresh(rulesChanged = false) {
    if (!visible() || state.bossQueueBuilding) return;
    const draft = readDraft();
    $("#boss-damage-reload").hidden = !draft.reload;
    if (draft.error) {
      clear(draft.error);
      renderRules();
      return;
    }
    if (draft.key === signature) {
      if (rulesChanged === true) renderRules();
      return;
    }
    clear("Сравниваем режимы, награды и цепочки ключей…");
    signature = draft.key;
    timer = setTimeout(() => {
      function finish(plan) {
        if (draft.key !== signature || !visible()) return;
        worker?.terminate();
        worker = null;
        if (!plan?.entries.length) {
          clear(emptyReason(draft.input));
          signature = draft.key;
          renderRules();
          return;
        }
        preview = plan;
        render(plan);
      }
      function failed() {
        if (draft.key === signature) {
          clear("Не удалось рассчитать план. Проверьте данные боссов и повторите подбор.");
          renderRules();
        }
      }
      try {
        if (typeof Worker === "undefined") return finish(BossDamagePlan.buildPlan(draft.input));
        worker = new Worker("/boss-damage-plan.js?v=1.5.0");
        worker.onmessage = event => finish(event.data);
        worker.onerror = failed;
        worker.postMessage(draft.input);
      } catch {
        failed();
      }
    }, 180);
  }

  function queueEntries(plan) {
    const map = getBossQueueCandidateMap();
    return plan.entries.map(({ bossId, mode, comboMode, autoKillSolo }) => withBossRunQueueHitTypes({
      bossId, mode, comboMode, autoKillSolo, skipCombo: !comboMode, origin: "auto",
      label: ("#" + bossId + " " + (map.get(bossId)?.title || "")).trim(),
    }));
  }

  async function apply() {
    if (state.bossQueueBuilding || !visible() || !preview) return;
    const plan = preview;
    const owner = account();
    const revision = state.bossRunQueueServerRevision;
    const autoStart = state.bossAuto.autoStartNext;
    const current = () => visible() && preview === plan && owner === account()
      && state.bossRunQueueServerRevision === revision && state.bossAuto.autoStartNext === autoStart
      && readDraft().key === signature;
    let message = "Данные изменились. Проверьте обновлённый план.";
    $("#boss-damage-panel").inert = true;
    setBossQueueBuildStatus(true, "Проверяем коллекцию, лимиты и ключи…");
    try {
      const dashboard = await handleBossDashboard({ silent: true, showStatus: false, syncQueue: true, refreshCombos: true });
      if (!dashboard || dashboard.rewards?.pending || dashboard.rewards?.unavailable || dashboard.rewards?.outdated) {
        message = "Не удалось обновить коллекцию. Очередь не заменена.";
        return;
      }
      if (!current()) return;
      const queue = queueEntries(plan);
      if (!await confirmBossRunQueueSoloWarning(queue)) {
        message = "Замена очереди отменена.";
        return;
      }
      if (!current()) return;
      setBossQueueBuildStatus(true, "Сохраняем очередь…");
      // Wait for the server's revision check before replacing the local queue.
      const saved = await syncBossAutomationState({
        queue, queueBaseRevision: revision, expectedAccountId: owner,
      }, { silent: true, includeQueue: false });
      if (saved?.queueUpdate?.accepted !== true || owner !== account()) return;
      if (state.bossAuto.autoStartNext) scheduleBossStartUiSync();
      message = "Очередь по урону · " + formatNumber(queue.length) + " " + russianPlural(queue.length, "бой", "боя", "боёв") + " · " + formatNumber(plan.spent)
        + " HP · остаток " + formatNumber(plan.remaining) + " · " + summarize(plan);
      appendLog("Подбор по урону", message);
      $("#boss-queue-auto-dialog").close();
    } catch (error) {
      message = "Не удалось сохранить очередь. Проверьте состояние боссов и журнал.";
      appendDiagnosticError("bosses", error);
    } finally {
      $("#boss-damage-panel").inert = false;
      setBossQueueBuildStatus(false, message);
      refresh();
    }
  }

  function select(active) {
    $("#boss-auto-plan-count").hidden = active;
    $("#boss-damage-count").hidden = !active;
    $("#boss-run-auto-build").hidden = active;
    $("#boss-damage-apply").hidden = !active;
    if (!active) return clear();
    $("#boss-damage-budget").focus();
    refresh();
  }

  function reset() {
    clear();
    custom = {};
    editedBoss = null;
    showAll = false;
    folded = false;
    lastRules = "";
    history = null;
    try {
      const stored = JSON.parse(readAccountStorage(rulesKey) || "{}");
      for (const [id, rule] of Object.entries(stored)) {
        if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) || !rule) continue;
        if (rule.mode === "auto" || (typeof rule.mode === "string" && Object.hasOwn(BOSS_MODE_LABELS, rule.mode))) {
          custom[id] = { mode: rule.mode };
        }
        if (rule.combo === "auto" || rule.combo === "none" || BOSS_COMBO_MODE_ORDER.includes(rule.combo)) {
          custom[id] = { ...custom[id], combo: rule.combo };
        }
      }
    } catch { /* Start with the presets if local settings are unavailable. */ }
    $("#boss-damage-budget").value = "";
    $("#boss-damage-combo").checked = true;
    $("#boss-damage-mode-list").innerHTML = "";
    $("#boss-damage-rules").hidden = true;
  }

  function bind() {
    $("#boss-damage-budget").addEventListener("input", refresh);
    $("#boss-damage-mode-list").addEventListener("change", changeRule);
    $("#boss-damage-rules-title").addEventListener("click", () => {
      folded = !$("#boss-damage-mode-list").hidden;
      if (!folded && !lastRules) showAll = true;
      renderRules();
    });
    $("#boss-damage-show-all").addEventListener("click", () => {
      showAll = !showAll;
      folded = false;
      editedBoss = null;
      renderRules();
    });
    $("#boss-damage-reset").addEventListener("click", () => {
      custom = {};
      editedBoss = null;
      saveRules();
    });
    $("#boss-damage-combo").addEventListener("change", () => refresh(true));
    $("#boss-damage-apply").addEventListener("click", apply);
    $("#boss-damage-reload").addEventListener("click", async event => {
      const button = event.currentTarget;
      button.disabled = true;
      $("#boss-damage-status").textContent = "Обновляем каталог и коллекцию…";
      try {
        await handleBossDashboard({ silent: true, showStatus: false, syncQueue: true, refreshCombos: true });
      } finally {
        button.disabled = false;
        refresh();
      }
    });
    $("#boss-queue-auto-dialog").addEventListener("close", () => {
      history = null;
      editedBoss = null;
      showAll = false;
      folded = false;
      clear();
    });
  }

  return { bind, select, reset, refresh, buildInput, queueEntries };
})();
