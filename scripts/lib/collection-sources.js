"use strict";

const { gameAssetUrl } = require("./game-assets");

const modes = {
  pacansky: "Пацанский", blotnoy: "Блатной", avtoritetny: "Авторитетный",
  odin: "Соло", vorovskoy: "Воровской", brigade: "Бригадный",
};
const games = { katala: "Катала", wheel: "Фортуна", slots: "Фартовый", poker: "Покер", dice: "Кости" };
const eventNames = {
  doorbreaker: "Взлом", letsCook: "Пора варить!", sani: "Сани", battleTrain: "По этапу",
  optWholesale: "Оптовая закупка", shodnyak: "Сходняк", pobeg: "Побег",
};

function normalizeSources(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(entry => /^[a-zA-Z]{1,40}$/.test(entry?.source || ""))
    .map(({ source, subId }) => ({
      source, ...(subId != null && /^[a-zA-Z0-9_-]{1,60}$/.test(subId) ? { subId: String(subId) } : {}),
    }));
}

function modeFromDescription(value) {
  const text = String(value || "").toLowerCase();
  if (/пацанск/.test(text)) return "pacansky";
  if (/блатн/.test(text)) return "blotnoy";
  if (/авторитетн/.test(text)) return "avtoritetny";
  if (/одиноч|соло/.test(text)) return "odin";
  if (/воровск/.test(text)) return "vorovskoy";
  if (/бригадн/.test(text)) return "brigade";
  return null;
}

function bossDropIndex(catalog) {
  const bosses = new Map(), combos = new Map(), victories = new Map();
  function add(map, item, type, boss, mode, condition = "") {
    const id = Number(item?.id ?? item?.[type + "Id"] ?? item);
    if (!id || !type) return;
    const key = type + ":" + id;
    const list = map.get(key) || [];
    if (!list.some(entry => entry.boss.id === boss.id && entry.mode === mode)) list.push({ boss, mode, condition });
    map.set(key, list);
  }
  for (const boss of catalog?.bosses || []) {
    bosses.set(Number(boss.id), boss);
    const drop = boss.globalReward?.itemDrop;
    for (const item of drop?.items || []) {
      add(victories, item, item.type, boss, null, drop.byChance ? "случайная награда" : "за победу");
    }
    if (boss.soloSetReward && boss.modes?.some(mode => mode.key === "odin")) {
      const share = boss.soloSetReward.requiredDamageSharePercent;
      add(victories, boss.soloSetReward, "tattoo", boss, "odin", share ? "от " + share + "% личного урона" : "");
    }
    for (const mode of boss.modes || []) {
      for (const item of mode.rewards?.items || []) add(victories, item, item.type, boss, mode.key);
    }
    for (const key of boss.comboModeKeys || Object.keys(boss.combos || {})) {
      const drops = boss.combos?.[key]?.itemCatalog;
      if (!drops) continue;
      for (const [type, list] of [["tattoo", drops.tattoos], ["clothing", drops.clothing], ["camera", drops.cameras]]) {
        for (const item of list || []) add(combos, item, type, boss, key);
      }
    }
  }
  return { bosses, combos, victories };
}

function bossSource(item, source, index, fallback) {
  const key = item.type + ":" + item.id;
  const combo = source?.source === "combo" || !source && index.combos.has(key);
  const known = (combo ? index.combos : index.victories).get(key) || [];
  const boss = known[0]?.boss || index.bosses.get(Number(source?.subId));
  if (!boss || combo && !boss.comboModeKeys?.length && !known.length) {
    return { categoryId: "other", sourceLabel: "Источник сейчас недоступен", hideDescription: true };
  }
  // An item can point to an older combo. Never assign its original sequence
  // or a guessed mode to a boss after the game changes its rules.
  if (combo && !known.length && boss.comboModeKeys?.some(k => boss.combos?.[k]?.itemCatalog)) {
    return { categoryId: "other", sourceLabel: "Источник сейчас недоступен", hideDescription: true };
  }
  const inferred = combo ? null : modeFromDescription(item.description || fallback.sourceLabel);
  const mode = known.length === 1 ? known[0].mode
    : !known.length && boss.modes?.some(m => m.key === inferred) ? inferred : null;
  const name = boss.title || "Босс №" + boss.id;
  const condition = known.length === 1 ? known[0].condition : "";
  const label = (combo ? "Комбо · " : "") + name + (mode && modes[mode] ? " · " + modes[mode] : "")
    + (condition ? " · " + condition : "");
  return {
    categoryId: "bosses",
    sourceLabel: label,
    target: { tab: "bosses", id: Number(boss.id), ...(mode ? { battleMode: mode } : {}), label: "К боссу · " + name },
  };
}

function collectionSource(item, fallback, index) {
  const source = item.sources?.[0];
  const key = item.type + ":" + item.id;
  const game = source?.subId;
  const label = fallback.sourceLabel;
  if (index.bosses.size && (source?.source === "boss" || source?.source === "combo"
    || !source && (index.combos.has(key) || index.victories.has(key)))) {
    return bossSource(item, source, index, fallback);
  }
  if (item.type === "tattoo" && /ворона/i.test(label)) return fallback;
  if (item.sourceType === "prison" || item.sourceType === "master") {
    return { ...fallback, target: {
      tab: "prison", mode: item.sourceType, id: item.sourceId, isDay: item.sourceMode !== "night",
      label: item.sourceType === "master" ? "К мастеру" : "К ходке",
    } };
  }
  switch (source?.source) {
    case "kolsik":
      return { categoryId: "blind_tattooist", sourceLabel: "Слепой кольщик" + (item.sources.some(s => s.source === "purchase") ? " · доступно в магазине" : "") };
    case "camp":
      return { categoryId: "brigades", sourceLabel: label };
    case "event": {
      if (game === "pobeg") {
        const description = String(item.description || label || "");
        const sourceLabel = /Крестом/i.test(description) ? "Побег · победа над Крестом"
          : /сундук/i.test(description) ? "Побег · сундук" : eventNames.pobeg;
        return { categoryId: "events", sourceLabel,
          target: { tab: "misc", mode: "events", id: "pobeg", label: "К побегу" } };
      }
      const names = item.sources.map(s => eventNames[s.subId]).filter(Boolean);
      return {
        categoryId: game === "optWholesale" ? "wholesale" : "events",
        sourceLabel: names.length > 1 ? names.join(" · ") : label,
        ...(game === "shodnyak" || game === "letsCook" || game === "sani"
          ? { target: { tab: "misc", mode: "events", label: "К событиям" } } : {}),
      };
    }
    case "zaruba":
      return { ...fallback, target: { tab: "zaruba", label: "К Зарубам" } };
    case "package":
      return { ...fallback, target: { tab: "misc", mode: "containers", label: "К посылкам" } };
    case "other":
      if (item.sources.length > 1) return fallback;
      if (Object.hasOwn(games, game)) {
        return { categoryId: "gambling", sourceLabel: label,
          target: { tab: "misc", mode: game === "slots" ? "fartovy" : game, label: games[game] } };
      }
      if (game === "baul") return { ...fallback, target: { tab: "misc", mode: "containers", label: "К баулу" } };
      if (game === "monthlyQuests") return { ...fallback, target: { tab: "misc", mode: "deals", label: "К Делюгам" } };
      break;
  }
  return fallback;
}

function cameraCollection(cameras, inventory, index) {
  if (!Array.isArray(cameras)) return null;
  const owned = Array.isArray(inventory?.ownedCameras) ? new Set(inventory.ownedCameras.map(Number)) : null;
  const items = cameras.filter(item => item && Number(item.id) > 0).map(camera => {
    const id = Number(camera.id);
    const description = String(camera.name || "");
    const source = index.victories.has("camera:" + id) || index.combos.has("camera:" + id)
      ? bossSource({ id, type: "camera", description }, null, index, {}) : null;
    return {
      id,
      name: id === 1 ? "Стандартная камера" : "Камера №" + id,
      sourceLabel: source?.sourceLabel || description,
      target: source?.target,
      imageUrl: gameAssetUrl(camera.imageUrl),
      owned: typeof camera.owned === "boolean" ? camera.owned : owned?.has(id) ?? null,
      price: Number(camera.price) || 0,
      currency: camera.currency || null,
    };
  });
  return { items, total: items.length, collected: items.filter(item => item.owned).length };
}

module.exports = { normalizeSources, modeFromDescription, bossDropIndex, collectionSource, cameraCollection };
