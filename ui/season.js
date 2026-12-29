const Season = (() => {
  let payload = null;
  let error = false;
  let request = 0;
  let bonusRequest = 0;
  let catalog = null;
  let refreshAfter = 0;
  const visible = () => !document.hidden && document.querySelector(".tab-button.is-active")?.dataset.tab === "misc"
    && state.activeMiscSection === "events";

  function reset() {
    FridayMerchant.reset();
    EventOffers.reset();
    request++;
    bonusRequest++;
    refreshAfter = 0;
    payload = catalog = null;
    error = false;
    $("#season-list").replaceChildren();
    $("#season-refresh").disabled = false;
    $("#season-status").textContent = "Проверяю расписание…";
    $("#shodnyak-bonuses").open = false;
    $("#shodnyak-bonus-list").replaceChildren();
  }

  function clockLabel(time) {
    return new Date(time).toLocaleString("ru-RU", {
      timeZone: "Europe/Moscow", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
    }) + " мск";
  }

  function sleds(event) {
    const stats = event.progress;
    if (!stats) return '<p class="muted-copy">Расписание получено. Прогресс гонок пока недоступен.</p>';
    const durability = stats.durability != null && stats.maxDurability
      ? `${formatNumber(stats.durability)} / ${formatNumber(stats.maxDurability)}` : stats.durability;
    const figures = [
      ["Уровень", stats.level], ["Очки", stats.points], ["Дыхалка", stats.breath],
      ["Прочность", durability], ["Детали", stats.details], ["Жетоны", stats.tokens], ["Серия", stats.streak],
    ].filter(([, value]) => value != null).map(([label, value]) =>
      `<div><small>${label}</small><strong>${escapeHtml(typeof value === "number" ? formatNumber(value) : value)}</strong></div>`);
    const advice = event.phase === "claim" ? "Гонки завершены. Потратьте жетоны в игре до окончания обмена."
      : stats.racing ? "Идёт заезд. Завершите его в игре."
        : stats.durability != null && stats.maxDurability && stats.durability < 0.25 * stats.maxDurability
          ? "Низкая прочность. Проверьте ремонт перед следующим заездом." : "";
    return `<div class="season-figures">${figures.join("")}</div>${advice ? `<p>${advice}</p>` : ""}`;
  }

  function render(force = false) {
    if (!force && visible()) FridayMerchant.checkForUpdates();
    if (!payload && !error) return;
    const list = [...(payload?.events || [])];
    if (!state.economy?.stale && !state.economyStale) {
      for (const offer of state.economy?.seasonOffers || []) {
        if (!list.some(item => item.type === offer.type)) list.push(offer);
      }
    }
    const now = Date.now();
    const shown = list.filter(entry => entry.type !== "smuggling" && (!entry.until || entry.until > now));
    const status = $("#season-status");
    status.classList.toggle("is-error", error);
    status.textContent = error ? "Сезонное расписание недоступно. Попробуйте обновить."
      : "Проверено " + clockLabel(payload.checkedAt);
    EventOffers.sync(shown.filter(entry => entry.shop), force, clockLabel);
    $("#season-list").innerHTML = shown.filter(entry => !entry.shop).map(entry => {
      const phase = { active: "Идёт", upcoming: "Скоро", claim: "Только награды", listed: "В игре" }[entry.phase] || "";
      const when = entry.until ? `${entry.phase === "upcoming" ? "с" : "до"} ${clockLabel(entry.until)}` : "";
      // An already running server can serve the new static files before it
      // has reloaded the new routes.
      const needsRestart = entry.shop == null && entry.phase === "active"
        && ["huckster_offer", "global_limited_offer", "limited_offer"].includes(entry.type);
      return `<article><div><strong>${escapeHtml(entry.title)}</strong> <b>${phase}</b> <span>${when}</span></div>
        ${needsRestart ? "<p>Для покупок перезапустите сервер Pbot и обновите страницу.</p>" : ""}
        ${entry.type === "sani" && ["claim", "active"].includes(entry.phase) ? sleds(entry) : ""}</article>`;
    }).join("");
  }

  async function loadSeason() {
    const id = ++request;
    const button = $("#season-refresh");
    button.disabled = true;
    $("#season-status").textContent = "Проверяю расписание…";
    try {
      const data = await apiRequest("GET", "/api/events/season");
      if (request !== id || String(data.selfUserId) !== String(state.activeStorageAccountId)) return null;
      payload = data;
      error = false;
      refreshAfter = Math.min(Date.now() + 5 * 60000,
        ...data.events.filter(item => item.until > Date.now()).map(item => item.until));
      render(true);
      return data;
    } catch (reason) {
      if (request !== id) return null;
      payload = null;
      error = true;
      refreshAfter = Date.now() + 60000;
      render();
      return null;
    } finally {
      if (request === id) button.disabled = false;
    }
  }

  async function refresh() {
    const [season, merchant] = await Promise.all([loadSeason(), FridayMerchant.refresh()]);
    return season || merchant;
  }

  function displayBonuses() {
    if (!catalog || !$("#shodnyak-bonuses").open) return;
    const place = state.shodnyak?.guild?.place;
    const html = catalog.map(group => {
      const current = place > 0 && place >= group.from && place <= group.to;
      const label = group.from === group.to ? String(group.from) : `${group.from}–${group.to}`;
      const descriptions = group.options.map(option => {
        const duration = option.duration ? " · " + formatPrisonDuration(option.duration * 1000).replace(/^≈\s*/, "") : "";
        return `<p><b>${escapeHtml(option.title)}${option.active ? " · активно" : ""}</b> ${escapeHtml(option.description)}${escapeHtml(duration)}</p>`;
      });
      return `<div class="${current ? "is-current" : ""}">
        <strong>${escapeHtml(label)}${current ? " · сейчас вы" : ""}</strong><div>${descriptions.join("")}</div></div>`;
    });
    $("#shodnyak-bonus-list").innerHTML = html.join("") || "<p>Список пока пуст.</p>";
  }

  async function bonuses() {
    if (!$("#shodnyak-bonuses").open) return;
    const id = ++bonusRequest;
    catalog = null;
    $("#shodnyak-bonus-list").textContent = "Проверяю награды…";
    try {
      const response = await apiRequest("GET", "/api/events/shodnyak/bonuses");
      if (id !== bonusRequest || String(response.selfUserId) !== String(state.activeStorageAccountId)) return;
      catalog = response.catalog;
      displayBonuses();
    } catch {
      if (id === bonusRequest) $("#shodnyak-bonus-list").textContent = "Не удалось получить усиления. Закройте список и откройте снова.";
    }
  }

  function bind() {
    EventOffers.bind();
    FridayMerchant.bind();
    $("#season-refresh").addEventListener("click", () => {
      void handleEconomyRefresh().catch(() => {});
      void refresh();
    });
    $("#shodnyak-bonuses").addEventListener("toggle", bonuses);
    const check = () => {
      if (!visible() || $("#season-refresh").disabled) return;
      if (Date.now() >= refreshAfter) void refresh();
      else FridayMerchant.checkForUpdates();
    };
    document.addEventListener("visibilitychange", check);
    setInterval(check, 15_000);
  }

  return { bind, refresh, reset, render, displayBonuses };
})();
