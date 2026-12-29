let vorkutaRun = null;

function vorkutaStock() {
  const count = state.economy?.currencies?.vbox;
  if (typeof count !== "number" && (typeof count !== "string" || !/^\d+$/.test(count))) return null;
  return Number.isSafeInteger(Number(count)) && Number(count) >= 0 ? Number(count) : null;
}

function vorkutaSources() {
  const sources = [];
  for (const boss of getBossCatalogItems()) {
    const modes = new Set((boss.victoryLoot?.drops || []).filter(drop => drop.type === "vbox").map(drop => drop.mode));
    if (!modes.size) continue;
    const label = modes.has("all") ? "Все режимы" : [...modes].filter(Boolean).map(formatBossModeLabel).join(", ");
    sources.push({ id: Number(boss.id), label: [boss.title, label].filter(Boolean).join(" · ") });
  }
  return sources;
}

function renderVorkutaSource() {
  const sources = vorkutaSources();
  const links = sources.length ? sources : [{ label: "Проверить в каталоге боссов" }];
  const content = (sources.length ? "Может выпасть за победу · " : "")
    + links.map(source => objectiveButton({ ...source, tab: "bosses", mode: "vorkuta" })).join(" · ");
  document.querySelectorAll("[data-vorkuta-source]").forEach(node => {
    if (node.dataset.sourceLinks === content) return;
    node.innerHTML = content;
    node.dataset.sourceLinks = content;
    if (vorkutaRun) node.querySelectorAll("button").forEach(button => { button.disabled = true; });
  });
}

// Read the current drop list again after the dashboard loads. A link from
// the wallet can be used before the first catalog response has arrived.
function showVorkutaInCatalog(id) {
  const sources = vorkutaSources();
  const source = sources.find(entry => entry.id === id) || sources[0];
  $(".boss-catalog-card.is-collapsed .card-collapse-toggle")?.click();
  const findLoot = () => source && $('#boss-queue-body [data-loot-id="' + source.id + '"]');
  if (!findLoot()) {
    state.bossCatalogCategoryFilter = "all";
    $("#boss-catalog-status-filter").value = "all";
    $("#boss-catalog-query").value = source ? "#" + source.id : "Воркут";
    renderBossCatalog();
  }
  const button = findLoot();
  if (button?.getAttribute("aria-expanded") === "false") button.click();
  const target = button || $("#boss-catalog-query");
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "center" });
}

function renderVorkutaBalance() {
  const available = vorkutaStock();
  const known = available !== null && !state.economyStale;
  const amount = available === null ? "—" : formatNumber(available);
  setTextIfChanged($("#boss-vorkuta-box-btn"), "Ящики Воркуты · " + amount);
  setTextIfChanged($("#vorkuta-inline-count"), amount);
  setTextIfChanged($("#vorkuta-available"), (state.economyStale ? "Последний остаток · " : "Доступно · ") + amount);
  const run = !!vorkutaRun;
  document.querySelectorAll("[data-vorkuta-source] button").forEach(button => { button.disabled = run; });
  const controls = $("#vorkuta-controls");
  const input = $("#vorkuta-count");
  input.max = String(available || 1);
  controls.hidden = run || !known || available < 1;
  $("#vorkuta-progress").hidden = !run;
  $("#vorkuta-refresh").disabled = run;
  $("#vorkuta-close").disabled = run;
  $("#vorkuta-all").hidden = input.hidden = controls.querySelector("label").hidden = available === 1;
  if (available === 1 && !run) input.value = "1";
  const valid = input.validity.valid && input.valueAsNumber <= available;
  $("#vorkuta-open").disabled = controls.hidden || !valid;
  setTextIfChanged($("#vorkuta-open"), valid ? `Открыть · ${formatNumber(input.valueAsNumber)}` : "Открыть");
  const message = $("#vorkuta-message");
  if (!run && !message.dataset.fixed) {
    const hint = !known ? "Обновите баланс, чтобы проверить количество ящиков."
      : available === 0 ? "Ящиков пока нет." : !valid ? `Укажите целое число от 1 до ${amount}.`
        : input.valueAsNumber > 1 ? "Можно остановить после текущего ящика." : "";
    setTextIfChanged(message, hint);
  }
}

function resetVorkutaBoxes() {
  vorkutaRun = null;
  $("#vorkuta-dialog").close();
  $("#vorkuta-result").hidden = true;
  $("#vorkuta-rewards").replaceChildren();
  $("#vorkuta-count").value = "1";
  clearVorkutaMessage();
  renderVorkutaBalance();
}

function clearVorkutaMessage() {
  const message = $("#vorkuta-message");
  delete message.dataset.fixed;
  message.classList.remove("is-error");
  message.textContent = "";
}

function addVorkutaRewards(rows, result) {
  function add(row) {
    const key = row.type + ":" + (row.id ?? row.label);
    if (rows.has(key)) rows.get(key).amount += row.amount;
    else rows.set(key, row);
  }
  for (const [id, amount] of Object.entries(result.rewards || {})) {
    add({ type: "currency", id, label: CURRENCY_LABELS[id] || id, amount });
  }
  if (result.hidesTotal > 0) {
    add({ type: "stash", id: "hides", label: "Нычки", image: BOSS_STASH_ICON_URL, amount: result.hidesTotal });
  }
  for (const gear of result.stashGearReward || []) {
    const label = gear.name || (gear.id ? "Вещь для камеры №" + gear.id : "Вещь для камеры");
    add({ type: "camera", label, id: gear.id, image: gear.image, amount: gear.qty });
  }
  const tattoo = result.tattoo;
  if (tattoo) {
    const label = tattoo.name ? "Наколка · " + tattoo.name : "Наколка №" + tattoo.id;
    add({ type: "tattoo", label, id: tattoo.id, image: tattoo.image, amount: 1 });
  }
}

function showVorkutaRewards(run) {
  $("#vorkuta-result").hidden = run.opened === 0;
  $("#vorkuta-result-title").textContent = `Открыто · ${formatNumber(run.opened)} из ${formatNumber(run.total)}`;
  $("#vorkuta-rewards").innerHTML = [...run.rows.values()].map(lootRewardItemMarkup).join("")
    || '<span class="muted-copy">Игра не прислала состав награды.</span>';
}

function stopVorkutaSeries() {
  if (!vorkutaRun) return;
  vorkutaRun.stop = true;
  $("#vorkuta-stop").disabled = true;
  $("#vorkuta-message").textContent = "Останавливаем после текущего ящика…";
}

async function handleVorkutaBoxOpen() {
  const input = $("#vorkuta-count");
  const total = input.valueAsNumber;
  const available = vorkutaStock();
  const accountId = String(state.economy?.selfUserId || "");
  if (vorkutaRun || state.economyStale || !accountId || accountId !== String(state.auth?.auth?.selfUserId)
      || !Number.isSafeInteger(total) || total < 1 || total > available) return;
  const run = { total, opened: 0, left: available, rows: new Map(), stop: false };
  vorkutaRun = run;
  const currentAccountMatches = () => !state.authGateActive && String(state.auth?.auth?.selfUserId) === accountId;
  const current = () => vorkutaRun === run && currentAccountMatches();
  const message = $("#vorkuta-message");
  const bar = $("#vorkuta-bar");
  clearVorkutaMessage();
  $("#vorkuta-stop").disabled = false;
  $("#vorkuta-result").hidden = true;
  bar.max = total;
  bar.value = 0;
  renderVorkutaBalance();
  let note = "";
  let failed = false;
  try {
    while (current() && !run.stop && run.opened < total && run.left > 0) {
      message.textContent = `Открываем ${formatNumber(run.opened + 1)} из ${formatNumber(total)}…`;
      const result = await apiRequest("POST", "/api/bosses/vorkuta-box/open", {
        expectedAccountId: accountId, expectedCount: run.left, continuing: run.opened > 0, dryRun: false,
      });
      if (!current()) return;
      const expectedLeft = run.left - 1;
      run.left = result.vboxLeft;
      state.economyRevision++;
      if (run.left === null) delete state.economy.currencies.vbox;
      else state.economy.currencies.vbox = run.left;
      renderVorkutaBalance();
      if (!result.opened) {
        note = result.reason === "no_vbox" ? "Ящиков для открытия нет." : "Остаток изменился. Проверьте количество.";
        break;
      }
      run.opened++;
      bar.value = run.opened;
      addVorkutaRewards(run.rows, result);
      showVorkutaRewards(run);
      if (run.left !== expectedLeft) {
        note = run.left === null ? "Игра не вернула остаток. Обновите баланс." : "Остаток изменился. Проверьте количество.";
        break;
      }
    }
  } catch (error) {
    if (!current()) return;
    failed = true;
    note = error.message || "Ответ игры не получен. Проверьте остаток.";
    appendDiagnosticError("bosses", error);
  } finally {
    if (vorkutaRun === run) {
      vorkutaRun = null;
      if (currentAccountMatches()) {
        const interrupted = run.opened < total && run.stop;
        message.textContent = note || (interrupted ? "Остановлено." : "Награды получены.");
        message.dataset.fixed = "true";
        message.classList.toggle("is-error", failed);
        const summary = [...run.rows.values()].map(r => r.label + " +" + formatNumber(r.amount));
        if (note || interrupted) summary.push(message.textContent);
        if (run.opened && Number.isSafeInteger(run.left)) summary.push("Осталось " + formatNumber(run.left));
        appendLog("Ящик Воркуты", [`Открыто ${formatNumber(run.opened)} из ${formatNumber(total)}`, ...summary].join(" · "),
          { source: "bosses", kind: failed ? "error" : "info" });
        input.value = "1";
        if (failed || run.left === null) state.economyStale = true;
        renderVorkutaBalance();
        renderAllCurrencies();
        if (run.rows.has("stash:hides")) getPageLoadEntry("stashes").loadedAt = null;
        if ([...run.rows.values()].some(row => row.type === "tattoo")) getPageLoadEntry("collection").loadedAt = null;
        void handleEconomyRefresh().catch(() => {});
        $("#vorkuta-close").focus();
      }
    }
  }

}

function bindVorkutaBoxes() {
  const dialog = $("#vorkuta-dialog");
  renderVorkutaSource();
  document.querySelectorAll("[data-vorkuta-source]").forEach(node => {
    node.addEventListener("click", event => {
      if (vorkutaRun || !event.target.closest("[data-objective-link]")) return;
      if (dialog.open) dialog.close();
      void openObjective(event);
    });
  });
  const input = $("#vorkuta-count");
  document.addEventListener("click", event => {
    if (!event.target.closest("[data-open-vorkuta]") || dialog.open || vorkutaRun) return;
    input.value = "1";
    clearVorkutaMessage();
    renderVorkutaSource();
    renderVorkutaBalance();
    dialog.showModal();
  });
  $("#vorkuta-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", e => {
    if (vorkutaRun) { e.preventDefault(); stopVorkutaSeries(); }
  });
  $("#vorkuta-stop").addEventListener("click", stopVorkutaSeries);
  $("#vorkuta-open").addEventListener("click", handleVorkutaBoxOpen);
  $("#vorkuta-all").addEventListener("click", () => {
    input.value = String(vorkutaStock() || 1);
    clearVorkutaMessage();
    renderVorkutaBalance();
  });
  input.addEventListener("input", () => { clearVorkutaMessage(); renderVorkutaBalance(); });
  $("#vorkuta-refresh").addEventListener("click", async event => {
    const button = event.currentTarget;
    button.disabled = true;
    button.textContent = "Проверяем…";
    clearVorkutaMessage();
    try { await handleEconomyRefresh(); }
    catch { /* The wallet already indicates staleness. */ }
    finally { button.textContent = "Обновить"; renderVorkutaBalance(); }
  });
}
