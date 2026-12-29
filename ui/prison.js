// Estimate a single walk without assuming a paid refill or a pending gift.
// Natural recovery continues during actions. Count each unit once.
const PrisonView = (() => {
  function estimateTime(energy, missing, remainingSteps, intervalSeconds, actionIntervalMs) {
    if (energy == null || !Number.isFinite(energy)) return null;
    const stepsMs = Math.max(0, remainingSteps - 1) * actionIntervalMs;
    const deficit = Math.max(0, missing - energy);
    if (!deficit) return stepsMs;
    if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) return null;
    return Math.max(stepsMs, deficit * intervalSeconds * 1000);
  }

  function progressHint(economy, energyRemaining, now) {
    const needed = now == null ? 0 : Math.max(0, energyRemaining - now);
    if (needed <= 0) return now == null ? "Остаток энергии неизвестен" : "Хватает энергии на ходку";
    const seconds = Number(economy?.energyRestoreIntervalSeconds);
    const rate = seconds > 0 ? ` · +1 каждые ${seconds % 60 === 0 ? (seconds / 60) + " мин" : seconds + " с"}` : "";
    return `Не хватает ${formatNumber(needed)} энергии${rate}. Без покупок и подогрева.`;
  }

  function price(economy, source) {
    if (!economy || economy.stale) return null;
    const cost = source === "soap" ? economy.energySoapRefillCost : economy.energyChefirRefillCost;
    return Number.isSafeInteger(cost) && cost > 0 ? cost : null;
  }

  function refillLabel(source, cost) {
    if (!cost) return "цена неизвестна";
    return source === "soap" ? `${formatNumber(cost)} мыла` : `${formatNumber(cost)} чифир${cost === 1 ? "" : "а"}`;
  }

  function updateRefillInfo(automation, economy) {
    const saved = automation?.energyPolicy || {};
    const lines = [];
    for (const source of ["chefir", "soap"]) {
      const cost = price(economy, source);
      const label = $(`#prison-${source}-cost`);
      if (label) label.textContent = refillLabel(source, cost);
      const used = saved[source + "SpentToday"] || 0;
      const limit = saved[source + "DailyLimit"] || 0;
      const allowed = source === "soap" ? saved.allowSoap : saved.allowChefir;
      const text = $(`#prison-${source}-used`);
      if (text) text.textContent = `Сегодня ${formatNumber(used)} из ${formatNumber(limit)}`;
      if (allowed && (!cost || cost !== saved[source + "CostConfirmed"])) {
        lines.push(`${source === "soap" ? "Мыло" : "Чифир"} · проверьте цену и сохраните настройки.`);
      }
    }
    const note = $("#prison-refill-note");
    note.hidden = !lines.length;
    note.textContent = lines.join(" ");
  }

  function applyStepProgress(state, action) {
    const progress = action?.progress;
    if (action?.type !== "run" || !progress || !state.prisonDashboard) return null;
    const { currentCheckpointIndex, clicksInCheckpoint, runs } = progress;
    if (![currentCheckpointIndex, clicksInCheckpoint, runs].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
    const isMaster = action.targetType === "master";
    const items = isMaster ? state.prisonDashboard.masters : state.prisonDashboard.prisons;
    const item = items?.find(zone => Number(zone.id) === action.targetId);
    if (!item) return null;
    let updated = false;
    const merge = (run, checkpoints) => {
      if (!run || !checkpoints?.length || currentCheckpointIndex > checkpoints.length) return;
      const activeCheckpoint = checkpoints[currentCheckpointIndex] || null;
      Object.assign(run, {
        runs, currentCheckpointIndex, clicksInCheckpoint, currentCheckpointNumber: currentCheckpointIndex + 1,
        activeCheckpoint, remainingClicks: Math.max(0, (activeCheckpoint?.clicksRequired || 0) - clicksInCheckpoint),
      });
      if (!isMaster) run.completed = !activeCheckpoint;
      updated = true;
    };
    if (isMaster) {
      merge(item.training, item.training?.checkpoints);
    } else {
      const mode = action.isDay === false ? "night" : "day";
      const detail = state.prisonDetail;
      if (Number(detail?.prisonId) === action.targetId) merge(detail.view?.[mode], detail.view?.checkpoints?.[mode]);
      const cost = state.prisonCosts?.prisons?.find(row => Number(row.prisonId) === action.targetId)?.[mode];
      merge(cost?.run, cost?.checkpoints);
    }
    return updated ? item : null;
  }

  function queueStatus(automation) {
    if (!automation.enabled) return automation.autoCollectProfit || automation.usePodogrev
      ? "Ходки выключены · сбор по условиям Зарубы" : "Автоматика выключена";
    if (!automation.queue?.length) return "Ожидает добавления целей";
    return `Автопроход · целей ${formatNumber(automation.queue.length)}`;
  }

  function actionMessage(action) {
    if (!action) return "";
    const messages = {
      not_enough_energy: `Для шага нужно ${formatNumber(action.requiredEnergy)} энергии. Есть ${formatNumber(action.energy)}.`,
      master_locked: "Мастер пока недоступен. Выберите другую цель или измените порядок.",
      master_items_required: action.missingCost ? `Для мастера нужны вещи на ${formatCurrencyAmounts(action.missingCost)}.` : "Для мастера нужны вещи.",
      training_unavailable: "Тренировка сейчас недоступна.",
      collection_catalog_empty: "Игра не вернула список вещей. Цель остаётся в очереди.",
      monthly_state_unavailable: "Ждём подтверждения прогресса делюги.",
      zaruba_state_unavailable: "Ждём подтверждения прогресса Зарубы.",
      zaruba_master_exhausted: "Мастер пока недоступен для этой Зарубы.",
      zaruba_master_plan_unavailable: "Не удалось рассчитать шаги у мастера для Зарубы.",
      zaruba_prison_plan_unavailable: "Не удалось рассчитать шаги в зоне для Зарубы.",
      queue_empty: "План ходок пуст.",
      target_automation_disabled: "Автопроход выключен. Проверены только условия сбора.",
    };
    return messages[action.reason] || (action.type === "wait" ? "Ожидание доступного шага" : "");
  }

  function summarizeMaintenance(result) {
    const parts = [];
    const profit = result?.maintenance?.profit;
    if (profit?.collected) parts.push("Общак собран");
    else if (profit?.canCollect && profit.zaruba?.canCollect === false) {
      parts.push(profit.reason === "zaruba_reward_ready" ? "Сначала заберите награду Зарубы"
        : profit.reason === "zaruba_state_unavailable" ? "Статус Зарубы неизвестен"
        : "Общак готов. Нужна активная Заруба");
    }
    if (result?.maintenance?.podogrev?.collected) parts.push("Подогрев получен");
    return parts.join(" · ");
  }

  return { estimateTime, progressHint, price, refillLabel, updateRefillInfo, applyStepProgress, queueStatus, actionMessage, summarizeMaintenance };
})();
if (typeof module !== "undefined" && module.exports) module.exports = PrisonView;

const PrisonParts = (() => {
  const title = { mobile: "Мобила", escape: "Побег" };
  let data = null;
  let generation = 0;
  let pending = false;

  function message(text = "", failed = false) {
    const node = $("#prison-parts-message");
    node.hidden = !text;
    node.classList.toggle("is-error", failed);
    node.textContent = text;
  }

  function reset() {
    generation++;
    pending = false;
    data = null;
    $("#prison-parts").open = false;
    $("#prison-parts-count").textContent = "Детали за ходки";
    $("#prison-parts-list").replaceChildren();
    busy(false);
    message();
  }

  function summary(group) {
    return group?.done ? "готово" : group ? `${group.count} из ${group.parts.length}` : "нет данных";
  }

  function priceText(price) {
    return price.currency === "soap" ? `${formatNumber(price.amount)} мыла` : "1 папиросу";
  }

  function renderGroup(kind) {
    const group = data?.[kind];
    const head = `<h3>${title[kind]} ${group && !group.done ? `<span>${summary(group)}</span>` : ""}</h3>`;
    if (!group || group.done) return `<section>${head}<p class="muted-copy">${!group
      ? "Не удалось получить детали" : kind === "mobile" ? "Мобила собрана" : "Побег подготовлен"}</p></section>`;
    const mode = kind === "mobile" ? "День" : "Ночь";
    const list = group.parts.map(({ prisonId, runs, received }) => {
      const zone = state.prisonDashboard?.prisons?.find(zone => Number(zone.id) === prisonId);
      const name = escapeHtml(zone?.name || `Зона №${prisonId}`);
      if (received) return `<li class="is-collected"><span>${name}</span><b>✓ Есть</b></li>`;
      const available = !!zone && zone.isUnlocked !== false;
      const text = available ? `${mode} · ${runs} ↗` : "Закрыто";
      return `<li><button type="button" class="prison-part-goal" data-part-group="${kind}" data-part-zone="${prisonId}"
        ${available ? "" : "disabled"} title="${mode} · нужно ходок в зоне — ${runs}">
        <span>${name}</span><b>${text}</b></button></li>`;
    }).join("");
    const button = group.price ? `<button type="button" class="action-button action-button-ghost" data-assemble="${kind}">
      ${group.price.currency === "soap" ? "Собрать досрочно" : "Собрать"} за ${priceText(group.price)}</button>` : "";
    const caption = group.count < group.parts.length
      ? `<p class="muted-copy">${mode} · указано нужное число ходок за всё время. С полным комплектом сборка стоит 1 папиросу.</p>`
      : "";
    return `<section>${head}<ul>${list}</ul>${caption}${button}</section>`;
  }

  function render() {
    if (!data) return;
    $("#prison-parts-count").textContent = `Мобила · ${summary(data.mobile)}   Побег · ${summary(data.escape)}`;
    $("#prison-parts-list").innerHTML = renderGroup("mobile") + renderGroup("escape");
  }

  function busy(value) {
    pending = value;
    $("#prison-parts-refresh").disabled = value;
    $("#prison-parts-list").inert = value;
    $("#prison-parts-list").setAttribute("aria-busy", String(value));
  }

  async function refresh() {
    if (!$("#prison-parts").open || pending) return;
    const account = state.activeStorageAccountId;
    const request = ++generation;
    busy(true);
    message("Проверяю детали…");
    try {
      const result = await apiRequest("GET", "/api/prison/parts");
      if (request !== generation || account !== state.activeStorageAccountId) return;
      if (!account || String(result.selfUserId) !== String(account)) throw new Error("Сменился аккаунт.");
      data = result;
      render();
      const partial = !result.mobile || !result.escape;
      message(partial ? "Часть данных недоступна. Обновите детали." : "", partial);
    } catch (error) {
      if (request !== generation) return;
      data = null;
      $("#prison-parts-list").replaceChildren();
      $("#prison-parts-count").textContent = "Нет данных";
      message(error.message || "Не удалось загрузить детали.", true);
    } finally {
      if (request === generation) busy(false);
    }
  }

  async function choose(kind, id) {
    const part = data?.[kind]?.parts?.find(row => row.prisonId === id);
    if (!part || part.received || pending || state.prisonActionPending || state.prisonQueueSaving) return;
    const day = kind === "mobile";
    const account = state.activeStorageAccountId;
    state.prisonFormDirty = true;
    $("#prison-target-type").value = "prison";
    populatePrisonTargetSelect(id);
    $("#prison-mode").value = day ? "day" : "night";
    $("#prison-queue-goal").value = "runs";
    syncPrisonQueueGoalControls();
    $("#prison-queue-runs").value = "";
    const loading = handlePrisonTargetChange();
    $(".prison-control-card").scrollIntoView({ block: "start" });
    $("#prison-select").focus({ preventScroll: true });
    setPrisonActionResult("Проверяю ходки в выбранной зоне…");
    const detail = await loading;
    const target = getPrisonFormTarget();
    if (account !== state.activeStorageAccountId || target.targetType !== "prison" || target.targetId !== id
      || target.isDay !== day || $("#prison-queue-goal").value !== "runs" || $("#prison-queue-runs").value) return;
    const runs = detail?.view?.[day ? "day" : "night"]?.runs;
    if (!Number.isSafeInteger(runs) || runs < 0) {
      setPrisonActionResult("Не удалось проверить ходки. Обновите тюрьмы и повторите выбор.", true);
      return;
    }
    const remaining = Math.max(0, part.runs - runs);
    if (remaining > 0) $("#prison-queue-runs").value = String(remaining);
    setPrisonActionResult(`${title[kind]} · ${target.label}. Ходок ${runs} из ${part.runs}. ` + (remaining > 0
      ? `Осталось ${remaining}. Проверьте план и нажмите «Добавить в очередь».`
      : "Условие выполнено. Обновите детали, чтобы проверить выдачу."));
  }

  async function assemble(kind) {
    const group = data?.[kind];
    if (!group?.price || pending) return;
    const early = group.price.currency === "soap";
    const warning = early ? "Детали ещё не собраны. С полным комплектом нужна только одна папироса.\n\n" : "";
    const what = kind === "mobile" ? "Собрать мобилу" : "Подготовить побег";
    if (!window.confirm(`${warning}${what} за ${priceText(group.price)}?`)) return;
    const request = ++generation;
    const account = state.activeStorageAccountId;
    busy(true);
    message("Сверяю комплект и баланс…");
    try {
      const result = await apiRequest("POST", "/api/prison/parts/assemble", {
        kind, expectedAccountId: account, expectedCost: group.price.amount,
        expectedCurrency: group.price.currency, expectedCount: group.count, dryRun: false,
      });
      if (request !== generation || account !== state.activeStorageAccountId) return;
      data[kind] = result.group;
      render();
      message(result.message);
      appendLog(title[kind], result.message);
      if (result.applied) void handleEconomyRefresh().catch(() => {});
    } catch (error) {
      if (request !== generation) return;
      data[kind] = null;
      render();
      message(error.message || "Сборка не подтверждена. Обновите детали.", true);
    } finally {
      if (request === generation) busy(false);
    }
  }

  function bind() {
    $("#prison-parts").addEventListener("toggle", refresh);
    $("#prison-parts-refresh").addEventListener("click", refresh);
    $("#prison-parts-list").addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button || button.disabled) return;
      if (button.dataset.assemble) void assemble(button.dataset.assemble);
      else void choose(button.dataset.partGroup, Number(button.dataset.partZone));
    });
  }

  return { bind, reset, refresh, render };
})();
