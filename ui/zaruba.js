// The server decides what can be done. The browser can only close an elapsed
// round while waiting for the next snapshot, never unlock an action by itself.
const ZarubaView = (() => {
  function roundAt(payload, now = Date.now()) {
    const round = payload?.round || {};
    return round.active && round.endTime && now >= round.endTime
      ? { ...round, active: false, expired: true }
      : round;
  }

  function clockLabel(ms) {
    const seconds = Math.max(0, Math.ceil(ms / 1000));
    const pad = number => String(number).padStart(2, "0");
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(pad).join(":");
  }

  function rewardLine(reward) {
    const items = [["signetReward", "печаток"], ["oreEarned", "руды"], ["xpReward", "опыта"]];
    return items.filter(([key]) => reward?.[key] != null && Number.isFinite(Number(reward[key])))
      .map(([key, name]) => `+${formatNumber(reward[key])} ${name}`).join(" · ");
  }

  function heading(payload, round, modes) {
    if (round.claimReady) {
      return payload.active?.finishedFail || payload.pendingReward?.success === false
        ? "Время вышло" : "Заруба завершена";
    }
    if (round.expired) return "Время вышло";
    if (!round.active) return "Активной Зарубы нет";
    const mode = modes.find(item => String(item.id) === String(payload.active?.mode));
    return mode ? `${mode.name} режим` : "Текущая Заруба";
  }

  function roundInfo(payload, round, spending) {
    const summary = [];
    const skipped = payload.tasks?.filter(task => task.status === 2).length || 0;
    if (round.total) summary.push(`<strong>${skipped ? "Закрыто" : "Выполнено"} ${round.done} из ${round.total}${skipped ? " · пропущено " + skipped : ""}</strong>`);
    if (round.active && round.endTime) {
      summary.push(`<span class="zaruba-countdown" title="До ${escapeHtml(formatDate(new Date(round.endTime)))}">Осталось <b id="zaruba-countdown">${clockLabel(round.endTime - Date.now())}</b></span>`);
    }
    if (payload.active) summary.push(`<span class="zaruba-cost">Потрачено / резерв ${spending}</span>`);
    const detail = [];
    if (round.claimReady) {
      const reward = rewardLine(payload.pendingReward);
      if (reward) detail.push(reward);
      if (!round.canClaim) detail.push("Бесплатное получение не подтверждено. Проверьте награду в игре.");
      else if (!reward) detail.push("Заберите награду, чтобы перейти к следующей Зарубе.");
    } else if (round.expired) {
      detail.push("Ждём результата от игры. Задания приостановлены.");
    } else if (round.active && !round.total) {
      detail.push("Ждём список заданий от игры. Очередь сохранена.");
    }
    return (summary.length ? `<div class="zaruba-active-heading">${summary.join("")}</div>` : "")
      + (round.active && round.total ? `<progress class="zaruba-progress" aria-label="Общий прогресс с учётом частичного выполнения" max="100" value="${round.percent}"></progress>` : "")
      + detail.map(text => `<span class="zaruba-round-info">${escapeHtml(text)}</span>`).join("");
  }

  function modeLimit(mode) {
    if (!mode.unlocked) return mode.lockReason || "Режим закрыт";
    if (mode.exhausted) return "Попытки на сегодня закончились";
    if (mode.remaining == null) return "Без лимита";
    const maximum = mode.max > 0 ? ` из ${formatNumber(mode.max)}` : "";
    return `Осталось ${formatNumber(mode.remaining)}${maximum}`;
  }

  function modesHtml(modes, selectedMode, busy) {
    return modes.map(mode => {
      const selected = String(mode.id) === String(selectedMode);
      const unavailable = !mode.unlocked || mode.exhausted;
      const reward = mode.reward == null ? "" : `<span class="zaruba-signet">+${formatNumber(mode.reward)} печаток</span>`;
      return `<button type="button" class="zaruba-mode-card${unavailable ? " is-locked" : ""}${selected ? " is-selected" : ""}"
         data-zaruba-mode="${escapeHtml(mode.id)}" aria-pressed="${selected}" ${busy || unavailable ? "disabled" : ""}>
        <span class="zaruba-mode-head">
          <img class="zaruba-mode-icon" src="${escapeHtml(zarubaModeIconUrl(mode))}" alt="" loading="lazy" onerror="this.hidden=true">
          <strong>${escapeHtml(mode.name)}</strong>
          ${selected ? '<span aria-hidden="true" class="zaruba-mode-check">✓</span>' : ""}
        </span>
        ${reward}
        <small>${escapeHtml(modeLimit(mode))}</small>
      </button>`;
    }).join("") || '<p class="inline-note">Игра не вернула список режимов.</p>';
  }

  function modeHint(mode, hasSaved, enabled) {
    const info = enabled ? "Автозапуск использует выбранный режим." : "Нажмите на режим для следующей Зарубы.";
    if (!mode && hasSaved) return "Сохранённый режим недоступен. Выберите другой.";
    if (!mode) return "Выберите доступный режим.";
    if (mode.exhausted || !mode.unlocked) return `${mode.name} · ${modeLimit(mode)}. Выберите другой режим.`;
    return info;
  }

  function bossRewardNotice(tasks, round) {
    if (!round.active) return "";
    const reward = tasks.find(task => !task.completed && task.execution?.bossReward)?.execution.bossReward;
    if (!reward) return "";
    const name = reward.title || (reward.bossId ? "Босс № " + reward.bossId : "");
    const label = reward.ready ? "Осталась награда за бой" : "Игра начисляет награду за бой";
    const description = [label, name, reward.count > 1 && "Всего " + formatNumber(reward.count)].filter(Boolean).join(" · ");
    const link = JSON.stringify({ tab: "bosses", mode: "reward" });
    return `<div class="zaruba-battle-reward">
      <span>${escapeHtml(description)}</span>
      <button type="button" class="text-button objective-link" data-objective-link="${escapeHtml(link)}"
        title="Открыть панель боя без получения награды">${reward.ready ? "К награде за бой" : "Проверить бой"} ↗</button>
    </div>`;
  }

  function taskView(task, knowledge, queue, previewQueue = null) {
    const execution = task.execution || {};
    const kind = knowledge.kind || task.kind;
    const queued = Boolean(kind === "boss" && task.taskId && queue.some(item =>
      String(item.serverTaskId || "") === String(task.taskId) && Number(item.bossId) === Number(task.targetId)));
    const battle = kind === "boss" && execution.currentBoss;
    const inBattle = Boolean(battle && Number(battle.id) === Number(task.targetId));
    const waiting = battle && !inBattle
      ? `Сейчас идёт бой · ${battle.title || "босс № " + battle.id}. Цель доступна после него.`
      : "";
    const plan = !knowledge.known ? "Новое задание. Выполните его в игре."
      : execution.strategy === "observe" && knowledge.actionLabel ? knowledge.actionLabel
      : execution.label || "";
    const eligible = Boolean(kind === "boss" && task.taskId && Number(task.targetId) > 0
      && execution.queueable !== false && !inBattle && !task.skipPending && !task.completed);
    const preview = eligible && previewQueue ? previewQueue(task, queue) : null;
    const status = preview?.blocked ? "blocked" : ObjectiveTools.taskStatus(task, knowledge);
    const queueAllowed = eligible && (!queued || preview?.keyFights > 0);
    return { kind, queued, inBattle, waiting, status, plan, queueAllowed, preview };
  }

  function stepDetails(execution) {
    const parts = [];
    const { strategy, steps, energy, points, profitRespect } = execution;
    if (steps > 0 && strategy !== "prison_minimum") parts.push(`${formatNumber(steps)} шаг.`);
    if (energy > 0 && !["prison_minimum", "master_minimum"].includes(strategy)) {
      parts.push(`${formatNumber(energy)} энергии`);
    }
    if (points > 0) parts.push(`+${formatNumber(points)} к цели`);
    if (profitRespect > 0 && !["collect_profit_first", "wait_profit"].includes(strategy)) {
      parts.push(`прибыль +${formatNumber(profitRespect)}`);
    }
    return parts;
  }

  function taskHtml(task, knowledge, view, round, payload, busy) {
    const { kind, queued, inBattle, waiting, status, plan, queueAllowed } = view;
    const actionable = round.active && !task.completed;
    const execution = task.execution || {};
    const image = knowledge.imageUrl || (kind === "boss" && Number(task.targetId) > 0
      ? `/assets/bosses/${Number(task.targetId)}.webp` : "");
    const current = Number(task.currentAmount) || 0;
    const target = Number(task.requiredAmount) || 0;
    const fraction = target > 0 ? `${formatNumber(current)} / ${formatNumber(target)}` : "";
    const planParts = stepDetails(execution);
    const notes = [];
    if (task.skipPending) notes.push("Пропуск отправлен. Ждём подтверждения от игры.");
    if (waiting) notes.push(waiting);
    if (queued) notes.push("Уже в очереди боссов.");
    if (inBattle) notes.push("Сейчас в бою с этой целью.");
    const obstacle = view.preview?.blocked && (view.preview.hint || "По текущему каталогу цепочка ключей недоступна.");
    if (view.preview?.keyFights) notes.push("Дополнительных боёв за ключи · " + formatNumber(view.preview.keyFights));
    if (kind === "boss" && task.objective === "kill" && target - current > 1) {
      notes.push("Осталось побед · " + formatNumber(target - current) + ". За раз в очередь ставится один бой с целью.");
    }
    if (payload.automation?.enabled && task.automationPolicy?.allowed === false && !queued && !inBattle) {
      const reason = task.automationPolicy.reason;
      if (reason && reason !== plan) notes.push(reason);
    }
    const actions = [];
    if (actionable && !task.skipPending) {
      if (kind !== "boss" || inBattle || queued || !queueAllowed) {
        const link = inBattle || queued
          ? `<button type="button" class="text-button objective-link" data-objective-link="${escapeHtml(JSON.stringify({ tab: "bosses", mode: inBattle ? "battle" : "queue" }))}">${inBattle ? "К бою" : "К очереди"} ↗</button>`
          : renderObjectiveLink(task, knowledge);
        if (link) actions.push(link);
      }
      if (queueAllowed) {
        const label = queued ? "Добавить бои за ключи"
          : view.preview?.blocked ? "Пересчитать и добавить"
            : view.preview?.keyFights === 0 ? "В очередь" : "В очередь с ключами";
        actions.push(`<button class="action-button action-button-mini" type="button" data-zaruba-boss-queue-task="${escapeHtml(task.taskId)}"
          title="Добавить только недостающие бои после вашей очереди" ${busy ? "disabled" : ""}>${label}</button>`);
      }
      if (ObjectiveTools.canSkip(task, payload.active)) {
        actions.push(`<button class="text-button zaruba-skip" type="button" data-zaruba-skip="${escapeHtml(task.taskId)}" ${busy ? "disabled" : ""}>Пропустить · ${formatNumber(task.skipCostSoap)} мыла</button>`);
      }
    }
    const label = task.status === 2 ? "Пропущено" : task.completed ? "Готово" : !round.active ? "Не завершено"
      : !knowledge.known ? "Новое" : zarubaTaskKindLabel(kind);
    return `<article class="zaruba-task-row${task.completed ? " is-completed" : ""}" data-task-status="${status}">
      <div class="zaruba-task-main">
        ${image ? `<div class="zaruba-task-icon"><img src="${escapeHtml(image)}" alt="" loading="lazy" onerror="this.parentElement.hidden=true"></div>` : ""}
        <div class="zaruba-task-copy">
          <div class="zaruba-task-meta"><span>${escapeHtml(label)}</span>${fraction ? `<b>${fraction}</b>` : ""}</div>
          <strong>${escapeHtml(task.label)}</strong>
          ${target && actionable ? `<progress class="zaruba-progress" max="${target}" value="${Math.min(current, target)}" aria-label="${fraction}"></progress>` : ""}
        </div>
      </div>
      ${actionable ? `<div class="zaruba-plan">
        ${obstacle ? `<span class="zaruba-plan-label">${escapeHtml(obstacle)}</span>` : ""}
        ${plan ? `<span class="${obstacle ? "" : "zaruba-plan-label"}">${escapeHtml(plan)}</span>` : ""}
        ${planParts.length ? `<small>${escapeHtml(planParts.join(" · "))}</small>` : ""}
        ${notes.map(text => `<small>${escapeHtml(text)}</small>`).join("")}
      </div>` : ""}
      ${actions.length ? `<div class="zaruba-task-actions">${actions.join("")}</div>` : ""}
    </article>`;
  }

  function renderTasks(payload, round, tasks, queue, busy, previewQueue) {
    const toolbar = $("#zaruba-filter");
    const list = $("#zaruba-task");
    const runKey = String(payload.selfUserId || "") + ":" + String(payload.runKey || "");
    if (toolbar.dataset.runKey !== runKey) {
      toolbar.dataset.runKey = runKey;
      for (const button of toolbar.querySelectorAll("[data-status]")) {
        button.setAttribute("aria-pressed", String(button.dataset.status === (round.active ? "open" : "all")));
      }
      $("#zaruba-boss-queue-status").textContent = "";
    }
    const rows = tasks.map(task => {
      const knowledge = resolveZarubaTaskUiKnowledge(task);
      const view = taskView(task, knowledge, queue, round.active ? previewQueue : null);
      return { view, task, knowledge };
    }).sort((a, b) => Number(a.task.completed) - Number(b.task.completed));
    const targets = rows.filter(row => row.view.queueAllowed);
    const bulk = round.active && targets.length > 1
      ? `<div class="zaruba-task-queue-toolbar">
        <span>Цели и нужные ключи добавятся в конец очереди.</span>
        <button class="action-button action-button-mini" type="button" data-zaruba-boss-queue-all ${busy ? "disabled" : ""}>Добавить боссов · ${targets.length}</button>
      </div>` : "";
    const html = bossRewardNotice(tasks, round) + bulk
      + rows.map(({ task, knowledge, view }) => taskHtml(task, knowledge, view, round, payload, busy)).join("");
    // Retain keyboard focus, image state and the selected filter on polling.
    if (list._lastHtml !== html) {
      list.innerHTML = html;
      list._lastHtml = html;
    }
    syncObjectiveFilter("#zaruba-filter", "#zaruba-task");
    toolbar.hidden = !round.active || !rows.length;
    if (!round.active) {
      for (const item of list.querySelectorAll("[data-task-status]")) item.hidden = false;
    }
    toolbar.querySelector('[data-status="blocked"]').hidden = !rows.some(row => row.view.status === "blocked");
    list.hidden = !rows.length;
  }

  function automationSummary(automation) {
    const labels = [
      ["claimRewards", "награды"], ["directTasks", "прямые действия"], ["queuePrisons", "зоны"],
      ["queueMasters", "мастера"], ["queueBosses", "боссы"], ["playKatala", "Катала"],
      ["playWheel", "Колесо"], ["playSlots", "Фартовый"],
    ].filter(([key]) => automation[key]).map(([, label]) => label);
    const limit = automation.rublesDailyLimit;
    const budget = limit == null ? "Без лимита рублей" : Number(limit) === 0
      ? "Без трат рублей"
      : `Лимит в сутки · ${formatNumber(automation.rublesCommitted || 0)} / ${formatNumber(limit)} ₽`;
    return `${budget} · ${labels.join(", ") || "задания не выбраны"}`;
  }

  function startHint(automation, mode, progress) {
    if (!automation.enabled) return automation.autoStart ? "Запуск при включении автоматики." : "";
    if (!automation.autoStart) return "Следующий запуск вручную.";
    if (automation.maxLevel != null && Number(progress?.level) >= Number(automation.maxLevel)) {
      return `Достигнут заданный уровень ${formatNumber(automation.maxLevel)}. Новых запусков не будет.`;
    }
    if (!mode || !automation.selectedMode) return "Сначала выберите режим.";
    if (mode.exhausted || !mode.unlocked) return modeLimit(mode);
    if (!automation.claimRewards) return `Режим «${mode.name}» после ручного получения награды.`;
    return `Выбран режим «${mode.name}».`;
  }

  return { roundAt, clockLabel, rewardLine, heading, roundInfo, modeLimit, modesHtml, modeHint, taskView,
    renderTasks, automationSummary, startHint, bossRewardNotice, stepDetails };
})();
if (typeof module !== "undefined" && module.exports) module.exports = ZarubaView;
