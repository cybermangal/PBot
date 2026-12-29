"use strict";

const EventOffers = (() => {
  const endpoint = "/api/events/offer";
  const cards = new Map();
  const account = () => String(state.activeStorageAccountId || "");
  const esc = value => escapeHtml(value);
  const number = n => Number.isFinite(n) ? formatNumber(n) : "—";
  const price = n => n === 0 ? "Бесплатно" : number(n) + " мыла";
  const rules = {
    huckster_offer: "В каждой вкладке наборы открываются по порядку.",
    global_limited_offer: "Один ящик на всю акцию. После покупки остальные станут недоступны.",
    raid: "Можно выбрать одно усиление урона.",
  };
  let pending = null;
  let previous = "";

  function balance() {
    const wallet = state.economy;
    const value = wallet?.currencies?.soap;
    return wallet && !wallet.stale && !state.economyStale && String(wallet.selfUserId) === account()
      && Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  function notice(text = "", error = false) {
    const element = $("#offer-message");
    element.hidden = !text;
    element.textContent = text;
    element.classList.toggle("is-error", error);
  }

  function reset() {
    pending = null;
    cards.clear();
    previous = "";
    if ($("#offer-dialog").open) $("#offer-cancel").click();
    $("#offer-confirm-details").replaceChildren();
    $("#event-offers").replaceChildren();
    notice();
  }

  function rewardList(items) {
    return `<span class="offer-rewards">${items.map(item => {
      const url = getBossComboResourceIconUrl(item.type);
      return `<span class="offer-reward">
        ${typeof url === "string" && url ? `<img src="${esc(url)}" alt="" loading="lazy">` : ""}
        <span>${esc(item.label)}</span> <b>×${number(item.value)}</b></span>`;
    }).join("")}</span>`;
  }

  function contents(row) {
    const random = row.possible?.length
      ? `<small>Возможные случайные награды</small>${rewardList(row.possible)}` : "";
    const stock = row.remaining === null && row.globalLimit === null ? "<small>Без общего лимита</small>"
      : row.remaining == null ? "" : `<small>Осталось ${number(row.remaining)}${
        row.globalLimit != null ? " из " + number(row.globalLimit) : ""}</small>`;
    return `${rewardList(row.rewards)}${random}${stock}`;
  }

  function rowHtml(row, soap) {
    const ready = !!row.choice;
    const short = ready && soap != null && soap < row.price;
    const disabled = pending || soap == null || short;
    const status = { bought: "Куплено", sold: "Распродано", locked: "Закрыто", unknown: "Нет данных" };
    const caption = row.price ? "Купить · " + price(row.price) : "Забрать";
    const button = ready
      ? `<button type="button" class="action-button" data-offer-buy="${esc(row.choice)}" ${disabled ? "disabled" : ""}
        aria-label="${caption} · ${esc(row.title)}">${caption}</button>`
      : `<span>${status[row.status] || "Недоступно"}</span>${row.price == null ? "" : `<small>${price(row.price)}</small>`}`;
    return `<div class="offer-row is-${esc(row.status)}">
      <strong>${esc(row.title)}${row.percent != null ? " +" + number(row.percent) + "%" : ""}</strong>
      <div class="offer-contents">${contents(row)}</div>
      <div class="offer-buy">${button}${short ? `<small>Не хватает ${price(row.price - soap)}</small>` : ""}</div>
    </div>`;
  }

  function body(card, soap) {
    if (card.loading) return '<p>Загружаю предложения…</p>';
    if (card.error) return `<p class="is-error">${esc(card.error)}</p>`;
    const view = card.view;
    if (!view || view.inactive || view.until <= Date.now()) return "<p>Продажа завершена.</p>";
    const tabs = view.groups.length > 1 ? `<div class="offer-tabs" role="group" aria-label="Категории наборов">
      ${view.groups.map(tab => `<button type="button" data-offer-tab="${esc(tab.id)}" aria-pressed="${card.tab === tab.id}">
        ${esc(tab.title)} <span>${number(tab.bought)}/${tab.rows.length}</span></button>`).join("")}</div>` : "";
    const group = view.groups.find(g => g.id === card.tab);
    const boughtBox = view.type === "global_limited_offer" && group.rows.find(row => row.status === "bought");
    const hint = boughtBox ? "Вы выбрали ящик «" + boughtBox.title + "». В этой акции можно купить только один ящик."
      : group.reason || rules[view.type];
    return `${tabs}${hint ? `<p class="offer-rule">${esc(hint)}</p>` : ""}
      ${soap == null ? '<p class="is-error">Баланс мыла недоступен. Обновите события перед покупкой.</p>' : ""}
      <div class="offer-rows">${group.rows.map(row => rowHtml(row, soap)).join("")}</div>`;
  }

  function render() {
    const soap = balance();
    const html = [...cards.values()].map(card => {
      const { entry, view, clockLabel } = card;
      const until = Math.min(entry.until || Infinity, view?.until || Infinity);
      const time = Number.isFinite(until) ? "до " + clockLabel(until) : "";
      return `<section class="offer-card" data-offer="${esc(entry.type)}">
        <div class="offer-heading">
          <h3>${esc(entry.title)}</h3><span>${esc(time)}</span>
          <strong>${lootResourceIconMarkup("soap", "offer-soap")}Мыло <b>${number(soap)}</b></strong>
        </div>
        ${body(card, soap)}
      </section>`;
    }).join("");
    if (html === previous) return;
    previous = html;
    const root = $("#event-offers");
    const focus = document.activeElement;
    const type = focus?.closest("[data-offer]")?.dataset.offer;
    root.innerHTML = html;
    if (type && focus.dataset.offerTab) {
      root.querySelector(`[data-offer="${type}"] [data-offer-tab="${focus.dataset.offerTab}"]`)?.focus({ preventScroll: true });
    }
  }

  async function load(card) {
    const { entry } = card;
    const request = ++card.request;
    card.loading = true;
    card.error = "";
    card.view = null;
    const current = () => cards.get(entry.type) === card && request === card.request && card.account === account();
    try {
      const view = await apiRequest("GET", endpoint + "?type=" + encodeURIComponent(entry.type));
      if (!current()) return;
      if (String(view.selfUserId) !== account() || view.type !== entry.type
        || (!view.inactive && entry.runId && entry.runId !== view.runId)) {
        throw new Error("Событие или аккаунт изменились. Обновите расписание.");
      }
      if (card.purchased && view.groups?.some(group => group.rows.some(row => row.choice === card.purchased))) {
        throw new Error("Покупка принята. Игра ещё не обновила наборы. Обновите предложения позже.");
      }
      card.purchased = null;
      card.view = view;
      if (!view.inactive && !view.groups.some(g => g.id === card.tab)) {
        card.tab = (view.groups.find(g => g.rows.some(row => row.choice)) || view.groups[0]).id;
      }
    } catch (error) {
      if (current()) card.error = error.message || "Не удалось загрузить предложения.";
    } finally {
      if (current()) { card.loading = false; render(); }
    }
  }

  function sync(entries, force, clockLabel) {
    for (const [type, card] of cards) {
      if (card.account !== account() || !entries.some(entry => entry.type === type && entry.runId === card.entry.runId)) {
        cards.delete(type);
      }
    }
    for (const entry of entries) {
      const old = cards.get(entry.type);
      const card = old || { account: account(), request: 0, clockLabel };
      card.entry = entry;
      cards.set(entry.type, card);
      if (!old || (force && !pending && !card.loading)) void load(card);
    }
    render();
  }

  function confirm(heading, details, caption) {
    $("#offer-confirm-title").textContent = heading;
    $("#offer-confirm-details").innerHTML = details;
    const confirmButton = $("#offer-confirm");
    confirmButton.textContent = caption;
    return runDialogConfirmation({ dialog: $("#offer-dialog"), confirmButton, cancelButton: $("#offer-cancel") });
  }

  function confirmPurchase(card, group, row, soap) {
    const heading = [card.entry.title, group.title, row.title].filter(Boolean).join(" · ");
    const details = `<div class="offer-contents">${contents(row)}</div>
      ${row.percent != null ? `<p>Усиление урона +${number(row.percent)}%</p>` : ""}
      ${["global_limited_offer", "raid"].includes(card.entry.type) ? `<p>${rules[card.entry.type]}</p>` : ""}
      <p class="offer-total">Мыло <b>${number(soap)} → ${number(soap - row.price)}</b></p>`;
    return confirm(heading, details, row.price ? "Купить за " + price(row.price) : "Забрать");
  }

  async function buy(card, choice) {
    const soap = balance();
    const group = card.view?.groups?.find(g => g.id === card.tab);
    const row = group?.rows.find(item => item.choice === choice);
    if (pending || !row || !choice || soap == null || row.price > soap || card.account !== account()) return;
    const type = card.entry.type;
    const ticket = {};
    pending = ticket;
    try {
      if (!await confirmPurchase(card, group, row, soap) || pending !== ticket) return;
      if (cards.get(type) !== card || card.account !== account() || soap !== balance()
        || card.view.until <= Date.now() || (card.entry.until && card.entry.until <= Date.now())) {
        notice("Событие, аккаунт или баланс изменились. Обновите предложения.", true);
        return;
      }
      render();
      notice("Проверяю цену и наличие…");
      const result = await apiRequest("POST", endpoint + "/buy", {
        type, choice, expectedAccountId: card.account, expectedPrice: row.price, dryRun: false,
      });
      if (pending !== ticket || account() !== card.account) return;
      if (!result.applied || String(result.selfUserId) !== card.account) throw new Error("Проверьте покупку в игре.");
      card.purchased = choice;
      const receipt = ["Куплено", group.title, row.title, result.soapSpent > 0 ? "Списано " + price(result.soapSpent) : "",
        ...result.granted.map(item => item.label + " ×" + number(item.value))].filter(Boolean).join(" · ");
      notice(receipt);
      appendLog(card.entry.title, receipt, { source: "misc", kind: "reward" });
      if (group.id === "pobeg") void Pobeg.refresh();
      await Promise.all([load(card), handleEconomyRefresh({ afterPurchase: true }).catch(() => {})]);
    } catch (error) {
      if (pending !== ticket || account() !== card.account) return;
      card.error = "Обновите предложения перед повторной покупкой.";
      notice(error.message || "Проверьте покупку в игре.", true);
      void handleEconomyRefresh({ afterPurchase: true }).catch(() => {});
    } finally {
      if (pending === ticket) { pending = null; render(); }
    }
  }

  function bind() {
    for (const root of [$("#event-offers"), $("#offer-dialog")]) {
      root.addEventListener("error", event => {
        if (event.target.tagName === "IMG") event.target.hidden = true;
      }, true);
    }
    $("#season-refresh").addEventListener("click", () => { if (!pending) notice(); });
    $("#event-offers").addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button || button.disabled || pending) return;
      const card = cards.get(button.closest("[data-offer]")?.dataset.offer);
      if (!card || card.error || !card.view?.groups) return;
      const { offerTab, offerBuy } = button.dataset;
      if (offerTab && card.view.groups.some(group => group.id === offerTab)) {
        card.tab = offerTab;
        render();
      } else if (offerBuy) void buy(card, offerBuy);
    });
  }

  return { bind, sync, reset, confirm, rewardList };
})();
