// Rendering helpers for the five games. Each panel keeps its own inputs and job.
// Account state, HTTP requests and the journal live in app.js.
const gamePanelNames = {
  katala: "Катала", poker: "Покер", wheel: "Фортуна", dice: "Кости", fartovy: "Фартовый",
};

function miniGameTabs(games, selected, status) {
  const signs = { katala: "♥", poker: "♠", wheel: "✷", dice: "⚄", fartovy: "777" };
  return `<nav class="mini-game-tabs" aria-label="Игры">${Object.entries(gamePanelNames).map(([kind, label]) => {
    const job = MiniGameRules.automationFor(games.automation, kind);
    const unavailable = !games[kind] || games[kind].available === false;
    const hint = job.running ? (job.stopRequested ? "Останавливается" : "Автоплей · " + formatNumber(job.processed))
      : unavailable ? "Нет данных" : status[kind];
    return `<button type="button" class="game-tab" data-game-tab="${kind}" aria-pressed="${kind === selected}">
      <span class="game-tab-icon" aria-hidden="true">${signs[kind]}</span>
      <span><b>${label}</b><small class="${job.running ? "is-live" : ""}">${escapeHtml(hint)}</small></span>
    </button>`;
  }).join("")}</nav>`;
}

// Keep the game tabs mounted while a different game is running. Replacing
// the buttons between pointerdown and click silently drops the user's click.
function renderMiniGameGrid(grid, tabs, panels) {
  const nav = grid.querySelector(".mini-game-tabs");
  if (!nav) {
    grid.innerHTML = tabs + panels;
    return;
  }
  const template = document.createElement("template");
  template.innerHTML = tabs + panels;
  for (const tab of nav.querySelectorAll("[data-game-tab]")) {
    const next = template.content.querySelector(`[data-game-tab="${tab.dataset.gameTab}"]`);
    if (!next) continue;
    tab.setAttribute("aria-pressed", next.getAttribute("aria-pressed"));
    const label = tab.querySelector("small");
    const updated = next.querySelector("small");
    label.className = updated.className;
    if (label.textContent !== updated.textContent) label.textContent = updated.textContent;
  }
  for (const article of template.content.querySelectorAll("[data-game-panel]")) {
    const current = grid.querySelector(`[data-game-panel="${article.dataset.gamePanel}"]`);
    if (current) current.replaceWith(article);
    else grid.append(article);
  }
}

function selectMiniGame(kind) {
  const grid = $("#misc-games-grid");
  state.miscSelectedGame = kind;
  for (const tab of grid.querySelectorAll("[data-game-tab]")) {
    tab.setAttribute("aria-pressed", String(tab.dataset.gameTab === kind));
  }
  for (const panel of grid.querySelectorAll("[data-game-panel]")) panel.hidden = panel.dataset.gamePanel !== kind;
  grid.querySelector(`[data-game-tab="${kind}"]`)?.focus({ preventScroll: true });
  syncMiniGamePlan(kind);
}

function syncMiniGameJobs(automation) {
  const grid = $("#misc-games-grid");
  for (const kind of Object.keys(gamePanelNames)) {
    const job = MiniGameRules.automationFor(automation, kind);
    const status = grid.querySelector(`[data-game-panel="${kind}"] .mini-game-automation.is-running`);
    if (Boolean(status) !== Boolean(job.running)) return false;
    if (!status) continue;
    const label = grid.querySelector(`[data-game-tab="${kind}"] small`);
    label.textContent = job.stopRequested ? "Останавливается" : "Автоплей · " + formatNumber(job.processed);
    const next = document.createElement("template");
    next.innerHTML = renderMiniGameAutomationStatus(job).trim();
    const button = status.querySelector("button");
    const replacement = next.content.querySelector("button");
    if (button && replacement) {
      button.disabled = replacement.disabled || state.miscGamePending.has(kind);
      button.textContent = replacement.textContent;
      replacement.remove();
      for (const node of [...status.childNodes]) if (node !== button) node.remove();
      button.before(...next.content.firstElementChild.childNodes);
    } else status.replaceChildren(...next.content.firstElementChild.childNodes);
  }
  return true;
}

function gameResults(games, kind) {
  const history = (games.history || []).filter(entry => entry.action?.startsWith(kind + "-")).slice(0, 5);
  const latest = history[0];
  const formatRow = entry => `<div class="game-log-row">
    <time>${escapeHtml(formatJournalEntryTime(entry.at))}</time>
    <b>${escapeHtml(entry.bagTitle || formatMiniGameJournalAction(entry.action))}</b>
    <span class="${entry.ok ? "" : "error-text"}">${escapeHtml(describeMiniGameOutcome(entry))}</span></div>`;
  const last = latest ? formatRow(latest) : "";
  return `<footer class="game-results">${last}
    <details data-game-details="history"><summary>Результаты и статистика</summary>
      ${history.slice(1).map(formatRow).join("")}${renderMiniGameDailyStats(games.dailyStats, kind)}
    </details></footer>`;
}

function gamePanel(games, kind, { title, sub, balances, manual, automatic, blocker = "", start = "Запустить", extras = "" }) {
  const job = MiniGameRules.automationFor(games.automation, kind);
  const running = Boolean(job.running);
  const hint = state.miscGameFeedback?.[kind];
  const status = renderMiniGameAutomationStatus(job);
  const stop = `<button type="button" class="text-button" data-game-automation="stop" data-game-kind="${kind}" ${job.stopRequested ? "disabled" : ""}>Остановить</button>`;
  if (!games[kind] || games[kind].available === false) {
    return `<article class="misc-game-card" data-game-panel="${kind}">
      <div class="mini-game-offline" role="status"><strong>${escapeHtml(title)}</strong>
        <span>Игра пока не вернула данные.</span><button type="button" class="text-button" data-game-retry="${kind}">Обновить</button>
      </div>${status}${running && !status ? stop : ""}
    </article>`;
  }
  return `<article class="misc-game-card" data-game-panel="${kind}">
    <header class="game-header"><div><h3>${escapeHtml(title)}</h3><span>${escapeHtml(sub)}</span></div>${balances}
      ${kind === "katala" ? "" : `<button type="button" class="text-button" data-game-bags="${kind}">Сумки за спички ↗</button>`}
    </header>
    <p class="game-feedback" role="status" data-game-feedback="${kind}" data-tone="${hint?.error ? "error" : "ok"}">${escapeHtml(hint?.text || "")}</p>
    <div class="game-layout">
      <section class="game-manual">
        <h4>Вручную</h4>${manual}${extras}
      </section>
      <section class="game-auto">
        <h4>Автоплей</h4>
        ${running ? status : ""}
        <div class="game-settings">
          ${automatic}
        </div>
        ${running ? "" : `<div class="game-launch">
          <span data-game-cost></span>
          <button type="button" class="action-button" data-game-automation="start" data-game-kind="${kind}" data-blocker="${escapeHtml(blocker)}" ${blocker ? "disabled" : ""}>${escapeHtml(start)}</button>
        </div>${status}`}
      </section>
    </div>
    ${gameResults(games, kind)}
  </article>`;
}

function gameNumber(id, label, value, minimum, maximum, disabled = "") {
  return `<label class="field"><span>${escapeHtml(label)}</span><input id="${id}" type="number" step="1" required
    min="${minimum}" max="${maximum}" value="${escapeHtml(String(value))}" ${disabled}></label>`;
}

function gameCheck(id, label, checked, disabled = "") {
  return `<label class="toggle"><input id="${id}" type="checkbox" ${checked ? "checked" : ""} ${disabled}><span>${escapeHtml(label)}</span></label>`;
}

function cardsTable(cards, count, options, message) {
  return `<div class="game-board game-felt">
    ${cards.length ? renderPlayingCards(cards, options) : `<div class="mini-card-hand" aria-hidden="true">${'<span class="game-card-back"></span>'.repeat(count)}</div>`}
    <p>${escapeHtml(message)}</p>
  </div>`;
}

function wheelTable(wheel) {
  const slots = (wheel.slots || []).map(slot => MiniGameRules.wheelPrize(slot.rewardId));
  return `<div class="game-board game-wheel">
    <div class="wheel-disc" aria-hidden="true"><div>✷</div></div>
    <div><small>${wheel.hasPendingPrize ? "Приз ждёт решения" : "Банк колеса"}</small>
      <strong>${wheel.hasPendingPrize ? "500 ₽" : formatNumber(wheel.jackpotBank)}</strong>
      <p>${wheel.hasPendingPrize ? "При игре в напёрстки 500 ₽ не начислят." : "Одно вращение стоит один билет."}</p>
    </div>
  </div>
  ${slots.length ? `<details data-game-details="prizes"><summary>Призы на колесе · ${slots.length}</summary>
    <div class="mini-wheel-grid">${slots.map(slot => `<span class="mini-wheel-slot">${escapeHtml(slot)}</span>`).join("")}</div></details>` : ""}`;
}

function slotsTable(game, disabled) {
  const free = Number(game.freeSpins || 0);
  const superGame = game.superGame?.available && !game.superGame?.resolved || state.miscSlotsSuperGame;
  if (game.bonusActive || superGame) {
    return `<div class="game-board game-slots"><strong>${superGame ? "Суперигра" : "Бонусная игра"}</strong>
      <p>${superGame ? "Выберите сторону" : "Откройте один из ящиков"}</p>
      <div class="game-actions">${(superGame ? ["left","right"] : [1,2,3,4]).map(id =>
        `<button type="button" class="text-button" data-game-action="fartovy-bonus-open" data-box="${id}" ${disabled}>${id === "left" ? "Слева" : id === "right" ? "Справа" : "Ящик " + id}</button>`
      ).join("")}</div></div>`;
  }
  const bet = Number(game.bet || 1);
  const enough = free > 0 || getMiniGameBalanceValue(game, MINI_GAME_BALANCE_DEFINITIONS.fartovy[0]) >= bet;
  return `<div class="game-board game-slots"><div class="slots-sign" aria-hidden="true"><i>7</i><i>7</i><i>7</i></div>
    <p>Ставка в игре · ${formatNumber(bet)} зел. спичек<br>Бесплатных вращений · ${formatNumber(free)}</p></div>
    <div class="game-actions"><button type="button" class="action-button" data-game-action="fartovy-spin" data-paid="${free ? 0 : 1}" data-bet="${bet}" data-free-only="${free ? 1 : 0}" ${enough ? disabled : "disabled"}>
      ${free ? "Крутить бесплатно" : enough ? "Крутить · " + formatNumber(bet) + " зел. спичек" : "Мало зелёных спичек"}</button></div>`;
}

function diceStamp(game) {
  return game ? { gameId: game.gameId, seq: game.seq } : undefined;
}

function diceAwardText(reward) {
  if (!reward) return "";
  const parts = [
    ["rubles", "₽"], ["blackMatches", "чёрн. спичек"], ["exp", "опыта"],
    ["authority", "авторитета"], ["cigarettes", "папирос"], ["hides", "нычек"], ["sugar", "сахара"],
  ].filter(([key]) => Number(reward[key]) > 0).map(([key, title]) => `${formatNumber(reward[key])} ${title}`);
  if (reward.tattooId || reward.tattoo) parts.push("наколка");
  return parts.join(" · ");
}

function diceRewardsText(bet) {
  if (!bet) return "";
  const win = diceAwardText(bet.win);
  const lose = diceAwardText(bet.lose);
  return [win && "Победа — " + win, lose && "Поражение — " + lose].filter(Boolean).join("\n");
}

function diceExtras(dice, disabled) {
  const chests = MiniGameRules.diceChests(dice);
  const balance = Number(dice.balances?.black_matches ?? dice.balances?.blackMatches ?? 0);
  const next = Number(dice.halfLevelExp) > Number(dice.exp) ? "half" : "next";
  const goal = next === "half" ? dice.halfLevelExp : dice.nextLevelMinExp;
  const reward = diceAwardText(next === "half" ? dice.halfLevelReward : dice.nextLevelReward);
  const rows = chests.map(offer => {
    const enough = balance >= offer.cost;
    return `<div class="dice-chest"><div><strong>Сундук № ${offer.chestId}</strong>
      <span>${formatNumber(offer.cost)} чёрных спичек</span></div>
      <button type="button" class="text-button" data-game-action="dice-chest" data-chest="${offer.chestId}" data-price="${offer.cost}" data-paid="1" ${enough ? disabled : "disabled"}>
        ${enough ? "Открыть" : "Не хватает " + formatNumber(offer.cost - balance)}</button>
    </div>`;
  }).join("");
  return `${rows ? `<details data-game-details="chests"><summary>Сундуки за чёрные спички · ${chests.length}</summary>${rows}</details>` : ""}
    ${goal > Number(dice.exp) && reward ? `<p>Через ${formatNumber(goal - dice.exp)} опыта — ${escapeHtml(reward)}</p>` : ""}
    <details data-game-details="rules"><summary>Правила игры</summary>
      <p>1 даёт 100, 5 даёт 50. Три единицы дают 1 000, другие тройки — номинал × 100. Четыре, пять или шесть одинаковых умножают тройку на 2, 3 или 4. Ряд 1–6 даёт 1 000, три пары дают 750. При пустом броске очки раунда сгорают, три облома подряд снимают 1 000 из сохранённых.</p>
    </details>`;
}

function miniGameInputs(kind) {
  const number = id => Number($("#" + id)?.value || 0);
  const checked = id => $("#" + id)?.checked === true;
  if (kind === "katala") {
    const budget = number("katala-max-attempts");
    return { kind, targets: $("#katala-targets").value, budgetRubles: budget, maxAttempts: budget,
      delayMs: number("katala-delay"), freeOnly: budget === 0 };
  }
  if (kind === "poker") {
    const allowChips = checked("poker-auto-chips"), allowSoap = checked("poker-auto-soap");
    const entry = MiniGameRules.pokerEntry(state.miscDashboard?.miniGames?.poker);
    return { kind, allowChips, allowSoap, chipHands: allowChips ? number("poker-chip-hands") : 0,
      soapHands: allowSoap ? number("poker-soap-hands") : 0, targets: getSelectedPokerTargets(),
      expectedSoapCost: entry.soapCost, expectedChipsCost: entry.chipsCost,
      maxDraws: number("poker-max-draws"), delayMs: number("poker-delay"),
      stopOnTarget: checked("poker-stop-target"), autoDailyRaven: checked("poker-auto-raven") };
  }
  if (kind === "wheel") return { kind, maxSpins: number("wheel-max-spins"), prizeChoice: $("#wheel-prize-choice").value };
  if (kind === "dice") return { kind, betId: number("dice-bet"), maxGames: number("dice-max-games"),
    expectedGame: diceStamp(state.miscDashboard?.miniGames?.dice?.activeGame),
    expectedPrice: state.miscDashboard?.miniGames?.dice?.bets?.find(b => Number(b.betId) === number("dice-bet"))?.priceRubles,
    bankAt: number("dice-bank-at"), budgetRubles: number("dice-budget"), resume: Boolean(state.miscDashboard?.miniGames?.dice?.activeGame) };
  return { kind, bet: number("fartovy-bet"), maxSpins: number("fartovy-max-spins"),
    autoBonus: checked("fartovy-auto-bonus"), delayMs: number("fartovy-delay"), autoSpin: false,
    superGameSide: "left", freeOnly: checked("fartovy-free-only") };
}

function miniGamePlanText(kind, request, game) {
  const cap = MiniGameRules.costLimit(kind, request, game);
  if (kind === "katala") return cap.rubles ? `До ${formatNumber(cap.rubles)} ₽ плюс бесплатная партия, если доступна` : "Только бесплатная партия";
  if (kind === "poker") {
    const amounts = [cap.chips && formatNumber(cap.chips) + " фишек", cap.soap && formatNumber(cap.soap) + " мыла"];
    return "До " + amounts.filter(Boolean).join(" и ");
  }
  if (kind === "wheel") return `До ${formatNumber(cap.tickets)} билетов`;
  if (kind === "dice") return `До ${formatNumber(cap.rubles)} ₽${game.activeGame ? " · текущая партия уже оплачена" : ""}`;
  return request.freeOnly ? "Только бесплатные вращения" : `До ${formatNumber(cap.slotsGrass)} зелёных спичек`;
}

function miniGameConfirmation(kind, input, game) {
  const plan = miniGamePlanText(kind, input, game);
  const notes = {
    katala: `Цель — ${input.targets}. После совпадения игра продолжится до лимита.`,
    poker: `Раздач за фишки — ${input.chipHands}, за мыло — ${input.soapHands}.${input.stopOnTarget ? " Остановимся при совпадении." : ""}`,
    wheel: { pause: "При главном призе остановимся.", cash: "Главный приз забираем деньгами.", risk: "При главном призе играем в напёрстки и отказываемся от 500 ₽." }[input.prizeChoice],
    dice: `Ставка ${formatNumber((game.bets || []).find(b => Number(b.betId) === input.betId)?.priceRubles)} ₽. До ${input.maxGames} партий.`,
    fartovy: `Ставка ${input.bet}. До ${input.maxSpins} вращений.`,
  };
  return `${gamePanelNames[kind]} · запустить автоплей?\n${plan}. ${notes[kind]}`;
}

function syncMiniGamePlan(kind) {
  const panel = $("#misc-games-grid [data-game-panel='" + kind + "']");
  if (!panel || state.miscGamePending.has(kind)) return;
  const game = state.miscDashboard?.miniGames?.[kind];
  if (!game || game.available === false) return;
  const start = panel.querySelector('[data-game-automation="start"]');
  if (!start) return;
  const request = miniGameInputs(kind);
  const balance = index => getMiniGameBalanceValue(game, MINI_GAME_BALANCE_DEFINITIONS[kind][index]);
  let blocker = start.dataset.blocker;
  let note = "";
  if (kind === "poker") {
    const { remaining, chipsCost, soapCost } = MiniGameRules.pokerEntry(game);
    $("#poker-target-count").textContent = String(request.targets.length);
    $("#poker-chip-hands").disabled = !request.allowChips;
    $("#poker-soap-hands").disabled = !request.allowSoap;
    if (!blocker) {
      if (!request.targets.length) blocker = "Отметьте хотя бы одну комбинацию";
      else if (!request.chipHands && !request.soapHands) blocker = "Выберите оплату и число раздач";
      else if (request.chipHands > 0 && balance(0) < chipsCost) blocker = "Не хватает фишек на первую раздачу";
      else if (remaining !== null && request.soapHands > remaining) blocker = "За мыло осталось раздач · " + remaining;
      else if (!request.chipHands && request.soapHands && balance(2) < soapCost) blocker = "Не хватает мыла на раздачу";
    }
  } else if (kind === "katala") {
    const free = MiniGameRules.katalaAvailability(game).freeAvailable;
    if (!free && !request.budgetRubles) blocker ||= "Бесплатная партия пока недоступна";
    else if (!free && balance(0) < 1) blocker ||= "Не хватает рублей для игры";
  } else if (kind === "dice") {
    const bet = (game.bets || []).find(b => Number(b.betId) === request.betId);
    const prizes = panel.querySelector("[data-dice-payout]");
    if (prizes) prizes.textContent = diceRewardsText(bet);
    if (game.tutorialDone === false) blocker ||= "Сначала пройдите обучение в игре";
    else if (!bet) blocker ||= "Ставки недоступны";
    else if (!game.activeGame && request.budgetRubles < bet.priceRubles) blocker ||= "Бюджет меньше ставки";
    else if (!game.activeGame && balance(0) < bet.priceRubles) blocker ||= "Не хватает рублей на ставку";
    const button = panel.querySelector('[data-game-action="dice-start"]');
    if (button) {
      button.disabled = !bet || balance(0) < bet?.priceRubles || game.tutorialDone === false;
      button.textContent = game.tutorialDone === false ? "Нужно обучение" : !bet ? "Нет ставки" : button.disabled ? "Не хватает рублей" : "Начать · " + formatNumber(bet.priceRubles) + " ₽";
    }
  } else if (kind === "wheel") {
    if (!balance(0)) blocker ||= "Нет билетов";
    else if (request.maxSpins > balance(0)) note = "Сейчас билетов " + formatNumber(balance(0));
    const total = Number($("#wheel-ticket-count").value) * 10;
    const buy = panel.querySelector('[data-game-action="wheel-buy"]');
    buy.disabled = total > balance(2) || !$("#wheel-ticket-count").validity.valid;
    buy.textContent = (buy.disabled ? "Нужно " : "Купить · ") + formatNumber(total) + " ₽";
  } else if (kind === "fartovy") {
    if (game.bonusActive && !request.autoBonus) blocker ||= "Сначала завершите бонусную игру";
    if (!(game.bonusActive && request.autoBonus) && !Number(game.freeSpins)) {
      if (request.freeOnly) blocker ||= "Нет бесплатных вращений";
      else if (balance(0) < request.bet) blocker ||= "Недостаточно зелёных спичек";
    }
    const buy = panel.querySelector('[data-game-action="fartovy-buy-grass"]');
    const total = Number($("#fartovy-grass-amount").value);
    buy.disabled = total > balance(3) || !$("#fartovy-grass-amount").validity.valid;
    buy.textContent = (buy.disabled ? "Нужно " : "Купить · ") + formatNumber(total) + " ₽";
  }
  const numbers = panel.querySelectorAll('.game-auto input[type="number"]:enabled, [data-shared-bet] input:enabled');
  const invalid = [...numbers].find(field => !field.validity.valid);
  if (invalid) blocker = "Проверьте поле «" + invalid.closest("label").querySelector("span").textContent + "»";
  start.disabled = Boolean(blocker);
  start.title = blocker || "";
  const cost = panel.querySelector("[data-game-cost]");
  cost.classList.toggle("is-warning", Boolean(blocker));
  cost.textContent = blocker || [miniGamePlanText(kind, request, game), note].filter(Boolean).join(" · ");
}

function gameFeedback(kind, text, error = false) {
  state.miscGameFeedback ||= {};
  state.miscGameFeedback[kind] = { text, error };
  const status = document.querySelector('[data-game-feedback="' + kind + '"]');
  if (status) {
    status.dataset.tone = error ? "error" : "ok";
    status.textContent = text;
  }
}
