"use strict";

function lootFeedback(kind, message = "", failed = false) {
  const box = $("#loot-" + kind + "-feedback");
  box.hidden = !message;
  box.textContent = message;
  box.classList.toggle("is-error", failed);
}

function parcelClothingMarkup(parcel) {
  if (!parcel.ok) return "<strong>Нет данных посылки</strong><span>Обновите содержимое.</span>";
  const progress = parcel.clothingProgress;
  if (!progress) {
    return `<strong>Тушёнки в запасе · ${formatNumber(parcel.stewBalance)}</strong>
      <span>Игра не прислала счётчик гарантированной вещи.</span>`;
  }
  const lines = [];
  if (progress.poolExhausted) {
    lines.push(progress.nextGroupUnlockAtPoints || progress.pointsToNextGroup > 0
      ? "<strong>Доступные вещи собраны</strong><em>Новые вещи откроются за очки достижений.</em>"
      : "<strong>Все вещи собраны</strong><span>В посылках остались обычные награды.</span>");
  } else if (progress.remaining != null) {
    const current = Math.min(progress.pityOpenings, progress.opensSinceClothing);
    const percent = Math.round(current / progress.pityOpenings * 100);
    lines.push(`<div class="loot-guarantee"><strong>${progress.remaining <= 1 ? "Вещь в следующей посылке" : "Гарантированная вещь"}</strong>
      <b>${formatNumber(current)} / ${formatNumber(progress.pityOpenings)}</b></div>
      <div class="loot-progress-track" role="progressbar" aria-label="Открыто без вещи"
        aria-valuemin="0" aria-valuemax="${progress.pityOpenings}" aria-valuenow="${current}">
        <span style="width:${percent}%"></span>
      </div>`);
    if (progress.remaining > 1) lines.push(`<span>До гарантии осталось открыть · ${formatNumber(progress.remaining)}</span>`);
  }
  if (progress.pointsToNextGroup > 0) {
    const next = progress.nextGroupUnlockAtPoints;
    lines.push(`<span>До новой группы вещей · ${formatNumber(progress.pointsToNextGroup)} очк.${next && progress.achievementPoints != null
      ? ` (${formatNumber(progress.achievementPoints)} / ${formatNumber(next)})` : ""}</span>`);
  }
  const details = [];
  if (progress.totalOpens != null) details.push(`Всего открыто в игре · ${formatNumber(progress.totalOpens)}`);
  if (progress.unlockedGroups != null) details.push(`групп вещей · ${formatNumber(progress.unlockedGroups)}`);
  if (details.length) lines.push(`<span>${details.join(" · ")}</span>`);
  return lines.join("") || "<span>Игра не прислала счётчик гарантии.</span>";
}

function baulConfirmation(target) {
  const rare = [...(target.pending?.tattoos || []), ...(target.pending?.clothing || [])]
    .map(item => item.name || item.label).filter(Boolean);
  return [
    `Открыть баул ${formatNumber(target.level)}-го уровня за ${formatNumber(target.cost.amount)} мыла?`,
    rare.length ? `Внутри · ${rare.join(", ")}.` : "",
    target.belowMaxLevel ? `Содержимое растёт до ${formatNumber(target.maxLevel)}-го уровня.` : "",
  ].filter(Boolean).join("\n");
}

function updateBaulEstimate() {
  const controls = $("#baul-auto-controls");
  const dashboard = state.lootContainersDashboard;
  const price = dashboard?.baul?.cost?.amount;
  const fixed = $("#baul-auto-mode").value === "fixed";
  const enabled = $("#baul-auto-enabled").checked;
  const level = $("#baul-auto-min-level");
  const budget = Number($("#baul-auto-soap-limit").value);
  const spent = Number(state.baulAutomation?.soapSpentToday || 0);
  $("#baul-auto-reset").hidden = controls.dataset.dirty !== "true";
  $("#baul-auto-level-field").hidden = !fixed;
  const maxLevel = dashboard?.baul?.ok && dashboard.baul.maxLevel;
  if (maxLevel) level.max = String(maxLevel);
  else level.removeAttribute("max");
  $("#baul-auto-mode").options[0].textContent = "На максимальном уровне" + (maxLevel ? ` (${formatNumber(maxLevel)})` : "");
  const invalid = (fixed && (!level.value || !level.validity.valid))
    || !Number.isSafeInteger(budget) || budget < 0 || (enabled && (!price || budget < price));
  $("#baul-auto-save").disabled = controls.dataset.saving === "true" || !state.baulAutomation
    || controls.dataset.dirty !== "true" || (enabled && invalid);
  $("#baul-auto-estimate").textContent = !enabled
    ? "Ручное открытие доступно независимо от этого лимита."
    : !price ? "Обновите содержимое, чтобы проверить цену."
      : fixed && (!level.value || !level.validity.valid) ? "Укажите доступный уровень баула."
        : invalid ? `Лимит должен покрывать одно открытие за ${formatNumber(price)} мыла.`
          : `Цена · ${formatNumber(price)} мыла. Открытий до полуночи по Москве · ${formatNumber(Math.floor(Math.max(0, budget - spent) / price))}.`;
}

function renderBaulAutomation(automation, force = false) {
  const controls = $("#baul-auto-controls");
  const account = friendAccountId();
  if (controls.dataset.account !== account) {
    controls.dataset.dirty = "false";
    controls.dataset.account = account;
  }
  if (!force && controls.dataset.dirty === "true") {
    if (automation.version !== state.baulAutomation?.version) {
      $("#baul-auto-status").textContent = "Настройки изменились в другой вкладке. Ваши правки сохранены в форме.";
    }
    return;
  }
  state.baulAutomation = automation;
  const enabled = automation.enabled && automation.allowSoap;
  $("#baul-auto-enabled").checked = Boolean(enabled);
  $("#baul-auto-require-wearable").checked = Boolean(automation.requireWearable);
  $("#baul-auto-mode").value = automation.followMax ? "max" : "fixed";
  $("#baul-auto-min-level").value = (automation.followMax && state.lootContainersDashboard?.baul?.maxLevel) || automation.minLevel || "";
  $("#baul-auto-soap-limit").value = automation.soapDailyLimit ?? 0;
  $("#baul-auto-indicator").textContent = automation.lastError ? "· остановлено" : enabled ? "· включено" : "· выключено";
  const last = automation.lastAction;
  const lastMessage = last?.reason ? lootContainerReasonLabel(last.reason) : last?.type === "open" ? "Баул открыт." : "";
  $("#baul-auto-status").textContent = automation.lastError
    ? `Остановлено. ${automation.lastError}`
    : `${enabled ? "Включено" : "Выключено"} · мыло за сутки ${formatNumber(automation.soapSpentToday || 0)} / ${formatNumber(automation.soapDailyLimit || 0)}. ${lastMessage}`;
  if (last?.at && lastMessage) {
    appendLog("Автоматика баула", lastMessage, {
      key: `baul:${last.at}`, at: last.at, source: "misc", kind: automation.lastError ? "error" : "automation",
    });
  }
  controls.dataset.dirty = "false";
  updateBaulEstimate();
}

let baulSettingsRequest = 0;
async function loadBaulAutomation() {
  const account = friendAccountId();
  const request = ++baulSettingsRequest;
  try {
    const automation = await apiRequest("GET", "/api/misc/baul-automation");
    if (request === baulSettingsRequest && account === friendAccountId()) renderBaulAutomation(automation);
  } catch (error) {
    if (account !== friendAccountId() || request !== baulSettingsRequest) return;
    $("#baul-auto-status").textContent = "Настройки недоступны. Обновите содержимое.";
    appendLog("Автоматика баула", error.message || String(error), { source: "misc", kind: "error" });
  }
}

async function handleBaulAutomationSave() {
  const controls = $("#baul-auto-controls");
  const account = friendAccountId();
  if ($("#baul-auto-save").disabled || controls.dataset.account !== account || !account) return;
  const current = state.baulAutomation;
  const enabled = $("#baul-auto-enabled").checked;
  const soapDailyLimit = Number($("#baul-auto-soap-limit").value);
  const followMax = $("#baul-auto-mode").value === "max";
  const minLevel = Number($("#baul-auto-min-level").value);
  const when = followMax ? "на максимальном уровне" : `с ${formatNumber(minLevel)}-го уровня`;
  if (enabled && !window.confirm(`Открывать баул ${when} и тратить до ${formatNumber(soapDailyLimit)} мыла за сутки по Москве?`)) return;
  ++baulSettingsRequest;
  controls.dataset.saving = "true";
  const inputs = controls.querySelectorAll("input, select, button");
  inputs.forEach(input => { input.disabled = true; });
  try {
    const saved = await apiRequest("POST", "/api/misc/baul-automation", {
      expectedAccountId: account, expectedVersion: current.version,
      enabled, allowSoap: enabled, soapDailyLimit, followMax, minLevel,
      requireWearable: $("#baul-auto-require-wearable").checked,
    });
    if (account === friendAccountId()) renderBaulAutomation(saved, true);
  } catch (error) {
    if (account !== friendAccountId()) return;
    $("#baul-auto-status").textContent = error.message || String(error);
    appendLog("Автоматика баула", error.message || String(error), { source: "misc", kind: "error" });
  } finally {
    controls.dataset.saving = "false";
    inputs.forEach(input => { input.disabled = false; });
    updateBaulEstimate();
  }
}

function bindBaulControls() {
  $("#baul-auto-controls").addEventListener("input", event => {
    event.currentTarget.dataset.dirty = "true";
    $("#baul-auto-status").textContent = "Настройки изменены. Нажмите «Сохранить».";
    updateBaulEstimate();
  });
  $("#baul-auto-save").addEventListener("click", handleBaulAutomationSave);
  $("#baul-auto-reset").addEventListener("click", () => {
    if (state.baulAutomation) renderBaulAutomation(state.baulAutomation, true);
    void loadBaulAutomation();
  });
}
