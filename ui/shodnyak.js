function resetShodnyak() {
  state.shodnyak = null;
  state.shodnyakVersion++;
  state.shodnyakBusy = false;
  $("#shodnyak-phase").textContent = "Проверяем событие бригады…";
  $("#shodnyak-content").replaceChildren();
  $("#shodnyak-status").textContent = "";
  $("#shodnyak-refresh").disabled = false;
}

function shodnyakDate(seconds) {
  return seconds ? new Date(seconds * 1000).toLocaleString("ru-RU", {
    timeZone: "Europe/Moscow", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
  }) + " мск" : "—";
}

function shodnyakActionButton(action, taskId, title, primary = false) {
  return `<button type="button" class="${primary ? "action-button" : "text-button"}"
    data-shodnyak-action="${action}" data-task-id="${taskId || ""}">${escapeHtml(title)}</button>`;
}

function shodnyakFriendOptions(task) {
  if (!task?.isMine || task.state !== "in_progress") return null;
  const type = { biceps: "UpgradeBiceps", press: "Fight" }[task.goalType];
  const count = task.target - (task.progress || 0);
  return type && count > 0 ? { count, type } : null;
}

function shodnyakRow(task, board) {
  const available = task.state === "available";
  const label = { available: "Свободна", in_progress: "В работе", completed: "Готова", submitted: "Сдана", failed: "Провалена" }[task.state] || "Занята";
  const category = board.filters.find((filter) => filter.key === "category")?.options.find((item) => item.key === task.category)?.title;
  const due = available ? task.deadlineIfTakenAt : task.canSubmit ? task.submitUntil : task.deadlineAt;
  const detail = [category, !available && label, task.isMine && "моя", task.progress != null &&
    formatNumber(task.progress) + " из " + formatNumber(task.target), due && !["submitted", "failed"].includes(task.state)
      && "до " + shodnyakDate(due)].filter(Boolean).join(" · ");
  let controls = "";
  if (task.canTake && board.free > 0) controls = shodnyakActionButton("take", task.taskId, "Взять");
  if (task.canSubmit) controls = shodnyakActionButton("submit", task.taskId, "Сдать", true);
  if (shodnyakFriendOptions(task)) controls += shodnyakActionButton("friends", task.taskId, "К друзьям");
  if (board.phase === "work") controls += objectiveButton(ObjectiveTools.shodnyakDestination(task));
  if (task.canRefuse && board.phase === "work" && Number.isSafeInteger(board.refusePrice) && board.refusePrice >= 0) {
    const price = board.refusePrice ? ` · ${formatNumber(board.refusePrice)} мыла` : " бесплатно";
    controls += shodnyakActionButton("refuse", task.taskId, "Отказаться" + price);
  }
  return `<div class="shodnyak-task">
    <div><strong>${escapeHtml(task.title)}</strong><small>${escapeHtml(detail)}</small></div>
    <b>+${formatNumber(task.points)} очк.</b><div class="button-row">${controls}</div>
  </div>`;
}

function renderShodnyak(board) {
  const phase = $("#shodnyak-phase");
  const content = $("#shodnyak-content");
  const work = board.phase === "work";
  const guild = board.guild;
  phase.textContent = work ? "Делюги до " + shodnyakDate(board.workEndsAt)
    : board.reward?.canClaim ? "Награды до " + shodnyakDate(board.reward.claimUntil || board.rewardEndsAt)
    : board.nextRunStartsAt ? "Следующий старт " + shodnyakDate(board.nextRunStartsAt) : "Сейчас нет активного Сходняка";
  const stats = guild ? [
    ["Бригада", guild.name || "—"], ["Место", friendNumber(guild.place)], ["Очки", friendNumber(guild.points)],
    ["Мой вклад", friendNumber(board.contribution)], ["Мест свободно", friendNumber(board.free) + " из " + friendNumber(board.slots)],
    ["Свободных делюг", friendNumber(board.available)],
  ] : [];
  const metrics = stats.map(([title, value]) => `<div><small>${title}</small><strong>${escapeHtml(value)}</strong></div>`).join("");
  const reward = board.reward?.canClaim ? shodnyakActionButton("claim", null, "Получить награду за место", true)
    : board.reward?.claimed ? "<p>Награда за место получена.</p>" : "";
  const mine = (board.tasks || []).filter((task) => task.isMine && (task.canSubmit || task.state === "in_progress"));
  const myOnly = board.query?.owner === "mine";
  const personal = mine.length && !myOnly ? '<h3>Мои делюги</h3>' + mine.map((task) => shodnyakRow(task, board)).join("") : "";
  content.innerHTML = (metrics ? '<div class="shodnyak-stats">' + metrics + "</div>" : "") + reward + personal;
  if (!work) return;
  if (!guild) {
    content.insertAdjacentHTML("beforeend", "<p>Для участия нужна бригада.</p>");
    return;
  }
  if (board.free === 0) {
    const priceKnown = Number.isSafeInteger(board.cellPrice) && board.cellPrice >= 0;
    const canOffer = board.canBuyCell && priceKnown && board.slots != null;
    const extra = canOffer && board.soap >= board.cellPrice
      ? shodnyakActionButton("buyCell", null, `Ещё одно место · ${formatNumber(board.cellPrice)} мыла`)
      : priceKnown && board.soap != null && board.soap < board.cellPrice
        ? `Для покупки нужно ${formatNumber(board.cellPrice)} мыла` : "";
    content.insertAdjacentHTML("beforeend", `<div class="shodnyak-extra">Все места заняты. Сдайте готовую делюгу. ${extra}</div>`);
  }
  const filters = board.filters.map((filter) => {
    const options = [{ key: "all", title: "Все" }, ...filter.options.filter((item) => item.key !== "all"
      && !(myOnly && filter.key === "state" && item.key === "available"))];
    return `<label class="field"><span>${escapeHtml(filter.title)}</span>
      <select data-shodnyak-filter="${escapeHtml(filter.key)}">
      ${options.map((item) => `<option value="${escapeHtml(item.key)}" ${(board.query[filter.key] || "all") === item.key ? "selected" : ""}>${escapeHtml(item.title)}</option>`).join("")}
      </select></label>`;
  }).join("");
  const page = Number(board.page) || 1;
  const pages = Number(board.pages) || 1;
  const pagination = `<div class="player-directory-paging">
    <button class="text-button" type="button" data-shodnyak-page="${page - 1}" ${page <= 1 ? "disabled" : ""}>Назад</button>
    <select aria-label="Страница доски" data-shodnyak-jump>
      ${Array.from({ length: Math.min(500, pages) }, (_, i) =>
        `<option value="${i + 1}" ${i + 1 === page ? "selected" : ""}>${i + 1} из ${pages}</option>`).join("")}
    </select>
    <button class="text-button" type="button" data-shodnyak-page="${page + 1}" ${page >= pages ? "disabled" : ""}>Далее</button>
    </div>`;
  content.insertAdjacentHTML("beforeend", `<div class="shodnyak-filters">${filters}</div>
    <div class="shodnyak-list-head">
      <strong>${myOnly ? "Мои делюги" : "На доске"} · ${formatNumber(board.total)}</strong>
      <select aria-label="Делюг на странице" data-shodnyak-filter="pageSize">
        <option value="12">По 12</option>
        <option value="30" ${Number(board.query.pageSize) === 30 ? "selected" : ""}>По 30</option>
      </select>
      <button type="button" class="text-button" data-shodnyak-reset>Сбросить фильтры</button>
      ${pages > 1 ? pagination : ""}
    </div>
    ${board.items.map((row) => shodnyakRow(row, board)).join("") || "<p>Измените фильтры, чтобы увидеть другие делюги.</p>"}
    ${pages > 1 ? pagination : ""}`);
}

function getShodnyakQuery() {
  const query = { page: state.shodnyak?.page || 1 };
  for (const select of document.querySelectorAll("[data-shodnyak-filter]")) query[select.dataset.shodnyakFilter] = select.value;
  return query;
}

async function refreshShodnyak(query = getShodnyakQuery(), message = "") {
  const version = ++state.shodnyakVersion;
  const status = $("#shodnyak-status");
  $("#shodnyak-refresh").disabled = true;
  status.textContent = message || "Обновляем Сходняк…";
  try {
    const board = await apiRequest("GET", "/api/events/shodnyak?" + new URLSearchParams(query));
    if (version !== state.shodnyakVersion || String(board.selfUserId) !== friendAccountId()) return null;
    state.shodnyak = board;
    renderShodnyak(board);
    Season.displayBonuses();
    status.textContent = message;
    return board;
  } catch (error) {
    if (version === state.shodnyakVersion) {
      state.shodnyak = null;
      Season.displayBonuses();
      $("#shodnyak-content").replaceChildren();
      $("#shodnyak-phase").textContent = "Не удалось обновить доску";
      status.textContent = [message, error.message].filter(Boolean).join(" · ");
    }
    return null;
  } finally {
    if (version === state.shodnyakVersion) $("#shodnyak-refresh").disabled = false;
  }
}

async function handleShodnyakAction(action, taskId) {
  const board = state.shodnyak;
  if (!board || state.shodnyakBusy || $("#shodnyak-refresh").disabled || String(board.selfUserId) !== friendAccountId()) return;
  const task = [...board.tasks, ...board.items].find((item) => item.taskId === taskId);
  if (action === "friends") {
    const options = shodnyakFriendOptions(task);
    if (!options) return;
    $("#friends-tab-trigger").click();
    showFriendObjective("events", options.type, options.count);
    return;
  }
  if (action === "take" && (!task || !window.confirm("Взять делюгу «" + task.title + "»? Она займёт одно место до сдачи, отказа или окончания срока."))) return;
  const price = action === "refuse" ? board.refusePrice : action === "buyCell" ? board.cellPrice : null;
  if (action === "refuse" && (!task?.canRefuse || !window.confirm(
    `Отказаться от делюги «${task.title}» ${price ? "за " + formatNumber(price) + " мыла" : "бесплатно"}? Прогресс этой делюги будет потерян.`))) return;
  if (action === "buyCell" && !window.confirm(
    `Купить одно дополнительное место для делюги за ${formatNumber(price)} мыла? Сейчас мест ${board.slots}.`)) return;
  const query = getShodnyakQuery();
  state.shodnyakBusy = true;
  $("#shodnyak-refresh").disabled = true;
  $("#shodnyak-status").textContent = "Проверяем доступность…";
  let message;
  try {
    await apiRequest("POST", "/api/events/shodnyak/action", {
      action, taskId, expectedAccountId: board.selfUserId, runId: board.runId, guildId: board.guild?.id, query,
      expectedSoap: price, expectedSlots: board.slots,
    });
    if (String(board.selfUserId) !== friendAccountId()) return;
    message = { take: "Делюга взята", submit: "Делюга сдана", claim: "Награда получена",
      refuse: "Отказ принят", buyCell: "Место куплено" }[action];
    if (action !== "take") void handleEconomyRefresh().catch(() => {});
    appendLog("Сходняк", [message, task?.title].filter(Boolean).join(" · "));
  } catch (error) {
    message = error.message;
  } finally {
    if (String(board.selfUserId) === friendAccountId()) {
      await refreshShodnyak(query, message);
      state.shodnyakBusy = false;
    }
  }
}

function bindShodnyak() {
  const goToPage = async page => {
    const board = await refreshShodnyak({ ...getShodnyakQuery(), page });
    if (board) $("#shodnyak-content .shodnyak-list-head")?.scrollIntoView({ block: "start" });
  };
  $("#shodnyak-refresh").addEventListener("click", () => refreshShodnyak());
  $("#shodnyak-content").addEventListener("change", (event) => {
    if (state.shodnyakBusy) return;
    if (event.target.matches("[data-shodnyak-jump]")) void goToPage(Number(event.target.value));
    if (event.target.matches("[data-shodnyak-filter]")) {
      const query = { ...getShodnyakQuery(), page: 1 };
      if (event.target.dataset.shodnyakFilter === "owner") query.state = query.owner === "mine" ? "all" : "available";
      void refreshShodnyak(query);
    }
  });
  $("#shodnyak-content").addEventListener("click", (event) => {
    const target = event.target.closest("button");
    if (!target || target.disabled || state.shodnyakBusy) return;
    if (target.hasAttribute("data-shodnyak-reset")) void refreshShodnyak({ page: 1 });
    if (target.dataset.shodnyakPage) void goToPage(Number(target.dataset.shodnyakPage));
    if (target.dataset.shodnyakAction) void handleShodnyakAction(target.dataset.shodnyakAction, Number(target.dataset.taskId));
  });
}
