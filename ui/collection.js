"use strict";

const CollectionView = (() => {
  function filteredCategory(category, groups, revealMatches) {
    if (groups.length === category.groups.length) return { ...category, groups, revealMatches };
    const totals = { collected: 0, total: 0, totalSets: groups.length, potentialBonuses: {}, collectedBonuses: {} };
    for (const group of groups) {
      totals.total += group.total;
      totals.collected += group.collected;
      for (const field of ["potentialBonuses", "collectedBonuses"]) {
        for (const [key, value] of Object.entries(group[field] || {})) {
          totals[field][key] = (totals[field][key] || 0) + (Number(value) || 0);
        }
      }
    }
    return { ...category, groups, revealMatches, totals };
  }

  function pieceTitle(item) {
    if (!item.sourceLabel && !item.target) return "";
    const text = item.sourceLabel ? `<small>${escapeHtml(item.sourceLabel)}</small>` : "";
    const link = item.target ? objectiveButton({ ...item.target, label: "Перейти" }) : "";
    return text + link;
  }

  function groupTools(group) {
    const canFilter = group.collected > 0 && !group.complete;
    const hint = group.requiresFullSet && !group.complete
      ? '<strong class="wearable-locked">Бонус включится после сбора всего комплекта</strong>' : "";
    if (!group.target && !canFilter && !hint) return "";
    return `<div class="wearable-group-tools">
      ${hint}${objectiveButton(group.target)}
      ${canFilter ? `<label class="toggle compact-toggle"><input type="checkbox" data-show-missing>
        <span>Только недостающие · ${formatNumber(group.total - group.collected)}</span></label>` : ""}
    </div>`;
  }

  function renderCameras() {
    const data = state.wearableCollectionDashboard?.cameras;
    const root = $("#collection-cameras");
    const title = $("#collection-cameras-title");
    const list = $("#collection-cameras-list");
    const button = $("#collection-cameras-missing");
    if (!data) {
      title.textContent = "Оформление камеры · нет данных";
      button.disabled = true;
      list.textContent = "Игра не прислала список камер. Попробуйте обновить инвентарь.";
      return;
    }
    title.textContent = `Оформление камеры · ${formatNumber(data.collected)} / ${formatNumber(data.total)}`;
    button.disabled = false;
    if (!root.open) {
      list.replaceChildren();
      return;
    }
    const showMissing = button.checked;
    const query = wearableCollectionSearchText($("#collection-cameras-search").value);
    const matches = data.items.filter(item => (!showMissing || item.owned === false)
      && (!query || wearableCollectionSearchText(item.name + " " + item.sourceLabel).includes(query)));
    list.innerHTML = matches.map(item => {
      const owned = item.owned === true;
      const label = item.owned == null ? "Неизвестно" : owned ? "Есть" : "Не собрано";
      const price = item.price > 0 ? `<small>${escapeHtml(formatCurrency(item.currency, item.price))}</small>` : "";
      return `<article class="camera-option">
        <div class="camera-art">${wearableImage(item)}</div>
        <div class="camera-heading"><strong>${escapeHtml(item.name)}</strong>${buildBadge(label, owned ? "success" : "neutral")}</div>
        <small>${escapeHtml(item.sourceLabel)}</small>
        ${price}${objectiveButton(item.target)}
      </article>`;
    }).join("") || '<p class="inline-note">Нет камер по выбранным условиям.</p>';
  }

  function bind() {
    $("#collection-cameras").addEventListener("toggle", renderCameras);
    $("#collection-cameras-missing").addEventListener("change", renderCameras);
    $("#collection-cameras-search").addEventListener("input", renderCameras);
    $("#misc-section-collection").addEventListener("click", openObjective);
    $("#wearable-collection-inventory").addEventListener("click", () => handleWearableCollectionDashboard());
    $("#wearable-collection-categories").addEventListener("change", event => {
      if (!event.target.matches("[data-show-missing]")) return;
      const detail = event.target.closest(".wearable-set-detail");
      detail.classList.toggle("only-missing", event.target.checked);
      for (const piece of detail.querySelectorAll(".wearable-piece.is-owned")) piece.hidden = event.target.checked;
    });
  }

  return { filteredCategory, pieceTitle, groupTools, renderCameras, bind };
})();

if (typeof module !== "undefined" && module.exports) module.exports = CollectionView;
