"use strict";

const StashPanel = (() => {
  const panel = () => state.miscDashboard?.stashes;
  const busy = () => Boolean(state.miscVparitPending || state.miscDashboard?.vparit?.running || state.stashActionPending);

  function status(id, text = "", error = false) {
    const node = $(id);
    node.hidden = !text;
    node.dataset.error = String(error);
    node.textContent = text;
  }

  function reset() {
    state.stashActionPending = false;
    $("#stash-gift-form").reset();
    $("#stash-gift").open = $("#stash-wishlist").open = false;
    $("#stash-wishlist-list").replaceChildren();
    $("#misc-stash-refresh").disabled = false;
    status("#stash-gift-status");
    status("#stash-wishlist-status");
  }

  function renderWishlist() {
    const wishes = panel()?.wishlist;
    if (!wishes?.available || !$("#stash-wishlist").open) return;
    const items = wishes.items.slice().sort((a,b) => Number(b.wanted) - Number(a.wanted));
    const full = wishes.count >= wishes.limit;
    const list = $("#stash-wishlist-list");
    const rows = items.map(item => {
      const key = [item.prisonId, item.collectionId, item.itemId].join("/");
      const title = `${item.zone || "Зона № " + item.prisonId} · ${item.name || "Набор № " + item.collectionId}`;
      const image = `${GAME_ASSET_BASE_URL}/PrisonV3/collections/${key}.webp`;
      return `<article class="stash-wish-row ${item.wanted ? "is-wanted" : ""}">
        <img src="${escapeHtml(image)}" alt="" width="34" height="34" loading="lazy">
        <div><strong>${escapeHtml(title)}</strong>
          <small>Нычка № ${item.itemId} · ${item.count > 0 ? "уже есть" : item.wanted ? "в списке" : "не хватает"}</small></div>
        <button type="button" class="text-button" data-wish="${key}" data-add="${!item.wanted}"
          ${busy() || full && !item.wanted ? "disabled" : ""}>${item.wanted ? "Убрать" : "Добавить"}</button>
      </article>`;
    });
    list.innerHTML = rows.join("") || '<p class="inline-note">У вас есть все виды нычек.</p>';
  }

  function render(stashes, vparit) {
    const duration = stashes.estimatedDurationMs;
    $("#misc-stash-explanation").textContent = vparit.running
      ? "Можно перейти на другую вкладку. Остановка прервёт очередь после текущего набора."
      : `Копии одного набора продаются вместе.${duration > 0 ? " Вся серия займёт примерно " + formatBatchDuration(duration) : ""}`;
    $("#stash-duplicates").textContent = ` · доступно ${formatNumber(stashes.duplicates)}`;
    $("#stash-send-btn").disabled = busy() || !stashes.duplicates;
    $("#stash-recipient").disabled = $("#stash-quantity").disabled = busy();
    $("#stash-wishlist").hidden = !stashes.wishlist?.available;
    if (stashes.wishlist?.available) {
      const { count, limit } = stashes.wishlist;
      $("#stash-wishlist-summary").textContent = ` · ${count} / ${limit}${count >= limit ? " · заполнен" : ""}`;
      if (!vparit.running) renderWishlist();
      else for (const button of $("#stash-wishlist-list").querySelectorAll("button")) button.disabled = true;
    }
  }

  function openGift(count) {
    $("#stash-gift").open = true;
    $("#stash-quantity").value = String(Math.max(1, Math.min(Number(count) || 1, 100)));
    $("#stash-gift").scrollIntoView({ block: "center" });
    $("#stash-recipient").focus({ preventScroll: true });
  }

  async function refresh() {
    const account = friendAccountId();
    const result = await handleMiscDashboard({ section: "stashes", silent: true, forceRefresh: true });
    if (account !== friendAccountId()) return null;
    if (result) $("#misc-stash-refresh").textContent = "Обновить";
    else $("#misc-stash-refresh").textContent = "Повторить обновление";
    return result;
  }

  async function execute(options, feedback) {
    if (busy()) return;
    const account = friendAccountId();
    if (!account || String(state.miscDashboard?.selfUserId) !== account) return;
    state.stashActionPending = true;
    status(feedback, "Проверяю нычки…");
    renderMiscStashes(panel(), state.miscDashboard.vparit);
    try {
      const result = await apiRequest("POST", "/api/misc/stashes/action", { ...options, expectedAccountId: account });
      if (account !== friendAccountId()) return;
      if (options.action === "wish") {
        status(feedback, options.wanted ? "Нычка добавлена в список желаний." : "Нычка убрана из списка желаний.");
      } else {
        const reasons = {
          stash_inventory_unavailable: "Не удалось обновить остаток.",
          no_duplicate_stashes: "Дубликаты закончились.",
          stash_give_failed: "Игра отклонила передачу.",
          stash_give_unconfirmed: "Игра не подтвердила последнюю передачу. Сверьте остаток перед повтором.",
          stash_busy: "Дождитесь окончания текущей операции.",
        };
        const message = `Подтверждено передач — ${result.sent} из ${result.requested}. ${result.message || reasons[result.reason] || ""}`.trim();
        status(feedback, message, result.sent !== result.requested);
        appendLog("Нычки", message);
      }
    } catch (error) {
      if (account === friendAccountId()) status(feedback, error.message || String(error), true);
    } finally {
      if (account === friendAccountId()) {
        await refresh();
        if (account === friendAccountId()) {
          state.stashActionPending = false;
          if (panel()) renderMiscStashes(panel(), state.miscDashboard.vparit);
        }
      }
    }
  }

  function bind() {
    $("#stash-wishlist").addEventListener("toggle", renderWishlist);
    $("#stash-wishlist-list").addEventListener("error", event => {
      if (event.target.tagName === "IMG") event.target.style.visibility = "hidden";
    }, true);
    $("#stash-wishlist-list").addEventListener("click", event => {
      const button = event.target.closest("[data-wish]");
      if (!button || button.disabled) return;
      const [prisonId, collectionId, itemId] = button.dataset.wish.split("/").map(Number);
      void execute({ action: "wish", prisonId, collectionId, itemId, wanted: button.dataset.add === "true" }, "#stash-wishlist-status");
    });
    $("#stash-gift-form").addEventListener("submit", event => {
      event.preventDefault();
      if (busy()) return;
      const recipientId = $("#stash-recipient").value.trim();
      const count = Number($("#stash-quantity").value);
      if (recipientId === friendAccountId()) return status("#stash-gift-status", "Укажите ID другого игрока.", true);
      const available = panel()?.duplicates || 0;
      if (count > available) return status("#stash-gift-status", `Доступно дубликатов — ${formatNumber(available)}. Уменьшите количество.`, true);
      if (!window.confirm(`Передать дубликаты игроку ${recipientId}?\nКоличество — ${formatNumber(count)}. Вернуть их через Pbot нельзя.`)) return;
      void execute({ action: "send", recipientId, count }, "#stash-gift-status");
    });
    $("#misc-stash-refresh").addEventListener("click", async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try { await refresh(); } finally { button.disabled = false; }
    });
  }

  return { bind, reset, render, openGift };
})();
