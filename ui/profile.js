let beardView = null;

function beardDays(beard) {
  return `${formatNumber(beard.days)} ${russianPlural(beard.days, "день", "дня", "дней")}`;
}

function beardStartLabel(beard) {
  if (!beard?.startedAt) return beard?.canStart ? "Рост ещё не начался" : "Игра не вернула дату начала роста";
  return `С ${new Date(beard.startedAt).toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow" })}`;
}

function beardStatusLabel(beard) {
  if (!beard) return "Данные бороды пока недоступны";
  const stage = beard.phase === null ? "" : beard.phase === 0 ? " · Пока нечего брить" : ` · Стадия ${beard.phase}`;
  return beardStartLabel(beard) + (beard.canStart ? "" : stage);
}

function beardAction(beard) {
  if (state.economyStale || !beard) return { action: "reload", label: "Обновить профиль" };
  if (beard.canShave) return { action: "shave", label: "Побриться" };
  if (beard.canStart) return { action: "start", label: "Отрастить бороду" };
  return { action: "update", label: "Обновить стадию" };
}

function renderProfileStatus() {
  const beard = state.economy?.beard;
  setTextIfChanged($("#beard-value"), beard?.days == null ? "Борода" : `${beardDays(beard)} без бритья`);
  setTextIfChanged($("#beard-since"), (state.economyStale && beard ? "Сохранённые данные · " : "") + beardStatusLabel(beard));
  const open = $("#beard-open");
  setTextIfChanged(open, beardAction(beard).label);
  open.disabled = !!beardView?.pending;
}

function resetProfileActions() {
  beardView = null;
  $("#beard-dialog")?.close();
  renderProfileStatus();
}

function bindProfileActions() {
  const dialog = $("#beard-dialog");
  const confirm = $("#beard-confirm");
  const close = $("#beard-close");
  const feedback = $("#beard-feedback");

  function describe() {
    const beard = state.economy?.beard;
    const { action, label } = beardAction(beard);
    const accountId = String(state.economy?.selfUserId || state.auth?.auth?.selfUserId || "");
    beardView = { action, accountId, beard, pending: false };
    const period = beard?.days == null ? "" : `${beardDays(beard)} без бритья. `;
    const shaving = action === "shave";
    $("#beard-title").textContent = shaving ? "Сбрить бороду?" : "Борода";
    $("#beard-description").textContent = period + (shaving
      ? "Счётчик обнулится, борода начнёт расти заново. Вернуть прежний срок нельзя."
      : action === "start" ? "Рост ещё не начался. Срок начнёт отсчитываться с этого момента."
        : action === "reload" ? "Загрузите свежие данные профиля перед действием."
          : beardStatusLabel(beard) + ". Можно сверить стадию роста с игрой.");
    close.textContent = shaving ? "Отмена" : "Закрыть";
    close.disabled = false;
    confirm.hidden = false;
    confirm.disabled = false;
    confirm.classList.toggle("action-button-danger", shaving);
    confirm.textContent = label;
    feedback.hidden = true;
  }

  function finish(message, error) {
    $("#beard-title").textContent = "Борода";
    const beard = state.economy?.beard;
    $("#beard-description").textContent = beard?.days == null ? beardStatusLabel(beard)
      : `${beardDays(beard)} без бритья · ${beardStatusLabel(beard)}`;
    feedback.textContent = message;
    feedback.classList.toggle("is-error", error);
    feedback.hidden = false;
    confirm.hidden = true;
    close.textContent = "Закрыть";
    close.disabled = false;
    close.focus();
  }

  document.addEventListener("click", event => {
    if (!event.target.closest("[data-open-beard]") || dialog.open || beardView?.pending) return;
    describe();
    dialog.showModal();
  });
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", e => { if (beardView?.pending) e.preventDefault(); });
  dialog.addEventListener("close", () => { if (!dialog.open) beardView = null; });
  confirm.addEventListener("click", async () => {
    const view = beardView;
    if (!view || view.pending || confirm.hidden) return;
    view.pending = true;
    close.disabled = true;
    confirm.disabled = true;
    confirm.textContent = "Проверяем…";
    try {
      if (view.action === "reload") {
        await handleEconomyRefresh();
        if (beardView === view) {
          if (state.economyStale || !state.economy?.beard) finish("Данных пока нет. Попробуйте чуть позже.", true);
          else describe();
        }
        return;
      }
      const result = await apiRequest("POST", "/api/player/beard", {
        action: view.action, expectedAccountId: view.accountId, expectedPhase: view.beard.phase,
        expectedStartedAt: view.beard.startedAt, dryRun: false,
      });
      if (beardView !== view || view.accountId !== String(state.economy?.selfUserId)) return;
      // Discard any balance poll that started before the action finished.
      state.economyRevision++;
      state.economy.beard = result.beard;
      renderAllCurrencies();
      finish(result.message, !result.applied);
    } catch (error) {
      if (beardView !== view || state.authGateActive) return;
      finish(error.message, true);
      void handleEconomyRefresh().catch(() => {});
    } finally {
      if (beardView === view) {
        view.pending = false;
        renderProfileStatus();
      }
    }
  });
}
