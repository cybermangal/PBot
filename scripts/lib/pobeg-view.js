"use strict";

const { createHash } = require("node:crypto");

const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const id = n => count(n) > 0 ? n : null;
const list = value => Array.isArray(value) ? value : [];
const text = (value, limit = 100) => typeof value === "string" ? value.trim().slice(0, limit) : "";
const indexed = (items, key) => new Map(list(items).filter(x => id(x?.[key])).map(x => [x[key], x]));
const currencyKeys = ["cigarettes", "sugar", "soap", "food", "pills", "stashes", "savings"];
const statKeys = ["attack", "defense", "health", "stamina", "crit", "speed"];

function price(raw) {
  const key = raw?.currency || raw?.resource;
  return currencyKeys.includes(key) && count(raw?.amount) != null ? { key, amount: raw.amount } : null;
}

function stats(values) {
  return Object.fromEntries(statKeys.map(key => [key, count(values?.[key])]));
}

// The browser gets only the choices valid at this point. Rebuild them just
// before a write. A changed price, squad, level or turn invalidates the choice.
function actionList(state, account, resources, turn) {
  const commands = new Map();
  const version = JSON.stringify([String(account), state.squad, state.bestKm, state.attempts?.used,
    resources, turn, state.heroes.map(h => [h.heroId, h.access, h.level, h.specId, h.unlockedTiers, h.selectedSkills])]);
  function action(kind, body, label, { cost = null, warning = "", blocked = "" } = {}) {
    if (cost && Object.hasOwn(resources, cost.key)) {
      const have = resources[cost.key];
      if (have == null) blocked = "Нет данных о запасе";
      else if (have < cost.amount) blocked = "Не хватает ресурсов";
    }
    const button = { label, cost, warning, blocked };
    if (!blocked) {
      button.id = createHash("sha256").update(version).update(JSON.stringify([kind, body, button])).digest("hex").slice(0, 32);
      commands.set(button.id, { kind, body, button });
    }
    return button;
  }
  return { commands, action };
}

function skillDescription(skill, fighter, step) {
  const values = skill.descriptionValues;
  const level = id(fighter?.level);
  const increments = id(step) && level ? Math.floor((level - 1) / step) : 0;
  const stats = fighter?.stats || fighter;
  return text(skill.description, 420).replace(/\{(\w+)\}/g, (_, key) => {
    const rule = values?.[key];
    let amount;
    if (rule?.type === "fixed") amount = rule.value;
    else if (rule?.type === "stat" && statKeys.includes(rule.stat) && count(stats?.[rule.stat]) != null
      && Number.isFinite(rule.base) && Number.isFinite(rule.perLevel)) {
      amount = Math.floor(stats[rule.stat] * (rule.base + increments * rule.perLevel));
    }
    if (!Number.isFinite(amount)) return "—";
    return rule.format === "percent" ? Number((amount * 100).toFixed(2)) + "%" : String(amount);
  }).replace(/\s+/g, " ");
}

function skillInfo(skill, fighter, step) {
  if (!skill) return null;
  return {
    id: skill.skillId, name: text(skill.name), description: skillDescription(skill, fighter, step),
    cooldown: count(skill.cooldown), stamina: count(skill.stamina),
    passive: skill.passive === true, target: skill.target,
  };
}

function specialties(hero, info, ctx) {
  const { config, specs, skills, action } = ctx;
  const heroId = hero.heroId;
  return list(info.specIds).map(specId => {
    const spec = specs.get(specId);
    if (!spec) return null;
    const selected = hero.specId === specId;
    const switchCost = hero.specId ? price({ currency: "soap", amount: config.specChangePriceSoap }) : null;
    const choose = hero.access === "owned" && !selected && !ctx.running && (!hero.specId || switchCost)
      ? action("specialize", { heroId, specId }, hero.specId ? "Сменить" : "Выбрать", {
        cost: switchCost, warning: hero.specId ? "Сменить специализацию бойца?" : "Выбрать специализацию бойца?",
      }) : null;
    const tiers = list(spec.tiers).map((tier, i, all) => {
      const tierId = id(tier.tierId);
      const unlocked = selected && list(hero.unlockedTiers).includes(tierId);
      const previous = all[i - 1]?.tierId;
      const required = count(tier.requiredHeroLevel);
      const cost = price({ resource: "stashes", amount: tier.priceStashes });
      const canChoose = unlocked && (!i || id(hero.selectedSkills?.[previous]));
      const reason = !selected ? "" : !unlocked && hero.level < required ? "Нужен уровень " + required
        : !unlocked && i && !list(hero.unlockedTiers).includes(previous) ? "Откройте предыдущий ряд"
        : unlocked && !canChoose ? "Выберите предыдущий навык" : "";
      const active = !ctx.running && tierId && hero.access === "owned" && selected;
      const unlock = active && !unlocked && cost && required != null && !reason
        ? action("unlock", { heroId, specId, tierId }, "Открыть", { cost }) : null;
      const choices = list(tier.skillIds).filter(skillId => skills.has(skillId)).map(skillId => {
        const current = hero.selectedSkills?.[tierId] === skillId;
        return { ...skillInfo(skills.get(skillId), hero, config.skillLevelStep), current,
          choose: active && canChoose && !current
            ? action("skill", { heroId, specId, tierId, skillId }, "Выбрать") : null };
      });
      return { required, cost, unlocked, unlock, reason, choices };
    });
    return { specId, name: text(spec.name), description: text(spec.description, 250), selected, choose, tiers };
  }).filter(Boolean);
}

function heroCard(hero, ctx) {
  const { heroes, types, ranks, squad, running, action, skills } = ctx;
  const heroId = id(hero.heroId);
  const info = heroes.get(heroId);
  if (!info) return null;
  const owned = hero.access === "owned";
  const name = text(info.name);
  const slot = squad.indexOf(heroId) + 1;
  const free = squad.indexOf(null) + 1;
  const available = !running && owned;
  const cost = price(info.price);
  const next = hero.nextLevel;
  const priceTraining = price({ resource: "savings", amount: next?.priceSavings });
  const train = available && priceTraining && id(hero.level) && next?.level === hero.level + 1
    ? action("train", { heroId, toLevel: next.level }, "Уровень " + next.level, { cost: priceTraining }) : null;
  const move = available && (slot || free)
    ? action("squad", { slot: slot || free, heroId: slot ? null : heroId }, slot ? "Убрать" : "В отряд") : null;
  return {
    heroId, name, owned, slot, level: id(hero.level), role: text(types.get(info.typeId)?.name),
    rank: text(ranks.get(info.rankId)?.name), requiredKm: count(info.requiredBestKm), stats: stats(hero.stats),
    next: next ? stats(next.stats) : null, move, train,
    hire: hero.access === "purchasable" && cost && !running ? action("recruit", { heroId }, "Нанять", {
      cost, warning: "Нанять бойца «" + name + "»?",
    }) : null,
    skills: [...list(hero.activeSkillIds), ...list(hero.passiveSkillIds)].map(n => skillInfo(skills.get(n), hero, ctx.config.skillLevelStep)).filter(Boolean),
    specs: specialties(hero, info, ctx),
  };
}

function member(row, ctx, battle = false) {
  const hero = !battle || row.side === "hero";
  const ref = battle ? row.refId : row.heroId;
  const info = (hero ? ctx.heroes : ctx.enemies).get(ref);
  return {
    id: battle ? count(row.id) : id(ref), name: text(info?.name) || (hero ? "Боец" : "Охранник"),
    hero, state: row.state, level: id(row.level), health: count(row.health), maxHealth: count(row.maxHealth),
    stamina: count(row.stamina), maxStamina: count(row.maxStamina),
  };
}

function battleView(battle, ctx, active) {
  const { action, skills } = ctx;
  const battleId = count(battle.battleId);
  const seq = count(battle.seq);
  const actorId = count(battle.actorId);
  const fighters = list(battle.fighters).map(row => member(row, ctx, true));
  const names = new Map();
  for (const f of fighters) {
    if (!names.has(f.name)) names.set(f.name, []);
    names.get(f.name).push(f);
  }
  for (const group of names.values()) {
    if (group.length > 1) group.forEach((f, index) => { f.name += " №" + (index + 1); });
  }
  const actor = actorId != null && list(battle.fighters).find(f => f.id === actorId);
  const turn = active && actor?.side === "hero" && actor.state === "alive"
    && battleId != null && seq != null && battle.result == null;
  const possible = [];
  if (turn) for (const skillId of list(actor.skillIds)) {
    const raw = skills.get(skillId);
    if (!raw || raw.passive !== false) continue;
    const skill = skillInfo(raw, actor, ctx.config.skillLevelStep);
    const cooldown = count(actor.cooldowns?.[skillId] ?? 0);
    const target = raw.target;
    let targets;
    if (target === "enemy") {
      const enemies = fighters.filter(f => !f.hero && f.state === "alive");
      const forced = enemies.find(f => f.id === actor.tauntedBy);
      targets = forced ? [forced] : enemies;
    } else if (target === "friend" || target === "deathFriend") {
      targets = fighters.filter(f => f.hero && f.state === (target === "friend" ? "alive" : "fallen"));
    } else if (["enemies", "friends", "self", "random"].includes(target)) targets = [null];
    else continue;
    targets = targets.filter(t => t === null || t.id != null);
    const blocked = cooldown == null || skill.stamina == null ? "Нет данных о навыке"
      : cooldown ? "Восстановление · " + cooldown + " ход."
      : skill.stamina > count(actor.stamina) ? "Мало выносливости"
      : !targets.length ? "Нет доступной цели" : "";
    const hits = blocked ? [] : targets.map(fighter => {
      const targetId = fighter?.id ?? null;
      const label = !fighter ? "Применить" : fighter.health == null || fighter.state === "fallen"
        ? fighter.name : fighter.name + " · " + fighter.health + " ОЗ";
      return { targetId, attack: action("hit", { battleId, seq, actorId, skillId, targetId }, label) };
    });
    possible.push({ ...skill, blocked, hits });
  }
  return { battleId, seq, actorId, fighters, round: count(battle.round), result: text(battle.result), possible };
}

function campBenefit(ctx) {
  const skill = ctx.skills.get(ctx.config.camp?.buff?.skillId);
  if (!skill) return "";
  const rules = indexed(ctx.config.effects, "effectId");
  const stats = indexed(ctx.config.stats, "statId");
  const effects = list(skill.effects).map(effect => {
    const rule = rules.get(effect.effectId);
    const name = text(stats.get(rule?.statId)?.name);
    if (!name || rule.type !== "stats" || rule.operation !== "percent" || rule.durationUnit !== "battle"
      || rule.hasChance || effect.hasChance || !id(effect.duration) || !Number.isFinite(effect.value) || effect.value <= 0) return null;
    return { name, duration: effect.duration, percent: Number((effect.value * 100).toFixed(2)) };
  });
  const first = effects[0];
  if (!first || effects.some(row => row?.duration !== first.duration || row.percent !== first.percent)) {
    return text(skill.description, 160);
  }
  const statNames = effects.map(row => row.name.toLowerCase()).join(" и ");
  const n = first.duration;
  const unit = n % 10 === 1 && n % 100 !== 11 ? "бой"
    : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "боя" : "боёв";
  return statNames + " +" + first.percent + "% на " + n + " " + unit;
}

function battleDrop(node, info) {
  const drops = [];
  if ((node.hasSetPart ?? info.hasSetPart) === true) drops.push("наколка");
  if ((node.hasClothing ?? info.hasClothing) === true) drops.push("вещь");
  return drops.length ? "За победу может выпасть " + drops.join(" или ") + "." : "";
}

function campActions(ctx, node, hero) {
  const { action, config, nodeSeq } = ctx;
  const heroId = hero.id;
  const hint = list(node.heroes).find(h => h.heroId === heroId);
  const actions = [];
  if (!hint || !heroId) return actions;
  function add(kind, label, amount, resource = "pills") {
    const cost = price({ resource, amount });
    if (cost && amount > 0) actions.push(action(kind, { nodeSeq, heroId }, label, { cost, warning: hero.name }));
  }
  if (hero.state === "alive") {
    if (hero.health != null && hero.health < hero.maxHealth) add("heal", "Лечить", hint.healPills);
    if (hero.stamina != null && hero.stamina < hero.maxStamina) add("stamina", "Восстановить силы", hint.staminaPills);
    if (hint.buffAvailable === true) add("buff", "Усилить", config.camp?.buff?.priceFood, "food");
  } else if (hero.state === "fallen" && hint.reviveAvailable === true) {
    add("revive", "Поднять", config.camp?.revive?.pricePills);
  }
  return actions;
}

function routeView(run, ctx, now) {
  const node = run.node || {};
  const { config, action, nodeSeq } = ctx;
  const info = list(config.nodes).find(n => n.nodeId === node.nodeId) || {};
  const type = node.type || info.type;
  // remainingSeconds is synchronized by the game. It avoids client clock
  // drift. Only fall back to a Unix timestamp when there is no countdown.
  const seconds = count(run.remainingSeconds);
  const end = count(run.expiresAt);
  const until = seconds != null ? now + 1000 * seconds : end == null ? null : end < 1e12 ? end * 1000 : end;
  const runSeq = count(run.runSeq);
  const active = runSeq != null && nodeSeq != null && (run.status ?? "active") === "active"
    && until > now && run.battle?.result !== "lose";
  const squad = list(run.squad).map(row => member(row, ctx));
  const battle = run.battle ? battleView(run.battle, ctx, active) : null;
  const actions = [];
  let title = "", detail = "";
  const claim = (label = "Бежать дальше") => actions.push(action("claim", { nodeSeq }, label));
  if (!active && battle?.result !== "lose") {
    title = run.status === "defeat" ? "Отряд пойман" : run.status === "timeout" || (until != null && until <= now)
      ? "Время истекло" : "Проверьте состояние побега";
  } else if (battle) {
    title = battle.result === "win" ? "Бой выигран" : battle.result === "lose" ? "Бой проигран" : "Бой";
    if (active && type === "battle") detail = battleDrop(node, info);
    if (active && battle.result === "win") claim("Забрать награду и продолжить");
  } else if (active) {
    switch (type) {
      case "mission": {
        title = text(info.name) || "Задание";
        detail = text(node.result ? node.result === "win" ? info.winText : info.loseText : info.description, 450);
        if (!node.result) actions.push(action("mission", { nodeSeq }, text(info.button) || "Выполнить"));
        claim(!node.result ? "Пропустить" : node.result === "lose" ? "В бой" : "Продолжить");
        break;
      }
      case "stash": {
        title = node.rare === true ? "Редкий схрон" : "Схрон";
        const cost = price(node.nextPrice);
        const free = node.opens === 0 && node.nextPrice?.amount === 0;
        if (cost || free) {
          actions.push(action("search", { nodeSeq }, node.opens ? "Искать ещё" : "Обыскать", { cost }));
        }
        detail = node.nextPrice == null ? "Схрон пуст" : !cost && !free
          ? "Цена неизвестна. Обновите схрон." : "Поисков — " + (count(node.opens) ?? 0);
        claim();
        break;
      }
      case "camp": {
        title = "Лагерь";
        for (const hero of squad) hero.actions = campActions(ctx, node, hero);
        const camp = config.camp;
        const hints = [];
        if (id(camp?.healPerPill) && id(camp?.staminaPerPill)) {
          hints.push("Одна таблетка восстанавливает до " + camp.healPerPill + " здоровья или " + camp.staminaPerPill + " выносливости.");
        }
        const buff = campBenefit(ctx);
        if (buff) hints.push("Усиление — " + buff + ".");
        detail = hints.join(" ");
        claim();
        break;
      }
      case "cross":
        title = "Развилка";
        for (const pathId of list(node.pathIds).filter(id)) {
          actions.push(action("route", { nodeSeq, pathId }, "Путь " + pathId));
        }
        break;
      case "boss": {
        const enemy = ctx.enemies.get(node.enemyId ?? info.enemyId);
        title = text(enemy?.name) || "Погоня";
        const alive = squad.filter(h => h.state === "alive" && h.id);
        actions.push(action("boss", { nodeSeq, choice: "fight" }, "Вступить в бой"));
        if (alive.length > 1) for (const hero of alive) {
          actions.push(action("boss", { nodeSeq, choice: "leave", heroId: hero.id }, "Оставить · " + hero.name, {
            warning: "Боец «" + hero.name + "» будет пойман. Остальные продолжат побег. Подтвердить?",
          }));
        }
        detail = alive.length > 1 ? "Можно оставить одного бойца, чтобы задержать погоню." : "Последнего бойца оставить нельзя.";
        break;
      }
      default:
        title = "Нужны свежие данные о маршруте";
    }
  }
  const early = active || (!["timeout", "defeat", "finished"].includes(run.status)
    && run.battle?.result !== "lose" && (until == null || until > now));
  return {
    runSeq, nodeSeq, km: count(run.km), type, title, detail, active, until, squad, actions, battle,
    hitCooldownMs: Math.max(500, count(config.run?.hitCooldownMs) || 500),
    finish: runSeq != null ? action("finish", { runSeq }, early ? "Завершить досрочно" : "Завершить побег", {
      warning: early ? "Закончить текущую попытку прямо сейчас?" : "",
    }) : null,
  };
}

function storeView(state, ctx) {
  const { config, action } = ctx;
  const packs = [];
  for (const resource of list(config.resources)) {
    const resourceId = id(resource.resourceId);
    if (!resourceId || !Object.hasOwn(ctx.resources, resource.key)) continue;
    for (const option of list(resource.packs)) {
      const packId = id(option.packId);
      const cost = price({ currency: "soap", amount: option.priceSoap });
      if (packId && cost && id(option.amount)) packs.push({
        resource: resource.key, amount: option.amount,
        buy: action("pack", { resourceId, packId }, "Купить", { cost }),
      });
    }
  }
  const rewards = [];
  const owned = {
    tattoo: new Set(Object.values(state.ownedTattoos || {}).flat()),
    clothing: new Set(list(state.ownedClothing)),
  };
  const sources = { chest: "Сундук", longday: "Сундук", krest: "Победа над Крестом", beglets: "Победа над Крестом" };
  for (const [key, set] of Object.entries(config.sets || {})) {
    for (const kind of ["tattoo", "clothing"]) {
      const ids = [...new Set(list(set?.[kind + "Ids"]).filter(id))];
      if (ids.length) rewards.push({
        name: text(set.setName), total: ids.length, have: ids.filter(n => owned[kind].has(n)).length,
        kind, source: Object.hasOwn(sources, key) ? sources[key] : "",
      });
    }
  }
  const chestId = id(config.chest?.chestId);
  const cost = price({ resource: "stashes", amount: config.chest?.priceStashes });
  return { packs, rewards,
    chest: cost && chestId ? action("chest", { chestId }, "Открыть сундук", { cost }) : null,
    savings: count(config.chest?.resources?.savings),
    possibleDrops: [...new Set([
      ...list(config.chest?.randomCurrencies), ...list(config.chest?.randomWeapons),
      ...(config.chest?.hasSetPart === true ? ["tattoos"] : []),
      ...(config.chest?.hasClothing === true ? ["clothing"] : []),
    ].filter(key => typeof key === "string" && /^[a-z][a-zA-Z0-9_]{0,34}$/.test(key)))],
  };
}

function buildPobegView(config, state, selfUserId, now = Date.now()) {
  if (!id(config?.run?.squadSize) || !Array.isArray(config.heroes) || !Array.isArray(state?.heroes)
    || !Array.isArray(state.squad) || typeof state.access?.available !== "boolean"
    || !Object.hasOwn(state, "run") || (state.run != null && typeof state.run !== "object")) {
    throw new Error("Игра вернула неполные данные побега. Обновите событие.");
  }
  const resources = Object.fromEntries(["stashes", "savings", "pills", "food"].map(key => [key, count(state.resources?.[key])]));
  const run = state.run;
  const turn = run && [run.runSeq, run.nodeSeq, run.node?.nodeId, run.node?.opens, run.node?.result, run.status,
    run.battle?.battleId, run.battle?.seq, run.battle?.actorId, run.battle?.result,
    list(run.squad).map(h => [h.heroId, h.state, h.health, h.stamina])];
  const { action, commands } = actionList(state, selfUserId, resources, turn);
  const ctx = {
    resources, config, action, running: !!run, squad: state.squad, nodeSeq: count(run?.nodeSeq),
    heroes: indexed(config.heroes, "heroId"), types: indexed(config.heroTypes, "typeId"),
    ranks: indexed(config.ranks, "rankId"), skills: indexed(config.skills, "skillId"),
    specs: indexed(config.specs, "specId"), enemies: indexed(config.enemies, "enemyId"),
  };
  const teamSize = config.run.squadSize;
  const heroes = state.heroes.map(hero => heroCard(hero, ctx)).filter(Boolean);
  const squad = state.squad.map(id);
  const complete = squad.length === teamSize && new Set(squad).size === teamSize
    && squad.every(n => heroes.some(h => h.owned && h.heroId === n));
  const next = price(state.attempts?.nextPrice);
  const access = state.access;
  const start = !run && complete && next && access.available && count(state.attempts?.used) != null
    ? action("start", {}, "Начать побег", { cost: next, warning: "Запустить таймер побега?" }) : null;
  const view = {
    selfUserId: String(selfUserId), checkedAt: now, teamSize, squad, heroes, resources,
    access: {
      available: access.available, reason: text(access.unavailableReason),
      authority: count(access.requiredAuthority) ?? count(config.access?.startMinAuthority),
      unlocked: count(access.escapeParts?.unlocked), required: count(access.escapeParts?.required),
    },
    bestKm: count(state.bestKm), attempts: count(state.attempts?.used), next,
    start, secondsPerStage: count(config.run.chunkDurationSeconds),
    prices: list(config.startPrices).map(row => ({ attempt: id(row?.attempt), cost: price(row?.price) }))
      .filter(row => row.attempt && row.cost),
    store: storeView(state, ctx),
    run: run ? routeView(run, ctx, now) : null,
  };
  return { view, commands };
}

module.exports = { buildPobegView };
