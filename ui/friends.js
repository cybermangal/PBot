// A manual selection is bound to the displayed account. The server
// rechecks the exact IDs against the current relationships on submit.
function friendAccountId() {
  return String(state.auth?.auth?.selfUserId || "");
}

function friendNumber(value) {
  return value == null ? "—" : formatNumber(value);
}

function resetFriendWorkspace() {
  if (state.friendsAutoAccept.enabled) stopFriendsAutoAccept();
  $("#friends-auto-accept").checked = false;
  state.playerDirectoryRequestVersion++;
  state.playerDirectoryAccountId = "";
  state.friendSubmitting = false;
  state.playerDirectoryPage = 0;
  state.playerDirectoryTotal = 0;
  state.playerDirectoryMissingTalents = 0;
  state.playerDirectoryMissingAchievements = 0;
  state.playerDirectoryMissingBeards = state.playerDirectoryStaleBeards = 0;
  state.friendDiscoveryVersion++;
  clearTimeout(state.friendDiscoveryTimer);
  state.friendDiscovery = null;
  state.friendDiscoveryScope = null;
  state.friendDiscoveryDirty = false;
  state.friendDiscoverySaving = false;
  $("#friends-discovery").open = $("#friends-achievements").open = $("#friends-beard").open = false;
  $("#friends-achievement-limit").value = $("#friends-beard-limit").value = "50";
  $("#friends-achievement-interval").value = $("#friends-beard-interval").value = "1000";
  $("#friends-beard-stale").checked = false;
  renderFriendDiscovery();
  state.playerDirectoryRows = [];
  state.friendCustomIds = [];
  state.friendCustomVersion++;
  $("#friends-objective").hidden = true;
  $("#friends-custom-ids").value = "";
  $("#friends-custom-result").textContent = "";
  state.friendHeat = null;
  state.friendHeatVersion++;
  state.friendHeatBusy = false;
  clearTimeout(state.playerDirectoryTimer);
  state.friendFilterPending = false;
  resetDirectoryFields();
  $("#friends-request-rules").open = false;
  for (const id of ["friends-cleanup-talents", "friends-cleanup-authority", "friends-cleanup-damage", "friends-min-talents", "friends-min-weekly-damage"]) $("#" + id).value = "";
  setCleanupDamageEnabled(false);
  $("#friends-force-refresh").checked = false;
  updateCleanupMode();
  $("#player-directory-scope").value = "friends";
  showFriendView("friends");
  $("#friends-heat-type").replaceChildren();
  $("#friends-heat-info").textContent = "";
  $("#friends-heat-result").textContent = "";
  state.friendSelection.clear();
  state.friendsSummary = state.friendsResult = null;
  clearFriendListFeedback();
  clearFriendPlan();
  updateFriendSelection();
  renderFriendsActionSummary();
  renderFriendsBatchProgress(null);
  $("#player-directory-body").innerHTML = "";
  $("#player-directory-note").textContent = "Загрузка каталога…";
  syncFriendPages();
  for (const id of ["friends-summary", "friends-profile-status", "friends-search-result"]) $("#" + id).textContent = "";
  renderFriendListReport(null);
  setFriendSearchView();
}

function cleanupDamageNote(summary, threshold) {
  const totals = summary?.friendWeeklyTotals;
  if (!Array.isArray(totals) || summary.friendsTotal == null) {
    return "По урону можно проверить только друзей из недельного топ-100. За пределами топа урон неизвестен.";
  }
  if (!summary.friendsTotal) return "В списке пока нет друзей.";
  if (!totals.length) return "В недельном топ-100 сейчас нет ваших друзей. Можно проверить авторитет или таланты.";
  const coverage = "В недельном топ-100 — " + formatNumber(totals.length)
    + " из " + formatNumber(summary.friendsTotal) + " " + russianPlural(summary.friendsTotal, "друга", "друзей", "друзей") + ".";
  if (Number.isSafeInteger(threshold) && threshold > 0) {
    return coverage + " Ниже порога по урону — " + formatNumber(totals.filter(value => value < threshold).length) + ".";
  }
  return coverage + " Минимум среди них — " + formatNumber(totals[0]) + ".";
}

function updateCleanupMode() {
  const talents = $("#friends-cleanup-talents").valueAsNumber > 0;
  const authority = $("#friends-cleanup-authority").valueAsNumber > 0;
  const force = $("#friends-force-refresh");
  $("#friends-cleanup-description").textContent = talents && !authority
    ? "Проверим таланты. Для пропусков или устаревших данных могут понадобиться личные дела. Добавьте порог авторитета, чтобы обойтись без них."
    : authority && !talents ? "Проверим авторитет из списка друзей. Личные дела не открываем."
    : "Если заданы оба порога, проверяем таланты. Для друзей без данных о талантах используем авторитет. Личные дела при этом не открываем.";
  force.disabled = !talents || authority;
  force.closest("label").hidden = force.disabled;
  if (force.disabled) force.checked = false;
}

function renderCleanupCoverage(summary = state.friendsSummary) {
  $("#friends-cleanup-coverage").textContent = cleanupDamageNote(summary, $("#friends-cleanup-damage").valueAsNumber);
}

function setCleanupDamageEnabled(enabled) {
  const field = $("#friends-cleanup-damage");
  const toggle = $("#friends-cleanup-toggle");
  if (!enabled) field.value = "";
  field.disabled = !enabled;
  $("#friends-cleanup-weekly").hidden = !enabled;
  toggle.setAttribute("aria-expanded", String(enabled));
  toggle.textContent = enabled ? "Убрать условие по урону" : "+ Условие по урону";
  renderCleanupCoverage();
}

function renderFriendsActionSummary(payload = state.friendsSummary) {
  const summary = payload || {};
  renderCleanupCoverage(summary);
  for (const element of document.querySelectorAll("[data-friend-count]")) {
    const count = summary[element.dataset.friendCount];
    element.textContent = friendNumber(count);
    element.classList.toggle("has-requests", element.dataset.friendCount === "incomingTotal" && count > 0);
  }
  $("#friends-action-summary").title = summary.refreshedAt ? "Обновлено " + formatDate(summary.refreshedAt) : "";
  $("#friends-auto-state").hidden = !state.friendsAutoAccept.enabled;
}

function resetDirectoryFields() {
  $("#player-directory-search").value = "";
  $("#player-directory-authority").value = "";
  $("#player-directory-talents").value = "";
  $("#friends-include-unknown").checked = false;
  $("#player-directory-age").value = "0";
  $("#player-directory-sort").value = "talents";
  $("#friends-sort-order").value = "desc";
  $("#player-directory-subset").value = "";
  $("#friends-extra-filters").hidden = true;
  $("#friends-filter-toggle").setAttribute("aria-expanded", "false");
}

function changeDirectoryFilters({ debounce = false, keepSelection = false } = {}) {
  clearTimeout(state.playerDirectoryTimer);
  state.playerDirectoryPage = 0;
  state.playerDirectoryRows = [];
  state.playerDirectoryMissingTalents = 0;
  state.playerDirectoryMissingAchievements = 0;
  state.playerDirectoryMissingBeards = state.playerDirectoryStaleBeards = 0;
  state.friendFilterPending = true;
  state.playerDirectoryRequestVersion++;
  $("#player-directory-body").replaceChildren();
  $("#player-directory-note").textContent = "Обновляем список…";
  if (!state.friendsBatchRunning) $("#friends-profile-status").textContent = "";
  syncFriendPages();
  if (!keepSelection) state.friendSelection.clear();
  clearFriendListFeedback();
  clearFriendPlan();
  syncDirectoryFilters();
  updateFriendSelection();
  if (debounce) state.playerDirectoryTimer = setTimeout(() => refreshPlayerDirectory(), 300);
  else void refreshPlayerDirectory();
}

// Only one task is expanded. Heat shares the actual roster and its checks.
// Different lists never share a selection.
function showFriendView(view, scope) {
  const nextScope = scope || ({ friends: "friends", heat: "friends", requests: "incoming", search: "new" })[view];
  const changedScope = nextScope && nextScope !== $("#player-directory-scope").value;
  if (changedScope || view !== state.friendView) {
    $("#friends-objective").hidden = true;
    clearFriendPlan();
    clearFriendListFeedback();
    $("#friends-summary").textContent = "";
    $("#friends-profile-status").textContent = "";
    if (!state.friendsBatchRunning) renderFriendsBatchProgress(null);
  }
  state.friendView = view;
  if (changedScope) {
    $("#player-directory-scope").value = nextScope;
    resetDirectoryFields();
    $("#friends-sources").open = $("#friends-invite-options").open = false;
    $("#friends-directory-guide").open = false;
    setFriendSearchView();
    $("#friends-discovery").open = $("#friends-achievements").open = $("#friends-beard").open = false;
  }
  for (const button of document.querySelectorAll("[data-friend-view]")) {
    button.setAttribute("aria-pressed", String(button.dataset.friendView === view));
  }
  $("#friend-refresh").open = false;
  $("#friends-requests-nav").hidden = view !== "requests";
  $("#friends-search-nav").hidden = view !== "search";
  $(".friends-action-card").hidden = view !== "action";
  $("#friends-heat").hidden = view !== "heat";
  $("#friends-catalog").hidden = !nextScope;
  $(".friends-maintenance-card").hidden = view !== "cleanup";
  $("#friends-request-rules").hidden = nextScope !== "incoming";
  $("#friends-catalog-title").hidden = view === "requests" || view === "search";
  $("#friends-cleanup-rules").hidden = view !== "cleanup";
  if (changedScope) changeDirectoryFilters();
  else {
    syncDirectoryFilters();
    updateFriendSelection();
  }
  if (view === "heat" && !state.friendHeatBusy) void refreshFriendHeat();
}

function showFriendObjective(source, mode, count) {
  clearFriendPlan();
  const heat = mode === "heat";
  if (heat) $("#friends-heat-count").value = String(count);
  showFriendView(heat ? "heat" : "action");
  if (!heat) {
    $("#friends-action-type").value = mode;
    $("#friends-action-count").value = String(count);
    updateFriendsActionNote();
  }
  const label = { events: "Сходняк", zaruba: "Зарубы", deals: "Делюги" }[source];
  const action = heat ? "Получить подогрев" : $("#friends-action-type").selectedOptions[0].textContent;
  $("#friends-objective-label").textContent = label + " · " + action;
  $("#friends-objective-back").dataset.source = source;
  $("#friends-objective-back").textContent = "← Вернуться к заданию";
  $("#friends-objective").hidden = false;
  $(".friends-overview-card").scrollIntoView({ block: "start" });
}

function returnToFriendObjective() {
  const source = $("#friends-objective-back").dataset.source;
  if (state.friendsBatchRunning || state.friendHeatBusy) return;
  clearFriendPlan();
  $("#friends-objective").hidden = true;
  if (source === "zaruba") {
    $('.tab-button[data-tab="zaruba"]').click();
    void handleZarubaDashboard();
    $("#zaruba-task").scrollIntoView({ block: "start" });
  } else if (source === "events") {
    $('button[data-misc-section="events"]').click();
    void refreshShodnyak();
    $("#shodnyak").scrollIntoView({ block: "start" });
  } else if (source === "deals") {
    $('button[data-misc-section="deals"]').click();
    void handleMiscDashboard({ section: "deals", silent: true, forceRefresh: true });
    $("#misc-monthly-today").scrollIntoView({ block: "start" });
  }
}

const FRIEND_SOURCE_LABELS = {
  "authority-top": "Топ авторитета", "weekly-damage": "Урон за неделю",
  "weekly-achievements": "Достижения за неделю", "prison-tops": "Лидеры тюрем",
  "boss-last-killers": "Победители боссов", "weekly-overview": "Джекпот и ключи",
  "own-guild": "Своя бригада", "guild-members": "Открытый набор", "shodnyak-top": "Сходняк",
  "cooking-candidates": "Участники варки", "cooking-top": "Рейтинг варки",
  "pobeg-top": "Топ «Побега»", "master-top": "Лидер мастера",
  "friend-list": "Список друзей", "friend-profiles": "Профили друзей",
  "incoming-requests": "Входящие заявки", "outgoing-requests": "Исходящие заявки",
  "historical-archive": "Локальный архив", "personal-file": "Личное дело",
  "local-directory": "Каталог", "player-brief": "Профиль", "player-view": "Полный профиль",
  "guild-recruitment": "Набор в бригады",
};

function friendSourceLabel(source) {
  return FRIEND_SOURCE_LABELS[source] || (source.startsWith("guild:") ? "Бригада № " + source.slice(6) : source);
}

function friendListResult(source, status) {
  const name = friendSourceLabel(source);
  if (status.inGuild === false) return "Вы не состоите в бригаде";
  if (status.duplicateGuilds && !status.plannedGuilds) return name + " · эти бригады уже проверены";
  if (status.plannedGuilds) {
    return name + " · составов " + status.guilds + " из " + status.plannedGuilds
      + ", игроков " + formatNumber(status.total);
  }
  if (!status.ok) return name + " · недоступно" + (status.status ? " (HTTP " + status.status + ")" : "");
  return name + " · " + (status.total ? formatNumber(status.total) : "пусто");
}

function renderFriendListReport(payload) {
  const statuses = Object.entries(payload?.collected.collectionStatuses || {});
  for (const target of document.querySelectorAll("[data-friend-list-report]")) {
    const rows = statuses.filter(([, status]) => status.group === target.dataset.friendListReport);
    target.replaceChildren();
    if (!rows.length) continue;
    const added = rows.reduce((sum, [, status]) => sum + status.added, 0);
    const total = document.createElement("strong");
    total.textContent = "Новых " + formatNumber(added);
    target.append(total);
    for (const [source, status] of rows) {
      const row = document.createElement("span");
      row.textContent = friendListResult(source, status);
      if (!status.ok) row.className = "is-warning";
      target.append(row);
    }
  }
  $("#friends-source-title").textContent = statuses.length ? "Списки и результаты сбора" : "Откуда берутся игроки";
  $("#friends-source-help").textContent = statuses.length
    ? "Результаты последнего сбора. Один игрок может быть в нескольких списках. В число новых он попадёт только в первом из них."
    : "Основная кнопка проверяет первые три списка. Здесь можно собрать любой из них отдельно. Личные дела при сборе не открываем.";
}

function friendSearchSummary(payload) {
  const { changes, collectionStatuses } = payload.collected;
  const lists = Object.entries(collectionStatuses);
  const failed = lists.filter(([, status]) => !status.ok);
  const limited = payload.stoppedStatus === 429;
  const stopped = payload.cancelled || limited;
  const heading = limited ? "Игра ограничила запросы" : payload.cancelled ? "Сбор остановлен"
    : failed.length && failed.length === lists.length && !changes.added && !changes.updated && !changes.unchanged
      ? "Списки недоступны" : changes.added ? "Добавлено в каталог " + formatNumber(changes.added)
        : changes.updated || changes.unchanged ? "Новых игроков нет" : "Списки пусты";
  const group = { ratings: "Рейтинги", guilds: "Бригады", events: "События", extra: "Боссы и призы" }[payload.listGroup];
  return [
    group, heading, stopped && "сохранено новых " + formatNumber(changes.added),
    changes.updated && "обновлено " + formatNumber(changes.updated),
    changes.unchanged && "без изменений " + formatNumber(changes.unchanged),
    !stopped && failed.length && "не удалось загрузить полностью — " + failed.map(([source]) => friendSourceLabel(source)).join(", "),
    limited && (payload.retryAfterMs > 0 ? "повторите через " + formatBatchDuration(payload.retryAfterMs) : "повторите позже"),
  ].filter(Boolean).join(" · ");
}

async function handleFriendsCollect(event) {
  if (state.friendsBatchRunning || state.friendSubmitting) return;
  const listGroup = event.currentTarget.dataset.friendList;
  const accountId = friendAccountId();
  const scope = $("#player-directory-scope").value;
  if (!accountId || (listGroup ? !["new", "all"].includes(scope) : scope !== "friends")) return;
  const note = $(listGroup ? "#friends-search-result" : "#friends-summary");
  clearFriendListFeedback();
  clearFriendPlan();
  note.textContent = listGroup ? "Собираем игроков из игры…" : "Загружаем ники и авторитет друзей…";
  note.classList.remove("is-warning");
  if (listGroup) renderFriendListReport(null);
  setServerStatus(listGroup ? "Поиск игроков" : "Загрузка друзей", "busy");
  try {
    const params = new URLSearchParams({ expectedAccountId: accountId });
    if (listGroup) params.set("listGroup", listGroup);
    else params.set("sources", "friend-profiles,incoming-requests");
    const payload = await runWithFriendsBatchProgress(() =>
      apiRequest("GET", "/api/friends/collect?" + params, undefined, { timeoutMs: 0 }));
    if (accountId !== friendAccountId() || String(payload.selfUserId) !== accountId) return;
    const { collected } = payload;
    const statuses = collected.collectionStatuses;
    const failed = Object.values(statuses).some(status => !status.ok);
    if (listGroup) {
      renderFriendListReport(payload);
      note.textContent = friendSearchSummary(payload);
      if (scope === $("#player-directory-scope").value && !state.friendSelection.size) state.playerDirectoryPage = 0;
    } else {
      const profiles = statuses["friend-profiles"];
      note.textContent = [
        payload.cancelled ? "Загрузка остановлена" : profiles?.ok ? "Профили друзей обновлены" : "Часть профилей недоступна",
        "загружено " + formatNumber(profiles?.total || 0) + " из " + formatNumber(collected.existingFriendsTotal),
        "входящих " + friendNumber(statuses["incoming-requests"]?.total),
      ].join(" · ");
    }
    note.classList.toggle("is-warning", failed || Boolean(payload.stoppedStatus));
    appendLog("Друзья", note.textContent);
    setServerStatus(payload.stoppedStatus ? "Сбор приостановлен" : failed ? "Часть списков недоступна" : "Готово",
      payload.stoppedStatus || failed ? "error" : "ok");
    // Both search tabs display the same catalog. Refresh whichever is open
    // when collection finishes, without touching unrelated tabs or their filters.
    const activeScope = $("#player-directory-scope").value;
    if (listGroup ? !["new", "all"].includes(activeScope) : activeScope !== scope) return;
    if (payload.stoppedStatus !== 429) await refreshPlayerDirectory();
    else if (collected.changes?.added || collected.changes?.updated) await refreshPlayerDirectory({ cachedOnly: true });
  } catch (error) {
    if (accountId !== friendAccountId()) return;
    note.textContent = error.message;
    note.classList.add("is-warning");
    setServerStatus("Ошибка поиска", "error");
    appendDiagnosticError("friends", error);
  }
}

function clearFriendListFeedback() {
  state.friendSelectionVersion++;
  $("#friends-list-feedback").textContent = "";
}

function manualInboxSelectionActive() {
  return $("#player-directory-scope").value === "incoming" && state.friendSelection.size > 0;
}

function friendCanInvite(row) {
  return !row.isFriend && !row.isIncoming && !row.isOutgoing && !row.inviteSent && !row.friendsFull;
}

function friendCanSelect(row, scope) {
  if (scope === "incoming") return row.isIncoming && !row.isFriend;
  if (["new", "ids", "all"].includes(scope)) {
    return state.friendsSummary?.incomingTotal != null && friendCanInvite(row);
  }
  return true;
}

function friendPick(player, checked) {
  const { userId, nickname, isFriend, isIncoming } = player;
  if (checked && friendCanSelect(player, $("#player-directory-scope").value)) {
    state.friendSelection.set(userId, { userId, nickname, isFriend, isIncoming, eligible: friendCanInvite(player),
      talentPointsTotal: player.talentPointsTotal ?? player.talentsCount ?? null,
      beardCheckedAt: player.beard?.observedAt ?? player.beardCheckedAt ?? null,
      achievementsChecked: Boolean(player.achievements?.observedAt || player.achievementsChecked) });
  } else {
    state.friendSelection.delete(userId);
  }
}

function updateFriendSelection() {
  const busy = state.friendsBatchRunning || state.friendSubmitting;
  const scope = $("#player-directory-scope").value;
  const incoming = scope === "incoming";
  const invite = ["new", "ids", "all"].includes(scope);
  const pageSize = state.playerDirectoryRows.length;
  const count = state.friendSelection.size;
  const selectable = state.playerDirectoryRows.filter((row) => friendCanSelect(row, scope));
  const checked = selectable.filter((row) => state.friendSelection.has(row.userId)).length;
  const offPage = count - checked;
  const limit = incoming || invite ? 500 : 0;
  const overLimit = limit && count > limit;
  const submit = count && !busy && !overLimit && !state.friendFilterPending && state.playerDirectoryAccountId === friendAccountId()
    && state.friendsSummary?.incomingTotal != null;
  const bar = $("#friends-selection-bar");
  bar.hidden = !(count || ((incoming || invite) && selectable.length));
  const status = $("#friends-selection-count");
  status.textContent = overLimit ? `Отмечено ${formatNumber(count)} · ${incoming ? "заявок" : "приглашений"} за раз до ${limit}` : count
    ? `Выбрано ${formatNumber(count)}` + (offPage > 0 ? " · скрыто " + formatNumber(offPage) : "")
    : incoming ? "Выберите заявки" : "Выберите игроков";
  status.classList.toggle("is-warning", Boolean(overLimit));
  $("#friends-selection-clear").hidden = !count;
  $("#friends-selection-clear").disabled = busy;
  $("#friends-pick-first").disabled = busy || !pageSize || state.friendsSummary?.incomingTotal == null;
  const refresh = $("#friends-refresh-players");
  const destination = $(count ? ".friends-pick-actions" : ".friend-refresh-actions");
  if (refresh.parentElement !== destination) {
    if (count) destination.append(refresh);
    else destination.insertBefore(refresh, $("#friend-refresh"));
  }
  const missing = count ? [...state.friendSelection.values()].filter(row => row.talentPointsTotal == null).length
    : state.playerDirectoryMissingTalents;
  refresh.hidden = state.friendView === "heat" || !(count || pageSize);
  refresh.disabled = busy || state.friendFilterPending || state.playerDirectoryAccountId !== friendAccountId()
    || !(count || missing);
  refresh.textContent = missing ? "Прочитать таланты · " + formatNumber(missing)
    : count ? "Обновить таланты · " + formatNumber(count) : "Таланты загружены";
  refresh.title = count ? missing ? "Заполнить пропуски у отмеченных игроков" : "Заново прочитать таланты отмеченных игроков"
    : missing ? "Заполнить пропуски на всех страницах текущего списка" : "Отметьте игроков, чтобы обновить их таланты";
  updateAchievementPlan();
  updateBeardPlan();
  const send = $("#friends-invite-btn");
  send.hidden = !invite;
  send.disabled = !submit;
  send.textContent = count ? "Пригласить (" + formatNumber(count) + ")" : "Пригласить";
  for (const control of bar.querySelectorAll("[data-friend-manual]")) {
    control.hidden = !incoming;
    control.disabled = !submit;
    control.textContent = friendDecisionTitle(control.dataset.friendManual);
  }
  const page = $("#friends-select-page");
  page.checked = checked > 0 && checked === selectable.length;
  page.indeterminate = checked > 0 && !page.checked;
  page.disabled = !selectable.length || busy;
  const selection = $("#friends-selection");
  selection.hidden = offPage <= 0;
  if (selection.hidden) selection.open = false;
  $("#friends-offpage-count").textContent = "Кто отмечен вне страницы · " + formatNumber(offPage);
  if (selection.open) renderSelectedPlayers();
  else $("#friends-selection-list").replaceChildren();
  const manual = manualInboxSelectionActive();
  $("#friends-accept-preview-btn").disabled = Boolean(busy || manual || state.friendFilterPending);
  $("#friends-request-rules-help").hidden = manual;
  $("#friends-request-manual-help").hidden = !manual;
  $("#friends-auto-state span").textContent = manual
    ? "Автоприём на паузе, пока выбраны заявки" : "Автоприём включён · каждую минуту";
  syncFriendHeatButtons();
}

function syncFriendChecks() {
  for (const input of document.querySelectorAll("[data-friend-pick]")) {
    input.checked = state.friendSelection.has(input.dataset.friendPick);
  }
  updateFriendSelection();
}

function renderSelectedPlayers() {
  const visible = new Set(state.playerDirectoryRows.map((row) => row.userId));
  $("#friends-selection-list").innerHTML = [...state.friendSelection.values()]
    .filter(({ userId }) => !visible.has(userId)).map(({ userId, nickname, talentPointsTotal }) => {
      const talents = talentPointsTotal == null ? "" : "Таланты " + friendNumber(talentPointsTotal);
      const name = escapeHtml([nickname, userId, talents].filter(Boolean).join(" · "));
      return `<button type="button" translate="no" data-unpick-player="${escapeHtml(userId)}" aria-label="Снять отметку с ${name}">${name}<span aria-hidden="true">×</span></button>`;
    }).join("");
}

function selectedFriendRequest(action, scope, accountId) {
  const invite = action === "invite";
  if (state.friendFilterPending) throw new Error("Список обновляется. Дождитесь окончания поиска.");
  if (!accountId || state.playerDirectoryAccountId !== accountId || state.friendsSummary?.incomingTotal == null) {
    throw new Error("Обновите список для текущего аккаунта.");
  }
  if (invite ? !["new", "ids", "all"].includes(scope)
    : scope !== "incoming" || !["accept", "decline"].includes(action)) {
    throw new Error("Выберите игроков в нужном списке.");
  }
  const picked = [...state.friendSelection.values()];
  const max = 500;
  if (!picked.length || picked.length > max) throw new Error("Выберите от 1 до " + max + " игроков.");
  if (picked.some((row) => invite ? !row.eligible : !row.isIncoming || row.isFriend)) {
    throw new Error("Список изменился. Обновите его и проверьте отметки.");
  }
  const delayMs = Number($(invite ? "#friends-invite-delay" : "#friends-maintenance-delay").value);
  if (!Number.isSafeInteger(delayMs) || delayMs < 0) throw new Error("Проверьте паузу между запросами.");
  const common = { delayMs, dryRun: false, expectedAccountId: accountId };
  if (invite) {
    const targets = picked.map(({ userId, nickname }) => ({ userId, nickname }));
    return { endpoint: "invite-users", body: { ...common, targets, max: targets.length } };
  }
  const ids = picked.map(({ userId }) => userId);
  return { endpoint: "accept-requests", body: {
    ...common, manualRequest: { action, ids }, approved: ids.map((userId) => ({ userId, action })),
  } };
}

function friendSubmissionResult(action, payload) {
  const skip = Number(payload.skippedIncoming || 0) + Number(payload.skippedExisting || 0)
    + Number(payload.skippedSent || 0) + Number(payload.missingRequests || 0);
  return [
    payload.cancelled && "Остановлено",
    ({ accept: "Принято ", decline: "Отклонено ", invite: "Отправлено заявок " })[action] + formatNumber(payload.okCount),
    skip && "статус изменился у " + formatNumber(skip),
    payload.skippedFull && "пропущено из-за лимита в 5 000 друзей — " + formatNumber(payload.skippedFull),
    payload.failCount && "ошибок " + formatNumber(payload.failCount),
    payload.notAttemptedTotal && "осталось " + formatNumber(payload.notAttemptedTotal),
    payload.stoppedStatus === 429 ? "Игра временно ограничила запросы" : payload.stoppedError,
  ].filter(Boolean).join(" · ");
}

async function submitFriendSelection(action) {
  if (state.friendsBatchRunning || state.friendSubmitting) return;
  const accountId = friendAccountId();
  const scope = $("#player-directory-scope").value;
  const feedback = $("#friends-list-feedback");
  const version = state.friendSelectionVersion;
  try {
    const { endpoint, body } = selectedFriendRequest(action, scope, accountId);
    if (action === "decline" && !window.confirm("Отклонить отмеченные заявки (" + body.approved.length + ")?")) return;
    state.friendSubmitting = true;
    clearFriendPlan();
    feedback.textContent = action === "invite" ? "Отправляем заявки…" : "Обрабатываем заявки…";
    const payload = await runWithFriendsBatchProgress(() =>
      apiRequest("POST", "/api/friends/" + endpoint, body, { timeoutMs: 0 }));
    if (accountId !== friendAccountId() || String(payload.selfUserId) !== accountId) return;
    renderFriendsResult(payload);
    state.aboutSponsorFriendStatusesLoaded = false;
    const message = friendSubmissionResult(action, payload);
    appendLog("Друзья", message);
    setServerStatus(payload.failCount ? "Часть действий не выполнена" : "Готово", payload.failCount ? "error" : "ok");
    if (version === state.friendSelectionVersion) {
      // Keep unsuccessful and unattempted players checked for a retry.
      for (const row of payload.results || []) {
        if (row.ok || row.skippedFull || row.skippedSent) state.friendSelection.delete(String(row.userId));
      }
      for (const id of payload.missingRequestIds || []) state.friendSelection.delete(String(id));
      if (body.targets && payload.targets && !payload.cancelled) {
        const eligible = new Set(payload.targets.map((row) => String(row.userId)));
        for (const row of body.targets) if (!eligible.has(row.userId)) state.friendSelection.delete(row.userId);
      }
      feedback.textContent = message;
      syncFriendChecks();
    }
    if (payload.stoppedStatus !== 429) await refreshPlayerDirectory({ refresh: true });
  } catch (error) {
    if (accountId !== friendAccountId()) return;
    if (version === state.friendSelectionVersion) feedback.textContent = error.message;
    setServerStatus("Ошибка операции", "error");
    appendDiagnosticError("friends", error);
  } finally {
    if (accountId === friendAccountId()) {
      state.friendSubmitting = false;
      updateFriendSelection();
    }
  }
}

async function selectFirstFriends() {
  const field = $("#friends-invite-max");
  if (state.friendsBatchRunning || $("#player-directory-scope").value !== "new" || !field.reportValidity()) return;
  const accountId = friendAccountId();
  const version = ++state.friendSelectionVersion;
  const params = friendDirectoryParams();
  params.set("page", "0");
  params.set("selectFirst", field.value);
  const note = $("#friends-list-feedback");
  note.textContent = "Отмечаем по текущим фильтрам…";
  try {
    const data = await apiRequest("GET", "/api/friends/catalog?" + params);
    if (version !== state.friendSelectionVersion || accountId !== friendAccountId()
      || String(data.selfUserId) !== accountId) return;
    if (data.summary.incomingTotal == null) throw new Error("Не удалось проверить статус заявок. Обновите список.");
    state.friendSelection.clear();
    for (const row of data.collected.uniqueIds.values) friendPick(row, true);
    if (state.playerDirectoryPage) {
      state.playerDirectoryPage = 0;
      await refreshPlayerDirectory();
    }
    if (version !== state.friendSelectionVersion || accountId !== friendAccountId()) return;
    syncFriendChecks();
    note.textContent = state.friendSelection.size ? "" : "Нет игроков для приглашения.";
  } catch (error) {
    if (version === state.friendSelectionVersion) note.textContent = error.message;
  }
}

function friendRelation(player) {
  if (player.isFriend) return player.isNewFriend ? "Новый друг" : "Мой друг";
  if (player.isIncoming) return "Заявка от игрока";
  if (player.isOutgoing) return "Заявка в игре";
  if (player.inviteSent) return "Приглашали ранее";
  if (player.friendsFull) return "Лимит в 5 000 друзей";
  if (state.friendsSummary?.incomingTotal == null) return "Заявки не проверены";
  return "Можно пригласить";
}

function incomingWeaponInfo(player) {
  const values = Object.entries(BOSS_WEAPON_LABELS)
    .map(([key, name]) => ({ name, value: player.weaponDamage?.[key] }))
    .filter(({ value }) => Number.isSafeInteger(value) && value >= 0);
  if (!values.length) return null;
  const description = values.map(({ name, value }) => name + " " + friendNumber(value)).join(" · ");
  const strongest = values.reduce((best, item) => item.value > best.value ? item : best);
  return { ...strongest, description };
}

// Local, fixed artwork: drawing 50 rows never contacts an asset server.
const FRIEND_ACHIEVEMENTS = [
  ["damage", "Урон", "Урона нанесено", '<path d="M14 2 4 14h7l-1 8 10-13h-7z" fill="currentColor" fill-opacity=".26"/>'],
  ["knife", "Финки", "Финок собрано", '<path d="m8 13 9-9 5-2-2 6-9 8M5 11l8 8m-5-5-6 6 2 2 6-6"/>'],
  ["gunshot", "Самопалы", "Самопалов собрано", '<path d="M2 5h20v6H10l-2 8H3l2-8H2zM11 11v4h4l1-4M5 8h3m10-3v6"/>'],
  ["poison", "Яд", "Доз яда собрано", '<path d="M8 3h8m-6 0v6l-6 9q-1 3 2 3h12q3 0 2-3l-6-9V3M7 14h10"/><path d="M9 17h1m4 1h1"/>'],
  ["rubles", "Рубли", "Рублей собрано", '<circle cx="12" cy="12" r="10"/><path d="M10 18V7h4a3 3 0 0 1 0 6H8m0 2.5h6"/>'],
];

function friendAchievementIcons(achievements, details) {
  const legend = !details;
  if (!legend && !achievements?.observedAt) {
    details.push("Достижения ещё не проверены");
    return "";
  }
  const items = [];
  for (const [key, name, label, icon] of FRIEND_ACHIEVEMENTS) {
    const value = achievements?.[key];
    if (!legend && !(Number.isSafeInteger(value) && value > 0)) continue;
    const hint = legend ? name : label + " · не менее " + formatNumber(value);
    if (!legend) details.push(hint);
    // Keep the displayed lower bound true when compacting to three digits.
    const step = legend ? 1 : 10 ** Math.max(0, String(value).length - 3);
    const text = legend ? name : "≥" + formatBossCompactNumber(Math.floor(value / step) * step);
    items.push(`<span class="friend-achievement" data-stat="${key}" title="${escapeHtml(hint)}">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg>
      <span>${text}</span></span>`);
  }
  if (legend) return items.join("");
  if (!items.length) details.push("Пороги урона, оружия и рублей пока не открыты");
  details.push("Достижения проверены " + formatDate(achievements.observedAt));
  return items.length ? `<span class="friend-achievements">${items.join("")}</span>` : "";
}

function updateAchievementPlan() {
  const selected = state.friendSelection.size;
  const missing = selected ? [...state.friendSelection.values()].filter(row => !row.achievementsChecked).length
    : state.playerDirectoryMissingAchievements;
  renderFriendReadPlan("achievement", "achievements", "Достижения", "Прочитать достижения",
    state.playerDirectoryMissingAchievements, missing);
}

function beardReadSelection() {
  const refreshStale = $("#friends-beard-stale").checked;
  if (!state.friendSelection.size) return {
    refreshStale, ids: null, missing: state.playerDirectoryMissingBeards, stale: state.playerDirectoryStaleBeards,
  };
  const ids = [];
  let missing = 0, stale = 0;
  const cutoff = Date.now() - 86_400_000;
  for (const { userId, beardCheckedAt } of state.friendSelection.values()) {
    const checkedAt = Date.parse(beardCheckedAt);
    if (!Number.isFinite(checkedAt)) missing++;
    else if (refreshStale && checkedAt <= cutoff) stale++;
    else continue;
    ids.push(userId);
  }
  return { refreshStale, ids, missing, stale };
}

function updateBeardPlan() {
  const { missing, stale, refreshStale } = beardReadSelection();
  renderFriendReadPlan("beard", "beard", "Борода", "Проверить бороду", state.playerDirectoryMissingBeards,
    missing, refreshStale ? stale : 0);
}

function renderFriendReadPlan(field, action, title, label, unchecked, missing, stale = 0) {
  const total = state.playerDirectoryTotal;
  const limit = Number($("#friends-" + field + "-limit").value) || (missing + stale);
  const count = Math.min(missing + stale, limit);
  const interval = Number($("#friends-" + field + "-interval").value);
  $("#friends-" + action + "-title").textContent = title + (total && !state.friendFilterPending
    ? " · проверено " + formatNumber(total - unchecked) + " из " + formatNumber(total) : "");
  const button = $("#friends-read-" + action);
  button.textContent = count ? label + " · " + formatNumber(count) : label;
  button.disabled = !count || state.friendsBatchRunning || state.friendSubmitting || state.friendFilterPending
    || state.playerDirectoryAccountId !== friendAccountId();
  $("#friends-" + field + "-plan").textContent = state.friendFilterPending ? "Обновляем список…" : [
    state.friendSelection.size ? "Среди отмеченных" : "На всех страницах по фильтрам",
    missing ? "без проверки " + formatNumber(missing) : !stale && (state.friendSelection.size || total ? "все проверены" : "нет игроков"),
    stale && "старше суток " + formatNumber(stale),
    count > 1 && "минимум " + formatBatchDuration((count - 1) * interval) + " без учёта задержек игры",
  ].filter(Boolean).join(" · ");
}

function friendBeardCell(player, details) {
  const { beard, beardDays, beardDaysAtCheck } = player;
  const days = friendNumber(beardDays);
  const estimated = beardDays != null && beardDaysAtCheck != null && beardDays !== beardDaysAtCheck;
  const hint = !beard?.observedAt ? "Борода ещё не проверена"
    : [beard.startedAt ? "Без бритья с " + formatDate(beard.startedAt) : "Рост бороды не начался",
      "проверено " + formatDate(beard.observedAt),
      estimated && "на момент проверки " + friendNumber(beardDaysAtCheck) + " дн."].filter(Boolean).join(" · ");
  details.push(hint);
  const text = (estimated ? "≈" : "") + days;
  const value = beardDays == null ? "" : (estimated ? "около " : "") + days + " дн. ";
  return `<td class="friend-beard">
    <button type="button" data-friend-operation data-read-beard="${escapeHtml(player.userId)}"
      title="${escapeHtml(hint)}. Нажмите для проверки"
      aria-label="${escapeHtml("Проверить бороду, " + (player.nickname || "игрок") + ". " + value + hint)}">${text}</button>
  </td>`;
}

function directoryRow(player) {
  const { userId, isFriend, isIncoming, isNewFriend, isNewPlayer, weeklyDamage, battleDamage } = player;
  const nickname = player.nickname || "Игрок";
  const scope = $("#player-directory-scope").value;
  const relation = friendRelation(player);
  const showRelation = ["ids", "all", "sent"].includes(scope) || isNewFriend;
  const selected = state.friendSelection.has(userId);
  const sources = player.sources.map(friendSourceLabel);
  const source = scope === "new" || scope === "all" ? sources[0] : "";
  const discovered = !isFriend && !isIncoming && !player.inviteSent && ["new", "all"].includes(scope);
  const request = scope === "incoming" && player.requestCreatedAt;
  const stamp = request ? "Заявка " + formatDate(request).slice(0, 17)
    : discovered && player.firstSeenAt
    ? isNewPlayer ? "Новый в каталоге" : "В каталоге с " + new Date(player.firstSeenAt).toLocaleDateString("ru-RU") : "";
  const details = showRelation ? [] : [relation];
  const weapon = scope === "incoming" && incomingWeaponInfo(player);
  if (weapon) details.push("Урон за удар · " + weapon.description);
  if (player.friendAddedAt) details.push("Замечен в друзьях " + formatDate(player.friendAddedAt));
  else if (isFriend && state.friendsSummary?.newFriends != null) details.push("Уже был в друзьях при первой проверке");
  if (player.firstSeenAt) details.push("В каталоге с " + formatDate(player.firstSeenAt));
  if (sources.length) details.push("Источники · " + sources.join(", "));
  const metadata = (key) => {
    const field = player.metrics?.[key];
    return field ? [field.source && friendSourceLabel(field.source), field.observedAt && formatDate(field.observedAt)]
      .filter(Boolean).join(" · ") : "Нет данных";
  };
  if (player.talentPointsTotal != null) details.push("Таланты · " + metadata("talentPointsTotal"));
  if (player.authority != null) details.push("Авторитет · " + metadata("authority"));
  const beard = friendBeardCell(player, details);
  if (player.achievementsUnlockedReward != null) details.push("Очки достижений · " + friendNumber(player.achievementsUnlockedReward)
    + (player.achievementsTotalReward != null ? " из " + friendNumber(player.achievementsTotalReward) : ""));
  const achievements = friendAchievementIcons(player.achievements, details);
  if (weeklyDamage != null) details.push("Недельный топ · " + friendNumber(weeklyDamage));
  if (battleDamage) details.push("В моих боях за неделю · " + friendNumber(battleDamage.damage)
    + " · боёв " + battleDamage.battles + " · " + formatDate(battleDamage.lastAt));
  const onlyBattles = $("#player-directory-sort").value === "battles" || $("#player-directory-subset").value === "battles";
  const top = !onlyBattles && weeklyDamage != null;
  const damage = top ? weeklyDamage : battleDamage?.damage;
  const hint = top ? "Точный недельный урон по топу игры"
    : battleDamage ? "Только замеченный урон за неделю в ваших боях" : "Нет данных об уроне";
  const selectable = friendCanSelect(player, scope);
  const metric = key => `<td title="${escapeHtml(metadata(key))}">${friendNumber(player[key])}</td>`;
  return `<tr>
    <td class="friend-identity">
      <label class="player-pick">
        ${selectable ? `<input type="checkbox" data-friend-operation data-friend-pick="${escapeHtml(userId)}" ${selected ? "checked" : ""}>` : '<span class="friend-pick-empty" aria-hidden="true"></span>'}
        <strong translate="no">${escapeHtml(nickname)}</strong>
        ${showRelation ? `<span class="friend-status" data-status="${isFriend ? "friend" : player.friendsFull ? "full" : isIncoming || player.inviteSent ? "request" : "available"}">${escapeHtml(relation)}</span>` : ""}
      </label>
      <details class="friend-details">
        <summary translate="no" aria-label="Данные игрока ${escapeHtml(nickname)}${achievements ? ", открыть достижения" : ""}">${escapeHtml(userId)}${stamp ? ` · <span class="${isNewPlayer ? "friend-recent" : ""}">${escapeHtml(stamp)}</span>` : ""}${source ? " · " + escapeHtml(source) : ""}${achievements}</summary>
        <div>${details.map(d => `<span>${escapeHtml(d)}</span>`).join("")}
          <button type="button" data-refresh-friend="${escapeHtml(userId)}" data-friend-operation class="text-button">Обновить профиль</button></div>
      </details>
    </td>
    ${metric("talentPointsTotal")}${metric("authority")}${beard}
    ${$("#friends-weekly-heading").hidden ? "" : `<td class="friend-damage" title="${hint}">${friendNumber(damage)}
      ${top ? '<small class="friend-top">Топ · неделя</small>' : battleDamage ? `<small>Мои бои · ${formatNumber(battleDamage.battles)}</small>` : ""}</td>`}
    ${$("#friends-weapon-heading").hidden ? "" : `<td class="friend-weapon" title="${escapeHtml(weapon?.description || "Игра не прислала урон оружия")}">
      ${weapon ? friendNumber(weapon.value) + "<small>" + escapeHtml(weapon.name) + "</small>" : "—"}</td>`}
  </tr>`;
}

function friendListFilters(scope, summary, subset) {
  const mine = scope === "friends";
  const weeklyOnly = ["new", "incoming", "sent"].includes(scope);
  const count = key => mine && summary[key] != null ? " · " + formatNumber(summary[key]) : "";
  const filters = scope === "sent" ? [["", "Все отправленные"], ["pending", "Заявка в игре"], ["archive", "Приглашали ранее"], ["noTalents", "Таланты неизвестны"]]
    : [["", mine ? "Все друзья" : scope === "incoming" ? "Все входящие" : "Все игроки"],
      ...(mine && summary.newFriends != null ? [["added", "Новые друзья за 7 дней" + count("newFriends")],
        ["existing", "Остальные друзья · " + formatNumber(summary.friendsTotal - summary.newFriends)]]
        : scope === "new" ? [["fresh", "В каталоге до 7 дней"], ["earlier", "В каталоге дольше 7 дней"]] : []),
      ...(mine ? [["damage", "С уроном" + count("friendsWithDamage")]] : []),
      ["top", "В топ-100 по урону" + count("friendsInTop")],
      ...(mine ? [["battles", "Урон в моих боях" + count("friendsWithContributions")]] : []),
      ["noTalents", "Таланты неизвестны"]];
  filters.push(["noAchievements", "Достижения не проверены"], ["noBeard", "Борода не проверена"]);
  const sorts = [["talents", "Таланты"], ["authority", "Авторитет"], ["beard", "Борода, дней"],
    ...(scope === "incoming" ? [["weapon", "Сильнейший удар"], ["requested", "Дата заявки"]] : []),
    ["damage", weeklyOnly || subset === "top" ? "Урон за неделю" : "Урон"],
    ["achievement-damage", "Порог урона"], ["achievement-knife", "Порог финок"],
    ["achievement-gunshot", "Порог самопалов"], ["achievement-poison", "Порог яда"], ["achievement-rubles", "Порог рублей"],
    ...(mine && subset !== "top" && subset !== "battles" ? [["battles", "Урон в моих боях"]] : []),
    mine ? ["added", "В друзьях с"] : ["firstSeen", "В каталоге с"], ["recent", "Обновление"]];
  return { filters, sorts, weeklyOnly };
}

function setFriendSearchView(collected) {
  const scope = $("#player-directory-scope").value;
  const search = scope === "new" || scope === "all";
  const empty = search && collected && (scope === "new" ? collected.available === 0 : collected.directory?.total === 0);
  $("#friends-catalog").classList.toggle("friend-search-empty", Boolean(empty && $("#friends-filter-reset").hidden));
  const hasPlayers = search && collected && !empty;
  $("#friends-search-title").textContent = hasPlayers ? "Ваш каталог игроков" : "Соберите свой каталог";
  $("#friends-search-start").textContent = hasPlayers ? "Пополнить каталог" : "Собрать из игры";
}

function syncDirectoryFilters() {
  const scope = $("#player-directory-scope").value;
  const roster = ["friends", "incoming", "sent"].includes(scope);
  const custom = scope === "ids";
  const pendingIds = custom && !state.friendCustomIds.length;
  const heat = state.friendView === "heat";
  const search = scope === "new";
  $("#friends-collect-btn").hidden = scope !== "friends" || heat;
  $("#friend-refresh").hidden = pendingIds;
  $("#friends-catalog-title").textContent = heat ? "Получатели подогрева"
    : ({ friends: "Друзья в игре", incoming: "Входящие заявки", sent: "Отправленные заявки",
      ids: "Игроки по ID", new: "Кого пригласить", all: "Все известные игроки" })[scope];
  for (const button of document.querySelectorAll("[data-directory]")) {
    button.setAttribute("aria-pressed", String(button.dataset.directory === scope));
  }
  const catalog = search || scope === "all";
  $("#friends-search-panel").hidden = !catalog;
  $("#player-directory-search").placeholder = catalog ? "Ник или ID в каталоге" : "Ник или ID";
  $("#player-directory-search").setAttribute("aria-label", $("#player-directory-search").placeholder);
  $("#friends-achievements").hidden = $("#friends-beard").hidden = pendingIds || heat;
  $("#friends-custom-list").hidden = !custom;
  $("#friends-age-wrap").hidden = !search;
  $("#player-directory-age").disabled = !search;
  $("#friends-invite-controls").hidden = $("#friends-pick-help").hidden = !search;
  $("#friends-invite-options").hidden = roster || pendingIds;
  $("#friends-list-controls").hidden = $("#friends-table-tools").hidden = $(".friends-catalog-table").hidden = pendingIds;
  $("#friends-directory-guide").hidden = pendingIds;
  if (pendingIds) $("#friends-extra-filters").hidden = true;

  const subset = $("#player-directory-subset");
  const summary = state.friendsSummary || {};
  const { filters: options, sorts, weeklyOnly } = friendListFilters(scope, summary, subset.value);
  if (subset.dataset.scope !== scope || subset.options.length !== options.length) {
    const previous = subset.dataset.scope === scope ? subset.value : "";
    subset.replaceChildren(...options.map(([value, name]) => new Option(name, value)));
    subset.dataset.scope = scope;
    if (options.some(([value]) => value === previous)) subset.value = previous;
  } else {
    options.forEach(([, name], i) => { if (subset.options[i].textContent !== name) subset.options[i].textContent = name; });
  }
  const minTalents = $("#player-directory-talents");
  minTalents.disabled = subset.value === "noTalents";
  if (minTalents.disabled) minTalents.value = "";
  const includeUnknown = $("#friends-unknown-wrap");
  includeUnknown.hidden = !(minTalents.valueAsNumber > 0) || heat;
  if (includeUnknown.hidden) $("#friends-include-unknown").checked = false;
  const sortField = $("#player-directory-sort");
  if (sortField.dataset.scope !== scope || sortField.dataset.subset !== subset.value) {
    const previous = sortField.value;
    sortField.replaceChildren(...sorts.map(([value, name]) => new Option(name, value)));
    sortField.dataset.scope = scope;
    sortField.dataset.subset = subset.value;
    if (sorts.some(([value]) => value === previous)) sortField.value = previous;
    else if (previous === "battles") sortField.value = "damage";
  }
  $("#friends-damage-help").textContent = weeklyOnly
    ? "Урон за неделю доступен для игроков из топ-100. Прочерк означает, что данных нет."
    : "«Топ» показывает полный урон за неделю по данным игры. «Мои бои» — урон, который Pbot увидел в ваших боях с понедельника по Москве. Числа не складываются. Для приёма и чистки по урону используем только топ. Прочерк означает, что данных нет.";
  const asc = $("#friends-sort-order").value === "asc";
  const sort = $("#player-directory-sort").value;
  const weapons = scope === "incoming" && (summary.incomingWithWeapons > 0 || sort === "weapon");
  $("#friends-weapon-heading").hidden = !weapons;
  $("#friends-weekly-heading").hidden = weapons && !summary.incomingRanked && sort !== "damage" && subset.value !== "top";
  $('[data-directory-sort="damage"]').textContent = weeklyOnly ? "Урон за неделю" : "Урон";
  const order = $("#friends-sort-order");
  order.textContent = asc ? "↑" : "↓";
  order.title = asc ? "По возрастанию. Сменить на убывание" : "По убыванию. Сменить на возрастание";
  order.setAttribute("aria-label", order.title);
  for (const button of document.querySelectorAll("[data-directory-sort]")) {
    const active = sort === button.dataset.directorySort;
    button.closest("th").setAttribute("aria-sort", !active ? "none" : asc ? "ascending" : "descending");
  }
  const filters = ["authority", "talents"].filter((key) => $("#player-directory-" + key).value).length
    + (search && $("#player-directory-age").value !== "0" ? 1 : 0);
  const extraSort = !["talents", "authority", "beard", "damage", "weapon"].includes(sort);
  $("#friends-filter-toggle").textContent = extraSort
    ? $("#player-directory-sort").selectedOptions[0].textContent + (asc ? " ↑" : " ↓")
    : filters ? "Фильтры (" + filters + ")" : "Фильтры";
  $("#friends-filter-reset").hidden = !filters && !subset.value && !$("#player-directory-search").value && !asc && sort === "talents";
}

function friendDirectoryParams() {
  const scope = $("#player-directory-scope").value;
  const params = new URLSearchParams({
    page: state.playerDirectoryPage, scope, sort: $("#player-directory-sort").value,
    order: $("#friends-sort-order").value, subset: $("#player-directory-subset").value,
  });
  if (scope === "new") params.set("maxAgeDays", $("#player-directory-age").value);
  for (const [key, selector] of [["search", "search"], ["minAuthority", "authority"], ["minTalents", "talents"]]) {
    const value = $("#player-directory-" + selector).value.trim();
    if (value) params.set(key, value);
  }
  if ($("#friends-include-unknown").checked) params.set("includeUnknownTalents", "true");
  if (scope === "ids") params.set("ids", state.friendCustomIds.join(","));
  return params;
}

function syncFriendPages(page = 0, pages = 0) {
  const select = $("#player-directory-page");
  const visible = pages > 1;
  $("#friends-table-tools .player-directory-paging").hidden = !visible;
  $("#player-directory-prev").disabled = $("#player-directory-first").disabled = !visible || page <= 0;
  $("#player-directory-next").disabled = $("#player-directory-last").disabled = !visible || page + 1 >= pages;
  select.disabled = !visible;
  if (!visible) return;
  // Large imported directories must not turn a single page of 50 players
  // into thousands of DOM nodes. Keep nearby pages and the two end buttons.
  const size = Math.min(500, pages);
  const first = Math.max(0, Math.min(page - Math.floor(size / 2), pages - size));
  const key = first + "/" + pages;
  if (select.dataset.range !== key) {
    select.replaceChildren(...Array.from({ length: size }, (_, i) =>
      new Option((first + i + 1) + " из " + pages, String(first + i + 1))));
    select.dataset.range = key;
  }
  select.value = String(page + 1);
}

function openFriendPage(page) {
  const last = state.playerDirectoryPages - 1;
  if (!Number.isInteger(page) || page < 0 || page > last || page === state.playerDirectoryPage) return;
  state.playerDirectoryPage = page;
  // The list resets its own scroll after loading. Keep the controls and
  // section tabs in the same place for users moving between pages.
  void refreshPlayerDirectory();
}

async function refreshPlayerDirectory({ refresh = false, keepScroll = false, cachedOnly = false } = {}) {
  const version = ++state.playerDirectoryRequestVersion;
  const accountId = friendAccountId();
  syncDirectoryFilters();
  const scope = $("#player-directory-scope").value;
  if (["new", "all"].includes(scope) && (!state.friendDiscovery || refresh || state.friendDiscoveryScope !== scope)) {
    void loadFriendDiscovery();
  }
  state.friendDiscoveryScope = scope;
  const params = friendDirectoryParams();
  if (refresh) params.set("refresh", "true");
  if (cachedOnly) params.set("cachedOnly", "true");
  const note = $("#player-directory-note");
  if (scope === "ids") {
    if (!state.friendCustomIds.length) {
      state.playerDirectoryRows = [];
      state.friendFilterPending = false;
      state.playerDirectoryPage = state.playerDirectoryTotal = state.playerDirectoryMissingTalents = 0;
      state.playerDirectoryMissingAchievements = 0;
      state.playerDirectoryMissingBeards = state.playerDirectoryStaleBeards = 0;
      state.playerDirectoryPages = 1;
      note.textContent = "После проверки здесь появятся найденные игроки. Заявки при проверке не отправляются.";
      $("#player-directory-body").replaceChildren();
      syncFriendPages();
      updateFriendSelection();
      return { emptyList: true };
    }
  }
  note.textContent = "Обновляем список…";
  try {
    const payload = await apiRequest("GET", "/api/friends/catalog?" + params);
    if (version !== state.playerDirectoryRequestVersion || accountId !== friendAccountId()
      || String(payload.selfUserId) !== accountId) return null;
    if (payload.needsRefresh) {
      state.friendFilterPending = false;
      note.textContent = "Новые данные сохранены. Обновите список после паузы.";
      updateFriendSelection();
      return null;
    }
    const { collected, summary } = payload;
    state.friendFilterPending = false;
    if (state.playerDirectoryAccountId && state.playerDirectoryAccountId !== accountId) state.friendSelection.clear();
    state.playerDirectoryAccountId = accountId;
    state.friendsSummary = summary;
    renderFriendsActionSummary();
    state.playerDirectoryPage = collected.page;
    state.playerDirectoryTotal = collected.uniqueIds.total;
    state.playerDirectoryRows = collected.uniqueIds.values;
    state.playerDirectoryMissingTalents = collected.uniqueIds.missingTalents ?? state.playerDirectoryRows.filter(row => row.talentPointsTotal == null).length;
    state.playerDirectoryMissingAchievements = collected.uniqueIds.missingAchievements ?? state.playerDirectoryTotal;
    state.playerDirectoryMissingBeards = collected.uniqueIds.missingBeards ?? state.playerDirectoryTotal;
    state.playerDirectoryStaleBeards = collected.uniqueIds.staleBeards ?? 0;
    state.playerDirectoryPages = Math.max(1, Math.ceil(collected.uniqueIds.total / collected.pageSize));
    syncDirectoryFilters();
    setFriendSearchView(collected);
    const total = state.playerDirectoryTotal;
    const start = collected.page * collected.pageSize + 1;
    const end = start + state.playerDirectoryRows.length - 1;
    const noteParts = [total ? `${formatNumber(start)}–${formatNumber(end)} из ${formatNumber(total)}`
      : scope === "new" && !collected.available && collected.catalogTotal ? "Пока некого пригласить. Пополните каталог или проверьте знакомые ID."
      : scope === "new" && !collected.available ? "Здесь появятся игроки, которых можно пригласить."
      : scope === "all" && !collected.directory?.total ? "В каталоге пока нет игроков." : "Найдено 0"];
    if (scope === "friends" && total === summary.friendsTotal) {
      if (summary.newFriends) noteParts.push("новых за 7 дней " + friendNumber(summary.newFriends));
      if (summary.friendsWithDamage != null) noteParts.push("с уроном " + friendNumber(summary.friendsWithDamage));
      if (summary.newFriends == null) noteParts.push("история состава недоступна");
    }
    const showBreakdown = scope === "new" && collected.catalogTotal > 0;
    $("#friends-directory-title").textContent = showBreakdown
      ? "Доступно " + formatNumber(collected.available) + " из " + formatNumber(collected.catalogTotal) + " · почему?"
      : "Откуда данные";
    const breakdown = $("#friends-directory-breakdown");
    breakdown.hidden = !showBreakdown;
    if (showBreakdown) {
      const known = summary.incomingTotal != null;
      const exclusions = [
        ["Уже в друзьях", collected.skippedExisting],
        ["Входящие заявки", known ? collected.skippedIncoming : null],
        ["Исходящие в игре", known ? collected.skippedOutgoing : null],
        ["Приглашали ранее", known ? collected.skippedSent - collected.skippedOutgoing : collected.skippedSent],
        ["Нет мест у игрока", collected.skippedFull],
      ];
      if (total < collected.available) {
        noteParts.push("с учётом фильтров");
        exclusions.push(["Скрыты фильтрами", collected.available - total]);
      }
      breakdown.innerHTML = exclusions.map(([label, count]) =>
        `<div><dt>${label}</dt><dd>${friendNumber(count)}</dd></div>`).join("");
    }
    if (state.playerDirectoryMissingTalents && state.friendView !== "heat") {
      noteParts.push("без данных о талантах " + formatNumber(state.playerDirectoryMissingTalents));
    }
    if (scope === "all" && total && !params.get("search")) noteParts.push("включая друзей и заявки");
    if (scope === "sent") noteParts.push("в игре и в истории Pbot");
    if (summary.incomingTotal == null) noteParts.push("статус заявок неизвестен, приглашения приостановлены");
    if (summary.weeklyTotal == null) noteParts.push("топ урона недоступен");
    note.textContent = noteParts.join(" · ");
    $("#friends-directory-help").textContent = ({
      friends: "Состав загружаем из игры. Первое открытие запоминает список. Метка «Новый друг» действует 7 дней с момента, когда Pbot заметил добавление. Даты добавления старых друзей игра не сообщает.",
      new: "Ищем по вашему каталогу. Друзей, входящие заявки и тех, кого вы уже приглашали, пропускаем."
        + (collected.skippedFull ? " Если у игрока 5 000 друзей, скрываем его на 6 часов." : "")
        + " Метка «Новый в каталоге» действует 7 дней после первого обнаружения.",
      all: "Здесь весь каталог Pbot и текущие связи этого аккаунта, включая игроков без профиля. Подпись рядом с ником показывает ваши отношения в игре.",
      incoming: "Время и сила оружия приходят вместе с заявкой. В строке показан сильнейший удар, по нажатию на ID видны все три. Урон оружия не влияет на автоприём и чистку.",
      sent: "«Заявка в игре» подтверждена сервером. «Приглашали ранее» означает, что Pbot отправлял заявку, её текущий статус неизвестен.",
      ids: "Профили найдены по вашим ID. Статус заявок и дружбы сверяем с игрой перед отправкой.",
    })[scope];
    for (const row of state.playerDirectoryRows) if (state.friendSelection.has(row.userId)) friendPick(row, true);
    if (scope === "incoming" && !total && summary.incomingTotal === 0) state.friendSelection.clear();
    const empty = params.get("subset") === "noBeard" && summary.incomingTotal != null
      ? "Борода проверена у всех игроков по этим условиям. Сбросьте фильтр, чтобы увидеть данные."
      : params.get("subset") === "noAchievements" && summary.incomingTotal != null
      ? "Все достижения по этим условиям проверены. Сбросьте фильтр, чтобы увидеть данные."
      : params.get("subset") === "noTalents" && summary.incomingTotal != null
      ? "Нет игроков с неизвестными талантами. Сбросьте фильтр, чтобы увидеть заполненные данные."
      : !$("#friends-filter-reset").hidden ? "По этим условиям игроков нет. Сбросьте фильтры."
      : scope === "incoming" ? (summary.incomingTotal == null ? "Не удалось получить заявки. Обновите список." : "Входящих заявок нет.")
        : scope === "sent" ? "Отправленных заявок нет." : scope === "friends" ? "Друзей пока нет. Откройте «Найти друзей»."
          : scope === "new" ? "Пока некого пригласить. Соберите игроков из игры или проверьте знакомые ID на вкладке «По ID»." : "Каталог пока пуст.";
    const table = $(".friends-catalog-table");
    const scrollTop = keepScroll ? table.scrollTop : 0;
    const columns = 4 + Number(!$("#friends-weekly-heading").hidden) + Number(!$("#friends-weapon-heading").hidden);
    $("#player-directory-body").innerHTML = state.playerDirectoryRows.map(directoryRow).join("")
      || `<tr class="friend-empty"><td colspan="${columns}">${escapeHtml(empty)}</td></tr>`;
    table.scrollTop = scrollTop;
    syncFriendPages(collected.page, state.playerDirectoryPages);
    const reading = payload.beardRead || payload.talentRead;
    if (reading && !state.friendsBatchRunning) void followTalentRead(reading, accountId);
    updateFriendSelection();
    return payload;
  } catch (error) {
    if (version === state.playerDirectoryRequestVersion) {
      note.textContent = error.message;
      state.friendFilterPending = false;
      state.playerDirectoryAccountId = "";
      syncFriendPages();
      state.playerDirectoryRows = [];
      $("#player-directory-body").innerHTML = "";
      clearFriendListFeedback();
      updateFriendSelection();
    }
    return null;
  }
}

async function checkFriendIdList() {
  const ids = $("#friends-custom-ids").value.trim();
  const status = $("#friends-custom-result");
  if (!ids) {
    status.textContent = "Вставьте ID игроков для проверки.";
    return;
  }
  const accountId = friendAccountId();
  const version = ++state.friendCustomVersion;
  state.friendSelection.clear();
  state.friendCustomIds = [];
  clearFriendListFeedback();
  clearFriendPlan();
  void refreshPlayerDirectory();
  status.textContent = "Проверяем ID игроков…";
  try {
    const result = await runWithFriendsBatchProgress(() => apiRequest("POST", "/api/friends/refresh-players", {
      ids, verifyProfiles: true, expectedAccountId: accountId,
    }));
    if (version !== state.friendCustomVersion || accountId !== friendAccountId()) return;
    state.friendCustomIds = result.verifiedIds || [];
    status.textContent = [
      result.cancelled ? "Остановлено" : "Проверка завершена",
      "найдено " + state.friendCustomIds.length + " из " + result.total,
      result.skippedSelf && "свой ID пропущен",
      state.friendCustomIds.length > 0 && "можно приглашать без проверки талантов",
    ].filter(Boolean).join(" · ");
    if ($("#player-directory-scope").value === "ids") await refreshPlayerDirectory({ refresh: true });
  } catch (error) {
    if (version === state.friendCustomVersion && accountId === friendAccountId()) status.textContent = error.message;
  }
}

// A large server-side read can outlive a page reload. Reattach the progress
// and stop button without submitting the list again.
async function followTalentRead(active, accountId) {
  const last = await runWithFriendsBatchProgress(async () => {
    while (accountId === friendAccountId() && !state.serverStopped) {
      await delay(800);
      if (accountId !== friendAccountId()) return;
      const progress = await refreshFriendsBatchProgress(true);
      if (!progress || progress.active?.id !== active.id) {
        return progress?.last?.id === active.id ? progress.last : null;
      }
    }
  }, { follow: active });
  if (!last || accountId !== friendAccountId()) return;
  $("#friends-profile-status").textContent = last.error || talentReadMessage({
    cancelled: last.status === "cancelled", refreshed: last.okCount, unavailable: last.failCount, total: last.total,
    beardOnly: last.kind === "beard",
    achievements: last.achievements, achievementsRead: last.achievementsRead, completed: last.completed,
  });
  await refreshPlayerDirectory();
}

function talentReadMessage(result) {
  const unavailable = result.achievements ? result.completed - result.achievementsRead : result.unavailable;
  return [result.cancelled && "Остановлено",
    (result.beardOnly ? "Борода проверена у " + formatNumber(result.refreshed)
      : result.achievements ? "Достижения проверены у " + formatNumber(result.achievementsRead)
      : "Таланты прочитаны у " + formatNumber(result.refreshed)) + " из " + formatNumber(result.total),
    !result.achievements && result.achievementsRead && "достижения проверены у " + formatNumber(result.achievementsRead),
    result.skippedKnown && "уже известны " + formatNumber(result.skippedKnown),
    unavailable > 0 && "нет данных " + formatNumber(unavailable),
  ].filter(Boolean).join(" · ");
}

async function refreshFriendProfiles(singleId = null, achievements = false) {
  const accountId = friendAccountId();
  if (!accountId || state.playerDirectoryAccountId !== accountId || state.friendFilterPending || state.friendsBatchRunning) return;
  const selected = [...state.friendSelection.values()];
  const missing = selected.filter(row => achievements ? !row.achievementsChecked : row.talentPointsTotal == null);
  let payload;
  if (singleId) {
    payload = { ids: [singleId], force: true };
  } else if (selected.length) {
    if (achievements && !missing.length) return;
    payload = { talentsOnly: true, ids: (missing.length ? missing : selected).map(row => row.userId), force: !missing.length };
  } else {
    if (!(achievements ? state.playerDirectoryMissingAchievements : state.playerDirectoryMissingTalents)) return;
    const params = friendDirectoryParams();
    params.delete("page");
    payload = { talentsOnly: true, filters: Object.fromEntries(params) };
  }
  if (achievements) {
    payload.achievements = true;
    payload.limit = Number($("#friends-achievement-limit").value) || null;
    payload.intervalMs = Number($("#friends-achievement-interval").value);
  }
  const message = achievements ? "Проверяем достижения и таланты…" : singleId ? "Обновляем профиль…" : selected.length ? "Читаем таланты отмеченных игроков…"
    : "Читаем недостающие таланты на всех страницах списка…";
  await submitFriendRead(payload, message, accountId, Boolean(singleId));
}

async function refreshFriendBeards(singleId = null) {
  const accountId = friendAccountId();
  if (!accountId || state.playerDirectoryAccountId !== accountId || state.friendFilterPending
    || state.friendsBatchRunning || state.friendSubmitting) return;
  const payload = { beardOnly: true };
  if (singleId) {
    payload.ids = [singleId];
    payload.force = true;
  } else {
    const { ids, missing, stale, refreshStale } = beardReadSelection();
    if (!missing && !(refreshStale && stale)) return;
    if (ids) payload.ids = ids;
    else {
      const params = friendDirectoryParams();
      params.delete("page");
      payload.filters = Object.fromEntries(params);
    }
    payload.refreshStale = refreshStale;
    payload.limit = Number($("#friends-beard-limit").value) || null;
    payload.intervalMs = Number($("#friends-beard-interval").value);
  }
  await submitFriendRead(payload, "Проверяем срок роста бороды…", accountId, Boolean(singleId));
}

async function submitFriendRead(payload, pendingMessage, accountId, keepScroll) {
  const scope = $("#player-directory-scope").value;
  const status = $("#friends-profile-status");
  status.textContent = pendingMessage;
  clearFriendListFeedback();
  clearFriendPlan();
  let message;
  try {
    const result = await runWithFriendsBatchProgress(() => apiRequest("POST", "/api/friends/refresh-players", {
      ...payload, expectedAccountId: accountId,
    }));
    if (accountId !== friendAccountId()) return;
    for (const [id, total] of Object.entries(result.knownTalents || {})) {
      const row = state.friendSelection.get(id);
      if (row) row.talentPointsTotal = total;
    }
    for (const id of result.checkedAchievements || []) {
      const row = state.friendSelection.get(id);
      if (row) row.achievementsChecked = true;
    }
    for (const id of result.checkedBeards || []) {
      const row = state.friendSelection.get(id);
      if (row) row.beardCheckedAt = new Date().toISOString();
    }
    message = talentReadMessage(result);
  } catch (error) {
    message = error.message;
  }
  if (accountId !== friendAccountId() || scope !== $("#player-directory-scope").value) return;
  status.textContent = message;
  // A stopped or interrupted run may still have saved many successes.
  await refreshPlayerDirectory({ keepScroll });
}

// Rules can only check suitable incoming rows in the normal list. Rejections
// from a dry run must never become manual picks or actionable decisions.
function markIncomingRequests(payload, accountId) {
  if (String(payload.selfUserId) !== accountId || friendAccountId() !== accountId
    || $("#player-directory-scope").value !== "incoming" || manualInboxSelectionActive()) return;
  clearFriendPlan();
  const note = $("#friends-list-feedback");
  if (payload.dryRun !== true || payload.cancelled || payload.stoppedStatus || payload.notAttemptedTotal) {
    note.textContent = "Проверка прервана. Заявки не отмечены.";
    return;
  }
  for (const row of payload.results || []) {
    if (row.action !== "accept" || !/^[1-9]\d*$/.test(String(row.userId))
      || row.failedCriteria?.length || row.unknownCriteria?.length) continue;
    friendPick({ ...row, userId: String(row.userId), isIncoming: true, isFriend: false }, true);
    if (state.friendSelection.size >= 500) break;
  }
  syncFriendChecks();
  const count = state.friendSelection.size;
  if (count) $("#friends-request-rules").open = false;
  const summary = [count ? "Отмечено по условиям · " + formatNumber(count) : "Подходящих заявок нет"];
  if (payload.skippedUnknownCriteria) summary.push("Без данных · " + formatNumber(payload.skippedUnknownCriteria));
  if (payload.declinedCount) summary.push("Ниже порога · " + formatNumber(payload.declinedCount));
  note.textContent = summary.join(". ") + ".";
  if (count) $("#friends-selection-bar").scrollIntoView({ block: "nearest" });
}

// Only removals and interactions require a separate review panel.
function clearFriendPlan() {
  state.friendPlan = null;
  state.friendPlanVersion++;
  const result = $("#friends-operation-result");
  result.hidden = true;
  result.innerHTML = "";
}

function friendPlanRows(kind, options, payload) {
  return (payload.results || []).map((row) => ({
    ...row,
    userId: String(row.toUserId ?? row.userId),
    action: kind === "cleanup" ? "remove" : kind === "action" ? options.type : row.action,
  }));
}

function friendDecisionTitle(action) {
  return ({ accept: "Принять", decline: "Отклонить", remove: "Удалить" })[action]
    || INTERACTION_ACTION_META[action]?.label || action;
}

function friendPlanOptions(kind) {
  return kind === "cleanup" ? collectFriendsCleanupOptions() : kind === "accept" ? collectFriendsBatchOptions() : collectFriendsActionOptions();
}

function selectedFriendDecisions() {
  const plan = state.friendPlan;
  if (!plan) return [];
  return [...document.querySelectorAll("[data-friend-decision]:checked")].map((input) => {
    const { userId, action } = plan.rows[Number(input.dataset.friendDecision)];
    return { userId, action };
  });
}

function updateFriendDecisionButton() {
  const button = $("#friends-confirm-plan");
  if (!button) return;
  const approved = selectedFriendDecisions();
  const count = approved.length;
  const summary = $("#friends-decision-count");
  button.classList.toggle("action-button-danger", approved.some((item) => item.action === "remove" || item.action === "decline"));
  summary.textContent = (state.friendPlan.kind === "cleanup" ? "К удалению " : "Выбрано ") + formatNumber(count);
  if (state.friendPlan.rows.length > count) summary.textContent += " · пропустить " + formatNumber(state.friendPlan.rows.length - count);
  const verb = state.friendPlan.kind === "cleanup" ? "Удалить" : "Выполнить";
  const cost = approved[0]?.action === "Fight" ? " · " + formatNumber(count * state.friendPlan.price) + " папирос" : "";
  button.textContent = verb + " (" + formatNumber(count) + ")" + cost;
  button.disabled = !count || state.friendsBatchRunning;
  const selectAll = $("#friends-check-plan");
  selectAll.checked = count === state.friendPlan?.rows.length;
  selectAll.indeterminate = count > 0 && !selectAll.checked;
}

function renderFriendDecisions(kind, options, payload, approvedTotal = 0, automatic = false) {
  const rows = friendPlanRows(kind, options, payload);
  const preview = payload.dryRun && !payload.cancelled && !payload.stoppedStatus;
  const summary = [];
  if (kind === "accept") {
    summary.push((preview ? "К приёму " : "Принято ") + payload.acceptedCount,
      (preview ? "к отказу " : "отклонено ") + payload.declinedCount);
    if (payload.skippedEligibleOverflow) summary.push("остались в очереди " + payload.skippedEligibleOverflow);
  } else if (kind === "cleanup") {
    const onlyDamage = options.minWeeklyDamage != null && options.minTalents == null && options.minAuthority == null;
    summary.push((preview ? "К удалению " : "Удалено ") + payload.okCount, onlyDamage
      ? "проверено по урону " + formatNumber(payload.evaluatedTotal - payload.skippedUnknownCriteria)
      : "проверено " + formatNumber(payload.evaluatedTotal));
    if (payload.byTalents != null) {
      summary.push("по талантам " + formatNumber(payload.byTalents), "по авторитету " + formatNumber(payload.byAuthority));
    }
  } else {
    summary.push(friendDecisionTitle(options.type), (preview ? "подобрано " : "успешно ") + formatNumber(payload.okCount));
    if (payload.selection?.shortfall) summary.push("не хватило целей " + formatNumber(payload.selection.shortfall));
    if (payload.selection?.unaffordable) summary.push("не хватает папирос ещё на " + formatNumber(payload.selection.unaffordable));
    if (payload.selection?.price) {
      summary.push(preview ? "на балансе " + friendNumber(payload.selection.balance) + " папирос"
        : "потрачено " + formatNumber(payload.okCount * payload.selection.price) + " папирос");
    }
  }
  if (payload.missingRequests) summary.push("уже нет во входящих " + formatNumber(payload.missingRequests));
  if (payload.skippedUnknownCriteria) summary.push("не хватает данных по " + formatNumber(payload.skippedUnknownCriteria));
  if (payload.talentTotalsCached) summary.push("из кэша " + formatNumber(payload.talentTotalsCached));
  if (!payload.dryRun && approvedTotal > rows.length + payload.notAttemptedTotal) {
    summary.push("перестали подходить " + (approvedTotal - rows.length - payload.notAttemptedTotal));
  }
  if (payload.notAttemptedTotal) summary.push("не отправлено " + payload.notAttemptedTotal);
  if (payload.failCount) summary.push("ошибок " + payload.failCount);
  if (payload.cancelled && payload.dryRun) summary.splice(0, summary.length, "Проверка отменена. Действия не отправлены.");
  const text = summary.join(" · ");
  const remaining = summary.slice(kind === "action" ? 2 : kind === "accept" ? 2 : 1);
  const details = preview && rows.length
    ? '<span id="friends-decision-count"></span>' + (remaining.length ? " · " + escapeHtml(remaining.join(" · ")) : "")
    : escapeHtml(text);
  appendLog("Friends", (automatic ? "Автоприём · " : preview ? "Проверка · " : "") + text);
  if (automatic && (state.friendPlan || state.friendView !== "requests")) return;
  clearFriendPlan();
  const target = $("#friends-operation-result");
  target.hidden = false;
  const heading = preview ? rows.length ? "Проверьте список" : payload.selection?.unaffordable ? "Не хватает папирос" : "Нет подходящих игроков"
    : payload.cancelled ? "Остановлено" : automatic ? "Автоприём" : "Результат";
  target.innerHTML = `<div class="card-head"><h2>${heading}</h2>
    <button class="text-button" type="button" id="friends-close-plan">Закрыть</button></div>
    <p class="friends-decision-summary">${details}</p>`;
  if (preview && payload.skippedUnknownCriteria) {
    const reasons = [];
    if (options.minWeeklyDamage != null) reasons.push("Вне недельного топа урон неизвестен.");
    if (options.minTalents != null && payload.talentTotalsUnavailable) reasons.push("Часть личных дел не загрузилась.");
    target.insertAdjacentHTML("beforeend", '<p class="inline-note">' +
      reasons.join(" ") + ' Игроки без подтверждённых данных пропущены.</p>');
  }
  if (preview && rows.length) {
    state.friendPlan = { kind, rows, accountId: friendAccountId(), signature: JSON.stringify(options), price: payload.selection?.price ?? 100 };
    const list = rows.map((row, index) => {
      const bad = row.action === "remove" || row.action === "decline";
      const failures = row.failedCriteria || [];
      const stats = kind === "action" ? "Авторитет " + friendNumber(row.authority)
        : kind === "cleanup" ? [
          failures.includes("authority") && (options.minTalents != null ? "Таланты неизвестны · " : "") +
            "Авторитет " + friendNumber(row.authority) + " < " + friendNumber(options.minAuthority),
          failures.includes("talentPointsTotal") && "Таланты " + friendNumber(row.talentPointsTotal) + " < " + friendNumber(options.minTalents),
          failures.includes("weeklyDamage") && "Урон " + friendNumber(row.weeklyDamage) + " < " + friendNumber(options.minWeeklyDamage),
        ].filter(Boolean).join(" · ")
        : [options.minTalents != null && "Таланты " + friendNumber(row.talentPointsTotal ?? row.talentsCount),
          options.minWeeklyDamage != null && "Урон " + friendNumber(row.weeklyDamage)].filter(Boolean).join(" · ");
      return `<label class="friends-decision">
        <input type="checkbox" checked data-friend-decision="${index}">
        <span translate="no">${escapeHtml(row.nickname || "Игрок")} <small>${escapeHtml(row.userId)}</small></span>
        <span>${escapeHtml(stats)}</span>
        <b class="${bad ? "is-negative" : ""}">${escapeHtml(friendDecisionTitle(row.action))}</b>
        <b class="friend-decision-skip">Пропустить</b>
      </label>`;
    }).join("");
    target.insertAdjacentHTML("beforeend", `<div class="friends-decisions">${list}</div>
      <div class="friends-decision-controls"><label class="toggle"><input id="friends-check-plan" type="checkbox" checked> Все в списке</label>
      <button id="friends-confirm-plan" type="button" data-friend-operation class="action-button">Выполнить</button></div>`);
    updateFriendDecisionButton();
  } else if (payload.failCount) {
    const failed = rows.filter((row) => row.ok === false).slice(0, 5);
    for (const row of failed) {
      const line = document.createElement("p");
      line.className = "friends-batch-error";
      line.textContent = (row.nickname || row.userId) + " · " + (row.data?.message || row.data?.error || "HTTP " + (row.status || "?"));
      target.append(line);
    }
  }
  if (!automatic) {
    target.scrollIntoView({ block: "nearest" });
    target.focus({ preventScroll: true });
  }
}

function showFriendOperationMessage(text, focus = false) {
  const target = $("#friends-operation-result");
  target.hidden = false;
  target.textContent = text;
  if (focus) target.scrollIntoView({ block: "nearest" });
}

async function runFriendDecision(kind, { dryRun = true, automatic = false } = {}) {
  if (kind === "accept" && (manualInboxSelectionActive() || (!automatic && !dryRun))) return null;
  const accountId = friendAccountId();
  const plan = state.friendPlan;
  const form = kind === "cleanup" ? "#friends-cleanup-rules" : kind === "accept" ? "#friends-request-rules" : ".friends-action-card";
  if (![...document.querySelectorAll(form + " input[type=number]")].every((field) => {
    if (field.checkValidity()) return true;
    const details = field.closest("details");
    if (details) details.open = true;
    return field.reportValidity();
  })) return null;
  const options = friendPlanOptions(kind);
  if (kind === "accept" && dryRun) options.max = Math.min(500, options.max);
  const approved = dryRun || automatic ? undefined : selectedFriendDecisions();
  if (approved && (!approved.length || plan?.kind !== kind || plan.accountId !== accountId || plan.signature !== JSON.stringify(options))) {
    clearFriendPlan();
    showFriendOperationMessage("Условия изменились. Проверьте список заново.", true);
    return null;
  }
  if (kind === "cleanup" && options.minTalents == null && options.minAuthority == null && options.minWeeklyDamage == null) {
    clearFriendPlan();
    showFriendOperationMessage("Укажите хотя бы один порог — авторитет, таланты или урон за неделю.", true);
    return null;
  }
  if (approved) {
    const remove = approved.filter((item) => item.action === "remove").length;
    const decline = approved.filter((item) => item.action === "decline").length;
    if (remove && !window.confirm("Удалить из друзей отмеченных игроков (" + remove + ")?")) return null;
    if (decline && !window.confirm("Обработать отмеченные заявки (" + approved.length + ")? Из них будет отклонено " + decline + ".")) return null;
  }
  if (!automatic) {
    clearFriendPlan();
    showFriendOperationMessage(dryRun ? "Подбираем игроков…" : "Выполняем отмеченные действия…");
  }
  const version = state.friendPlanVersion;
  const endpoint = kind === "accept" ? "accept-requests" : kind;
  try {
    const payload = await runWithFriendsBatchProgress(() => apiRequest("POST", "/api/friends/" + endpoint, {
      ...options, expectedAccountId: accountId, dryRun, approved,
    }));
    if (accountId !== friendAccountId()) return null;
    if (!dryRun) {
      clearFriendListFeedback();
      if (kind === "action" && options.type === "Fight") void handleEconomyRefresh().catch(() => {});
      if (kind === "accept" || kind === "cleanup") state.aboutSponsorFriendStatusesLoaded = false;
      if (kind === "accept") {
        for (const row of payload.results || []) if (row.ok) state.friendSelection.delete(String(row.userId));
      }
      if (payload.stoppedStatus !== 429 && (kind !== "action" && (payload.results?.length || payload.missingRequests) || payload.cancelled)) {
        await refreshPlayerDirectory({ refresh: true });
      }
    }
    if (accountId !== friendAccountId() || (dryRun && version !== state.friendPlanVersion)) return null;
    if (kind === "cleanup" && dryRun && !payload.cancelled && Array.isArray(payload.friendWeeklyTotals)) {
      state.friendsSummary = { ...state.friendsSummary, friendsTotal: payload.requestedTotal,
        friendsInTop: payload.friendWeeklyTotals.length, friendWeeklyTotals: payload.friendWeeklyTotals };
      renderFriendsActionSummary();
    }
    renderFriendsResult(payload);
    if (kind === "accept" && dryRun) markIncomingRequests(payload, accountId);
    else if (!automatic || payload.results?.length || payload.failCount) {
      renderFriendDecisions(kind, options, payload, approved?.length, automatic);
    }
    setServerStatus(payload.failCount ? "Часть действий не выполнена" : "Готово", payload.failCount ? "error" : "ok");
    return payload;
  } catch (error) {
    if (accountId !== friendAccountId()) return null;
    if (!automatic || (!state.friendPlan && state.friendView === "requests")) showFriendOperationMessage(error.message, !automatic);
    appendDiagnosticError("friends", error);
    setServerStatus("Ошибка операции", "error");
    return null;
  }
}


function selectedHeatRecipients() {
  return [...state.friendSelection.values()].filter((item) => item.isFriend).map((item) => item.userId);
}

function syncFriendHeatButtons() {
  const heat = state.friendHeat;
  const count = selectedHeatRecipients().length;
  const busy = state.friendHeatBusy;
  $("#friends-objective-back").disabled = !!(state.friendsBatchRunning || busy);
  const canSend = !busy && heat?.types.some((row) => row.unlocked);
  $("#friends-heat-return").hidden = !count || state.friendView === "heat";
  $("#friends-heat-return").textContent = "Отправить подогрев (" + formatNumber(count) + ")";
  $("#friends-heat-recipients").textContent = count
    ? "Отмечено " + formatNumber(count) + " · " + [...state.friendSelection.values()].filter((item) => item.isFriend)
      .slice(0, 3).map((item) => item.nickname || item.userId).join(", ") + (count > 3 ? " и ещё " + (count - 3) : "")
    : "Отметьте получателей в списке ниже или отправьте всем.";
  $("#friends-heat-max").disabled = busy || !heat?.receivable;
  $("#friends-heat-reload").disabled = busy;
  $("#friends-heat-count").disabled = busy || !heat?.receivable;
  updateHeatEstimate();
  $("#friends-heat-type").disabled = !canSend;
  $("#friends-heat-all").disabled = !canSend || !heat?.friendsTotal;
  $("#friends-heat-selected").disabled = !canSend || !count;
  $("#friends-heat-selected").textContent = "Отмеченным (" + formatNumber(count) + ")";
  $("#friends-heat-all").textContent = heat ? "Всем (" + formatNumber(heat.friendsTotal) + ")" : "Всем друзьям";
}

function updateHeatEstimate() {
  const heat = state.friendHeat;
  const count = Number($("#friends-heat-count").value);
  const amount = heat?.energySteps?.[count - 1];
  const collect = $("#friends-heat-collect");
  collect.disabled = state.friendHeatBusy || !heat?.receivable || !amount;
  collect.textContent = amount ? "Забрать +" + formatNumber(amount) : "Забрать";
  const note = $("#friends-heat-estimate");
  const partial = heat?.partial && count === heat.receivable;
  const over = count > heat?.receivable && heat?.receivable > 0;
  note.hidden = !partial && !over;
  note.textContent = over ? "Сейчас можно забрать до " + formatNumber(heat.receivable) + " подарков."
    : partial ? "От последнего подарка поместится только +" + formatNumber(amount - (heat.energySteps[count - 2] || 0)) + " энергии." : "";
}

async function refreshFriendHeat(message = "") {
  const version = ++state.friendHeatVersion;
  const status = $("#friends-heat-info");
  state.friendHeatBusy = true;
  syncFriendHeatButtons();
  status.textContent = "Проверяем подогрев…";
  $("#friends-heat-result").textContent = message;
  try {
    const heat = await apiRequest("GET", "/api/podogrev/status");
    if (version !== state.friendHeatVersion || String(heat.selfUserId) !== friendAccountId()) return;
    state.friendHeat = heat;
    const count = $("#friends-heat-count");
    count.max = String(heat.receivable);
    count.value = heat.receivable ? String(Math.max(1, Math.min(heat.receivable, Math.trunc(Number(count.value)) || 1))) : "";
    count.placeholder = heat.receivable ? "" : "0";
    const stock = heat.energy != null && heat.maxEnergy != null
      ? "Энергия " + friendNumber(heat.energy) + "/" + friendNumber(heat.maxEnergy) + " · " : "";
    const reason = !heat.leftQuota ? "Лимит на сегодня исчерпан"
      : heat.energy != null && heat.maxEnergy != null && heat.energy >= heat.maxEnergy ? "Энергия полная"
        : !heat.receivable ? "Нет подарков" : "До " + friendNumber(heat.receivable) + " шт.";
    status.textContent = stock + "за день " + friendNumber(heat.claimedToday) + "/" + friendNumber(heat.dailyLimit) + " · " + reason;
    const select = $("#friends-heat-type");
    const available = heat.types.filter((row) => row.unlocked);
    const selected = available.find((row) => row.type === Number(select.value))
      || available.reduce((best, row) => !best || best.energy < row.energy ? row : best, null);
    select.replaceChildren(...heat.types.map((row) => {
      const option = document.createElement("option");
      option.value = row.type;
      option.selected = selected?.type === row.type;
      option.disabled = !row.unlocked;
      option.textContent = "+" + row.energy + " энергии" + (row.unlocked ? "" : " · от " + formatNumber(row.required) + " авторитета");
      return option;
    }));
    if (!selected) select.replaceChildren(new Option("Нет доступных подогревов", ""));
  } catch (error) {
    if (version !== state.friendHeatVersion) return;
    state.friendHeat = null;
    $("#friends-heat-type").replaceChildren();
    status.textContent = error.message;
  } finally {
    if (version === state.friendHeatVersion) {
      state.friendHeatBusy = false;
      syncFriendHeatButtons();
    }
  }
}

async function runFriendHeat(kind) {
  const heat = state.friendHeat;
  if (!heat || state.friendHeatBusy || String(heat.selfUserId) !== friendAccountId()) return;
  const body = { expectedAccountId: friendAccountId() };
  const collect = kind === "collect";
  if (collect) {
    if (!$("#friends-heat-count").reportValidity()) return;
    body.count = Number($("#friends-heat-count").value);
    body.expectedEnergy = heat.energySteps[body.count - 1];
    if (!body.expectedEnergy) return;
  } else {
    body.sendToAll = kind === "all";
    body.type = Number($("#friends-heat-type").value);
    if (body.sendToAll) body.expectedFriendsTotal = heat.friendsTotal;
    else body.recipientIds = selectedHeatRecipients();
    const row = heat.types.find((item) => item.type === body.type && item.unlocked);
    const count = body.sendToAll ? heat.friendsTotal : body.recipientIds.length;
    const group = body.sendToAll ? "всем друзьям" : "отмеченным друзьям";
    body.expectedEnergy = row?.energy;
    if (!row || !count || !window.confirm("Отправить подогрев +" + row.energy + " энергии " + group + " (" + formatNumber(count) + ")?")) return;
  }
  state.friendHeatBusy = true;
  syncFriendHeatButtons();
  $("#friends-heat-result").textContent = collect ? "Забираем подогрев…" : "Отправляем подогрев…";
  try {
    const result = await apiRequest("POST", collect ? "/api/podogrev/collect" : "/api/podogrev/send", body);
    if (body.expectedAccountId !== friendAccountId()) return;
    const message = collect ? (result.appliedEnergy > 0
      ? "Получено +" + friendNumber(result.appliedEnergy) + " энергии" : "Игра не начислила энергию. Проверьте лимит и запас.")
      : "Подогрев отправлен · получателей " + friendNumber(result.count)
        + (result.count < result.requested ? " из " + friendNumber(result.requested) : "");
    appendLog("Друзья", message);
    await refreshFriendHeat(message);
    if (collect) void handleEconomyRefresh().catch(() => {});
  } catch (error) {
    if (body.expectedAccountId !== friendAccountId()) return;
    state.friendHeatBusy = false;
    state.friendHeat = null;
    $("#friends-heat-result").textContent = error.message + " Обновите данные перед повтором.";
    syncFriendHeatButtons();
  }
}

function friendDiscoveryPeriod(minutes) {
  return ({ 60: "каждый час", 360: "каждые 6 часов", 720: "каждые 12 часов", 1440: "раз в сутки" })[minutes];
}

function renderFriendDiscovery(message = "") {
  const settings = state.friendDiscovery;
  const period = $("#friends-discovery-period");
  const minutes = $("#friends-discovery-interval");
  const save = $("#friends-discovery-save");
  const preset = friendDiscoveryPeriod(settings?.intervalMinutes);
  if (!state.friendDiscoveryDirty) {
    period.value = !settings?.enabled ? "0" : preset ? String(settings.intervalMinutes) : "custom";
    minutes.value = String(settings?.intervalMinutes ?? 360);
  }
  period.disabled = !settings || state.friendDiscoverySaving;
  $("#friends-discovery-custom").hidden = period.value !== "custom";
  minutes.disabled = period.disabled || period.value !== "custom";
  save.disabled = period.disabled || !state.friendDiscoveryDirty;
  $("#friends-discovery").dataset.enabled = String(Boolean(settings?.enabled));
  $("#friends-discovery-title").textContent = "Автосбор игроков" + (!settings ? "" : settings.running ? " · идёт сбор"
    : settings.enabled ? " · " + (preset || "каждые " + formatNumber(settings.intervalMinutes) + " мин") : " · выкл.");
  $("#friends-discovery-status").textContent = message || (!settings ? "Загружаем настройки…" : [
    settings.running && (settings.enabled ? "Идёт сбор…" : "Завершаем сбор…"),
    settings.lastRunAt && "Последний сбор " + formatDate(settings.lastRunAt),
    settings.lastRunAt && "новых " + formatNumber(settings.added),
    settings.lastRunAt && !settings.lastError && "уже в каталоге " + formatNumber(settings.known),
    settings.unavailable?.length && "недоступны " + settings.unavailable.map(friendSourceLabel).join(", "),
    settings.lastError,
    settings.enabled && !settings.running && (Date.parse(settings.nextRunAt) <= Date.now()
      ? "Сбор начнётся, когда освободится очередь друзей" : "Следующий сбор " + formatDate(settings.nextRunAt)),
  ].filter(Boolean).join(" · ") || "Первый сбор начнётся после включения.");
}

async function loadFriendDiscovery(save = false) {
  const accountId = friendAccountId();
  if (!accountId || state.friendDiscoverySaving || state.serverStopped || state.authGateActive) return;
  const period = $("#friends-discovery-period").value;
  const minutes = $("#friends-discovery-interval");
  if (save && (!state.friendDiscovery || (period === "custom" && !minutes.reportValidity()))) return;
  const version = ++state.friendDiscoveryVersion;
  clearTimeout(state.friendDiscoveryTimer);
  const current = () => version === state.friendDiscoveryVersion && accountId === friendAccountId();
  const endpoint = "/api/friends/discovery";
  if (save) {
    state.friendDiscoverySaving = true;
    renderFriendDiscovery("Сохраняем настройки…");
  }
  let message = "";
  try {
    const data = save ? await apiRequest("POST", endpoint, {
      expectedAccountId: accountId, expectedVersion: state.friendDiscovery.version,
      enabled: period !== "0",
      intervalMinutes: period === "custom" ? minutes.valueAsNumber : Number(period) || state.friendDiscovery.intervalMinutes,
    }) : await apiRequest("GET", endpoint + "?expectedAccountId=" + encodeURIComponent(accountId));
    if (!current() || String(data.selfUserId) !== accountId) return;
    if (save) state.friendDiscoveryDirty = false;
    if (!state.friendDiscoveryDirty) {
      const previous = state.friendDiscovery;
      state.friendDiscovery = data;
      if (previous && data.lastRunAt !== previous.lastRunAt && data.added && !state.friendsBatchRunning
        && !state.friendFilterPending && !$("#friends-search-panel").hidden) {
        void refreshPlayerDirectory({ keepScroll: true });
      }
    }
  } catch (error) {
    message = error.message;
    if (save && current()) state.friendDiscoveryDirty = false;
  } finally {
    if (current()) {
      state.friendDiscoverySaving = false;
      renderFriendDiscovery(message);
      const settings = state.friendDiscovery;
      if (settings?.enabled || settings?.running || message) {
        const delay = settings?.running ? 5000 : Math.min(60_000, Math.max(10_000, Date.parse(settings?.nextRunAt) - Date.now() || 0));
        state.friendDiscoveryTimer = setTimeout(() => {
          if (current() && !$("#friends-search-panel").hidden && !document.hidden) void loadFriendDiscovery();
        }, delay);
      }
    }
  }
}

// Invalidate immediately on input. A debounced search must not leave the
// previous page's invitation enabled while a different filter is visible.
function bindFriendWorkspace() {
  $("#friends-achievement-key").innerHTML = friendAchievementIcons();
  $("#friends-read-achievements").addEventListener("click", () => refreshFriendProfiles(null, true));
  $("#friends-achievement-limit").addEventListener("change", updateAchievementPlan);
  $("#friends-achievement-interval").addEventListener("change", updateAchievementPlan);
  $("#friends-read-beard").addEventListener("click", () => refreshFriendBeards());
  for (const id of ["#friends-beard-limit", "#friends-beard-interval", "#friends-beard-stale"]) {
    $(id).addEventListener("change", updateBeardPlan);
  }
  $("#friends-discovery").addEventListener("toggle", event => {
    if (event.currentTarget.open) void loadFriendDiscovery();
  });
  $("#friends-discovery").addEventListener("input", () => {
    state.friendDiscoveryDirty = true;
    renderFriendDiscovery();
  });
  $("#friends-discovery-save").addEventListener("click", () => loadFriendDiscovery(true));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !$("#friends-search-panel").hidden) void loadFriendDiscovery();
  });
  $("#friends-objective-back").addEventListener("click", returnToFriendObjective);
  const closeMenus = target => {
    for (const menu of document.querySelectorAll(".friend-dropdown[open]")) {
      if (!menu.contains(target) || target.closest("button")) menu.open = false;
    }
  };
  document.addEventListener("click", event => closeMenus(event.target));
  $(".friends-dashboard-layout").addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    const menu = $(".friend-dropdown[open]");
    if (menu) { menu.open = false; menu.querySelector("summary").focus(); }
  });
  $("#friends-action-summary").addEventListener("click", (event) => {
    const view = event.target.closest("[data-friend-view]")?.dataset.friendView;
    if (view && view !== state.friendView) showFriendView(view);
  });
  for (const button of document.querySelectorAll("[data-directory]")) {
    button.addEventListener("click", () => showFriendView(state.friendView, button.dataset.directory));
  }
  $("#friends-auto-stop").addEventListener("click", () => {
    $("#friends-auto-accept").checked = false;
    stopFriendsAutoAccept();
  });
  $("#friends-heat-return").addEventListener("click", () => {
    const recipients = [...state.friendSelection.values()].filter(item => item.isFriend);
    showFriendView("heat");
    for (const item of recipients) friendPick(item, true);
    updateFriendSelection();
    $("#friends-heat").scrollIntoView({ block: "start" });
  });
  $("#friends-heat-max").addEventListener("click", () => {
    if (state.friendHeat?.receivable) $("#friends-heat-count").value = String(state.friendHeat.receivable);
    updateHeatEstimate();
  });
  $("#friends-heat-count").addEventListener("input", updateHeatEstimate);
  $("#friends-heat-reload").addEventListener("click", () => refreshFriendHeat());
  $("#friends-heat-selected").addEventListener("click", () => runFriendHeat("selected"));
  $("#friends-heat-all").addEventListener("click", () => runFriendHeat("all"));
  $("#friends-heat-collect").addEventListener("click", () => runFriendHeat("collect"));
  $("#player-directory-refresh").addEventListener("click", () => {
    clearFriendListFeedback();
    clearFriendPlan();
    void refreshPlayerDirectory({ refresh: true });
  });
  $("#friends-filter-toggle").addEventListener("click", (event) => {
    const area = $("#friends-extra-filters");
    area.hidden = !area.hidden;
    event.currentTarget.setAttribute("aria-expanded", String(!area.hidden));
  });
  $("#friends-filter-reset").addEventListener("click", () => {
    resetDirectoryFields();
    changeDirectoryFilters({ keepSelection: true });
  });
  $("#friends-sort-order").addEventListener("click", (event) => {
    event.currentTarget.value = event.currentTarget.value === "desc" ? "asc" : "desc";
    changeDirectoryFilters({ keepSelection: true });
  });
  $("#player-directory-sort").addEventListener("change", () => {
    $("#friends-sort-order").value = "desc";
    changeDirectoryFilters({ keepSelection: true });
  });
  for (const column of document.querySelectorAll("[data-directory-sort]")) {
    column.addEventListener("click", () => {
      const field = $("#player-directory-sort");
      const direction = $("#friends-sort-order");
      direction.value = field.value === column.dataset.directorySort && direction.value === "desc" ? "asc" : "desc";
      field.value = column.dataset.directorySort;
      changeDirectoryFilters({ keepSelection: true });
    });
  }
  $("#friends-catalog").addEventListener("click", (event) => {
    const beard = event.target.closest("[data-read-beard]");
    if (beard) return void refreshFriendBeards(beard.dataset.readBeard);
    const profile = event.target.closest("[data-refresh-friend]");
    if (profile && !state.friendsBatchRunning) void refreshFriendProfiles(profile.dataset.refreshFriend);
    const button = event.target.closest("[data-friend-manual]");
    if (button) void submitFriendSelection(button.dataset.friendManual);
    const row = event.target.closest("#player-directory-body tr");
    if (row && !event.target.closest("button, label, input, details, a") && !window.getSelection()?.toString()) {
      row.querySelector("[data-friend-pick]:not(:disabled)")?.click();
    }
  });
  $("#friends-collect-btn").addEventListener("click", handleFriendsCollect);
  for (const button of document.querySelectorAll("[data-friend-list]")) {
    button.addEventListener("click", handleFriendsCollect);
  }
  $("#friends-check-ids").addEventListener("click", checkFriendIdList);
  $("#friends-custom-ids").addEventListener("input", () => {
    state.friendCustomVersion++;
    state.friendCustomIds = [];
    $("#friends-custom-result").textContent = "";
    changeDirectoryFilters();
  });
  $("#friends-refresh-players").addEventListener("click", () => refreshFriendProfiles());
  for (const id of ["search", "authority", "talents"]) {
    $("#player-directory-" + id).addEventListener("input", () => changeDirectoryFilters({ debounce: true, keepSelection: true }));
  }
  for (const id of ["#player-directory-subset", "#player-directory-age", "#friends-include-unknown"]) {
    $(id).addEventListener("change", () => changeDirectoryFilters({ keepSelection: true }));
  }
  for (const id of ["#friends-invite-max", "#friends-invite-delay"]) {
    $(id).addEventListener("input", clearFriendListFeedback);
  }
  $("#player-directory-body").addEventListener("change", (event) => {
    const input = event.target.closest("[data-friend-pick]");
    const row = state.playerDirectoryRows.find((player) => player.userId === input?.dataset.friendPick);
    if (!row) return;
    friendPick(row, input.checked);
    clearFriendListFeedback();
    updateFriendSelection();
  });
  function checkPage(checked) {
    for (const row of state.playerDirectoryRows) friendPick(row, checked);
    clearFriendListFeedback();
    syncFriendChecks();
  }
  $("#friends-select-page").addEventListener("change", (event) => checkPage(event.target.checked));
  $("#friends-selection").addEventListener("toggle", event => {
    if (event.currentTarget.open) renderSelectedPlayers();
  });
  $("#friends-selection-list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-unpick-player]");
    if (!button) return;
    const id = button.dataset.unpickPlayer;
    const index = [...button.parentElement.children].indexOf(button);
    if (!state.friendSelection.delete(id)) return;
    clearFriendListFeedback();
    syncFriendChecks();
    const buttons = $("#friends-selection-list").children;
    (buttons[Math.min(index, buttons.length - 1)] || $("#player-directory-search")).focus({ preventScroll: true });
  });
  $("#friends-selection-clear").addEventListener("click", () => { state.friendSelection.clear(); checkPage(false); });
  $("#player-directory-page").addEventListener("change", (event) => {
    openFriendPage(Number(event.currentTarget.value) - 1);
  });
  for (const direction of ["first", "prev", "next", "last"]) {
    $("#player-directory-" + direction).addEventListener("click", () => {
      const current = state.playerDirectoryPage;
      const last = state.playerDirectoryPages - 1;
      openFriendPage({ first: 0, prev: current - 1, next: current + 1, last }[direction]);
    });
  }
  $("#friends-pick-first").addEventListener("click", selectFirstFriends);
  $("#friends-invite-btn").addEventListener("click", () => submitFriendSelection("invite"));
  for (const selector of [".friends-action-card", ".friends-maintenance-card", "#friends-request-rules"]) {
    $(selector).addEventListener("input", (event) => {
      if (event.target.id === "friends-auto-accept" || event.target.closest("#friends-heat")) return;
      clearFriendPlan();
      if (event.target.id === "friends-cleanup-damage") renderCleanupCoverage();
      if (event.target.id === "friends-cleanup-talents" || event.target.id === "friends-cleanup-authority") updateCleanupMode();
      if (event.target.closest("#friends-request-rules") && state.friendsAutoAccept.enabled) {
        $("#friends-auto-accept").checked = false;
        stopFriendsAutoAccept();
        showFriendOperationMessage("Условия изменены. Автоприём выключен.");
      }
      if (selector === ".friends-action-card") updateFriendsActionNote();
    });
  }
  $("#friends-action-type").addEventListener("change", () => {
    $("#friends-objective").hidden = true;
    updateFriendsActionNote();
  });
  $("#friends-action-btn").addEventListener("click", () => runFriendDecision("action"));
  $("#friends-cleanup-toggle").addEventListener("click", () => {
    clearFriendPlan();
    const field = $("#friends-cleanup-damage");
    setCleanupDamageEnabled(field.disabled);
    if (!field.disabled) field.focus();
  });
  $("#friends-accept-preview-btn").addEventListener("click", () => handleFriendsAccept({ dryRun: true }));
  $("#friends-cleanup-preview-btn").addEventListener("click", () => runFriendDecision("cleanup"));
  $("#friends-operation-result").addEventListener("change", (event) => {
    if (event.target.id === "friends-check-plan") {
      document.querySelectorAll("[data-friend-decision]").forEach((input) => { input.checked = event.target.checked; });
    }
    updateFriendDecisionButton();
  });
  $("#friends-operation-result").addEventListener("click", (event) => {
    if (event.target.id === "friends-close-plan") clearFriendPlan();
    if (event.target.id === "friends-confirm-plan" && state.friendPlan) void runFriendDecision(state.friendPlan.kind, { dryRun: false });
  });
  document.querySelectorAll("[data-friends-batch-progress]").forEach((target) => {
    target.addEventListener("click", handleFriendsBatchProgressClick);
  });
  $("#friends-auto-accept").addEventListener("change", handleFriendsAutoAcceptToggle);
}
