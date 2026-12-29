"use strict";

const FridayMerchant = (() => {
  const endpoint = "/api/events/merchant";
  const account = () => String(state.activeStorageAccountId || "");
  const esc = value => escapeHtml(value);
  const number = value => Number.isSafeInteger(value) ? formatNumber(value) : "—";
  const icon = key => lootResourceIconMarkup(key, "merchant-icon");
  const label = key => CURRENCY_LABELS[key];
  let view = null;
  let loading = false;
  let pending = null;
  let request = 0;
  let refreshAt = Infinity;
  let target = "rubles";
  let submitted = null;
  let lastWallet = null;

  function amount(key, value) {
    const unit = key === "rubles" ? "₽" : key === "paper" ? "ед. бумаги" : key === "sugar" ? "сахара"
      : russianPlural(value, "папироса", "папиросы", "папирос");
    return number(value) + " " + unit;
  }

  function notice(message = "", error = false) {
    const element = $("#merchant-message");
    element.hidden = !message;
    element.classList.toggle("is-error", error);
    element.textContent = message;
  }

  function heading(info, timeLabel = "", time = null) {
    $("#merchant-info").textContent = info;
    const stamp = time ? new Date(time).toLocaleString("ru-RU", {
      timeZone: "Europe/Moscow", weekday: "short", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit",
    }) + " мск" : "";
    $("#merchant-time").innerHTML = timeLabel ? `<small>${esc(timeLabel)}</small><strong>${esc(stamp)}</strong>` : "";
    $("#friday-merchant").classList.toggle("is-active", !!view?.active);
  }

  function reset() {
    request++;
    loading = false;
    view = pending = submitted = lastWallet = null;
    refreshAt = Infinity;
    target = "rubles";
    $("#merchant-body").replaceChildren();
    $("#merchant-body").inert = false;
    heading("Проверяю, когда приедет Меняла…");
    notice();
  }

  function datePassed() {
    return view?.until != null && view.until <= Date.now();
  }

  function selected() {
    return view?.exchanges?.find(row => row.to === target);
  }

  function walletSnapshot() {
    const wallet = state.economy;
    if (!view?.active || state.economyStale || wallet?.stale || !wallet?.currencies
      || String(wallet.selfUserId) !== account()) return null;
    return Object.fromEntries(Object.keys(view.balances).map(key => [key, wallet.currencies[key]]));
  }

  function walletChanged() {
    const wallet = walletSnapshot();
    return wallet && Object.keys(wallet).some(key => Number.isSafeInteger(wallet[key])
      && wallet[key] !== lastWallet?.[key] && wallet[key] !== view.balances[key]);
  }

  function quote() {
    const row = selected();
    const text = $("#merchant-quantity")?.value;
    if (!row?.rate || !/^[1-9]\d{0,6}$/.test(text)) return null;
    const quantity = Number(text);
    const cost = quantity * row.rate;
    return Number.isSafeInteger(cost) ? { row, quantity, cost } : null;
  }

  function calculate() {
    const exchange = quote();
    const row = selected();
    if (!row) return;
    const { from, balances } = view;
    const valid = !!(row.choice && exchange && exchange.quantity <= row.max);
    const missing = exchange ? exchange.cost - balances[from] : 0;
    const error = !row.rate ? "Игра не сообщила курс."
      : row.max == null ? "Баланс недоступен. Обновите события."
      : !exchange ? "Введите целое число от 1 до 9 999 999."
      : missing > 0 ? "Не хватает " + number(missing) + (from === "sugar" ? " сахара"
        : russianPlural(missing, " папиросы", " папирос", " папирос"))
      : !valid ? "Обновите условия обмена." : "";
    const summary = $("#merchant-quote");
    summary.classList.toggle("is-error", !!error);
    summary.textContent = error || "Спишется " + amount(from, exchange.cost)
      + " · останется " + number(balances[from] - exchange.cost);
    $("#merchant-exchange").disabled = !valid || datePassed();
    $("#merchant-quantity").setAttribute("aria-invalid", String(!!error));
  }

  function exchangeHtml(quantity) {
    const row = selected();
    if (!row) return '<p class="is-error">Игра не указала, что принимает Меняла в этот приезд.</p>';
    const rates = view.exchanges.map(item =>
      `<button type="button" data-merchant-to="${esc(item.to)}" aria-pressed="${item.to === target}">
        <strong>${icon(item.to)}${esc(label(item.to))}</strong>
        <small>${item.rate ? esc(amount(view.from, item.rate)) + (item.to === "rubles" ? " за 1 ₽" : " за 1 ед.") : "Нет курса"}</small>
      </button>`).join("");
    return `<div class="merchant-rates" role="group" aria-label="Что получить">${rates}</div>
      <div class="merchant-form">
        <label for="merchant-quantity">${target === "rubles" ? "Сколько рублей получить" : "Сколько бумаги получить"}</label>
        <div class="merchant-input">
          <input id="merchant-quantity" type="text" inputmode="numeric" autocomplete="off" value="${esc(quantity)}"
            aria-describedby="merchant-quote" ${row.rate ? "" : "disabled"}>
          <button class="text-button" type="button" data-merchant-max ${row.max > 0 ? "" : "disabled"}>
            Макс.${row.max != null ? " " + number(row.max) : ""}
          </button>
        </div>
        <output id="merchant-quote" for="merchant-quantity"></output>
        <button class="action-button" type="button" id="merchant-exchange" disabled>Обменять</button>
      </div>`;
  }

  function offerHtml(row) {
    const rubles = view.balances.rubles;
    const shortage = row.price > 0 && rubles != null ? row.price - rubles : 0;
    const canFill = shortage > 0 && view.exchanges.some(item => item.to === "rubles" && item.choice && item.max >= shortage);
    const price = row.price ? number(row.price) + " ₽" : "Бесплатно";
    let action;
    if (row.bought) action = '<span class="merchant-received">Получено</span>';
    else if (!row.choice) action = '<span class="is-error">Нет данных</span>';
    else if (shortage > 0) action = `<small>Не хватает ${number(shortage)} ₽</small>${canFill
      ? `<button class="text-button" type="button" data-merchant-fill="${shortage}">Подставить в обмен</button>` : ""}`;
    else action = `<button type="button" class="action-button ${row.price ? "action-button-ghost" : ""}"
        data-merchant-buy="${esc(row.choice)}" aria-label="${esc(row.title)} · ${row.price ? "Купить за " + price : "Забрать бесплатно"}">
        ${row.price ? "Купить за " + price : "Забрать"}
      </button>`;
    return `<div class="merchant-offer${row.bought ? " is-bought" : ""}">
      <div><strong>${esc(row.title)}</strong>${row.price != null && (!row.choice || shortage > 0 || row.price === 0) ? `<small>${price}</small>` : ""}</div>
      ${row.rewards.length ? EventOffers.rewardList(row.rewards) : "<span>Состав недоступен</span>"}
      <div class="merchant-action">${action}</div>
    </div>`;
  }

  function render(quantity = 1) {
    const body = $("#merchant-body");
    if (!view.active) {
      const next = view.nextStartAt > Date.now() ? view.nextStartAt : null;
      heading("По пятницам меняет папиросы или сахар на рубли и бумагу. За рубли можно купить ресурсы.",
        next ? "Следующий приезд" : "Сейчас в отъезде", next);
      body.replaceChildren();
      return;
    }
    const accepts = view.from === "cigarettes" ? "папиросы" : "сахар";
    heading(view.from ? "В этот приезд принимает " + accepts + "." : "Меняла приехал.",
      view.until ? "Доступен до" : "Сейчас в игре", view.until);
    const balance = key => `<span class="merchant-balance">${icon(key)}${esc(label(key))} <b>${number(view.balances[key])}</b></span>`;
    body.innerHTML = `<div class="merchant-trade">
        <div class="merchant-section-head"><h4>Обмен</h4>${view.from ? balance(view.from) : ""}</div>
        ${exchangeHtml(quantity)}
      </div>
      <div class="merchant-store">
        <div class="merchant-section-head"><h4>Наборы за рубли</h4>${balance("rubles")}</div>
        ${view.offers.map(offerHtml).join("") || "<p>В этот приезд наборов пока нет.</p>"}
      </div>`;
    calculate();
  }

  async function refresh(keepMessage = false) {
    if (pending || loading) return view;
    const id = ++request;
    const owner = account();
    const body = $("#merchant-body");
    const current = () => id === request && owner === account();
    loading = true;
    const field = $("#merchant-quantity");
    const keepFocus = field && document.activeElement === field;
    if (!keepFocus) body.inert = true;
    if (!keepMessage) notice();
    try {
      const data = await apiRequest("GET", endpoint);
      if (!current()) return null;
      if (String(data.selfUserId) !== owner || typeof data.active !== "boolean") throw new Error();
      // A debit can already be visible while the game still marks the tier as
      // unclaimed. Its new balance changes the quote, so check the tier too.
      if (data.active && submitted && (submitted.code
        ? data.offers.some(row => row.code === submitted.code && !row.bought)
        : data.exchanges.some(row => row.choice === submitted.choice))) {
        throw new Error("Игра ещё не обновила баланс или наборы. Обновите события позже.");
      }
      const previous = selected();
      const keepDraft = !submitted && previous && view.from === data.from;
      view = data;
      submitted = null;
      lastWallet = walletSnapshot();
      if (!selected()?.rate) target = data.exchanges?.find(row => row.rate)?.to || "rubles";
      const due = data.active ? data.until : data.nextStartAt;
      refreshAt = due > Date.now() ? due : Infinity;
      const preserve = keepDraft && previous.to === target && previous.rate === selected()?.rate;
      const refocus = preserve && keepFocus && document.activeElement === field;
      render(preserve ? field.value : 1);
      if (refocus) {
        const next = $("#merchant-quantity");
        next.focus({ preventScroll: true });
        next.setSelectionRange(field.selectionStart, field.selectionEnd);
      }
      return view;
    } catch (error) {
      if (!current()) return null;
      view = null;
      body.replaceChildren();
      refreshAt = Date.now() + 60000;
      heading(error.message === "Unknown API route" ? "Перезапустите сервер Pbot и обновите страницу, чтобы увидеть Менялу."
        : submitted ? "Проверьте баланс и обновите события перед следующей операцией."
        : "Не удалось узнать расписание Менялы. Обновите события.");
      if (!keepMessage && submitted) notice(error.message, true);
      return null;
    } finally {
      if (current()) { loading = false; body.inert = false; }
    }
  }

  function checkForUpdates() {
    if (pending || loading) return;
    if (Date.now() >= refreshAt) void refresh();
    else if (walletChanged()) void refresh(true);
  }

  function afterBalance(key, delta) {
    const before = view.balances[key];
    return before == null ? "" : `<p class="offer-total">${esc(label(key))} <b>${number(before)} → ${number(before + delta)}</b></p>`;
  }

  async function transact(row, quantity, cost) {
    if (pending || loading || !row?.choice || view.selfUserId !== account()) return;
    if (datePassed()) return refresh();
    const exchange = !!row.to;
    const currency = exchange ? view.from : "rubles";
    if (cost > 0 && (view.balances[currency] == null || cost > view.balances[currency])) return;
    const currentView = view;
    const ticket = {};
    pending = ticket;
    const current = () => pending === ticket && currentView === view && account() === view.selfUserId;
    let sent = false;
    try {
      const title = exchange ? "Подтвердите обмен" : "Меняла · " + row.title;
      const details = exchange
        ? `<p>${esc(amount(currency, cost))} → <strong>${esc(amount(row.to, quantity))}</strong></p>
           ${afterBalance(currency, -cost)}${afterBalance(row.to, quantity)}`
        : EventOffers.rewardList(row.rewards) + (cost ? afterBalance("rubles", (row.rewards.find(r => r.type === "rubles")?.value || 0) - cost) : "");
      const caption = exchange ? "Обменять" : cost ? "Купить за " + amount("rubles", cost) : "Забрать бесплатно";
      if (!await EventOffers.confirm(title, details, caption) || !current()) return;
      if (datePassed()) { notice("Время приезда истекло. Обновите события.", true); return; }
      if (walletChanged()) { notice("Баланс изменился. Проверьте сумму ещё раз.", true); return; }
      $("#merchant-body").inert = true;
      notice("Проверяю условия и баланс…");
      sent = true;
      const result = await apiRequest("POST", endpoint + "/action", {
        expectedAccountId: view.selfUserId, choice: row.choice, quantity, expectedCost: cost, dryRun: false,
      });
      if (!current()) return;
      if (!result.applied || String(result.selfUserId) !== account()) throw new Error("Проверьте результат в игре.");
      submitted = row;
      const received = result.granted.map(item => item.label + " +" + number(item.value)).join(", ");
      const receipt = (cost ? "Списано " + amount(currency, cost) + " · " : "Получено бесплатно · ") + received;
      notice(receipt);
      appendLog("Меняла", receipt, { source: "misc", kind: "reward" });
    } catch (error) {
      if (!current()) return;
      notice(error.message || "Проверьте результат в игре.", true);
      if (sent) {
        view = null;
        refreshAt = Infinity;
        $("#merchant-body").replaceChildren();
        heading("Обновите события и проверьте баланс перед повтором.");
      }
    } finally {
      if (pending === ticket) {
        pending = null;
        $("#merchant-body").inert = false;
        if (sent && account() === currentView.selfUserId) {
          await Promise.all([view && refresh(true), handleEconomyRefresh({ afterPurchase: true }).catch(() => {})]);
        } else checkForUpdates();
      }
    }
  }

  function bind() {
    const root = $("#friday-merchant");
    root.addEventListener("error", event => { if (event.target.tagName === "IMG") event.target.hidden = true; }, true);
    root.addEventListener("input", event => { if (event.target.id === "merchant-quantity") calculate(); });
    root.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button || button.disabled || pending || loading || !view?.active || view.selfUserId !== account()) return;
      if (datePassed()) { void refresh(); return; }
      const { merchantTo, merchantMax, merchantFill, merchantBuy } = button.dataset;
      if (merchantTo || merchantFill) {
        target = merchantTo || "rubles";
        render(merchantFill || 1);
        if (merchantFill) $("#merchant-quantity").focus();
        else root.querySelector('[data-merchant-to][aria-pressed="true"]')?.focus({ preventScroll: true });
      } else if (merchantMax != null) {
        $("#merchant-quantity").value = selected().max;
        calculate();
      } else if (button.id === "merchant-exchange") {
        const data = quote();
        if (data && data.quantity <= data.row.max) void transact(data.row, data.quantity, data.cost);
      } else if (merchantBuy) {
        const row = view.offers.find(item => item.choice === merchantBuy);
        if (row) void transact(row, 1, row.price);
      }
    });
  }

  return { bind, reset, refresh, checkForUpdates };
})();
