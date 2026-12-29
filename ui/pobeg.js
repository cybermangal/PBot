"use strict";

const Pobeg = (() => {
  const endpoint = "/api/events/pobeg";
  const labels = {
    stashes: "Тайники", savings: "Заначки", pills: "Таблетки", food: "Еда",
    cigarettes: "Папиросы", soap: "Мыло", sugar: "Сахар", clothing: "Вещи", tattoos: "Наколки",
  };
  const names = { attack: "Атака", defense: "Защита", health: "Здоровье", stamina: "Выносливость", speed: "Резкость", crit: "Крит" };
  let view, plan, top, auto, timer;
  let generation = 0, pending = false, stale = false, skills = true;
  let tab = "route";
  const choices = new Map();
  const number = n => Number.isFinite(n) ? formatNumber(n) : "—";
  const esc = value => escapeHtml(String(value ?? ""));
  const me = () => String(state.activeStorageAccountId || "");
  const visible = () => !document.hidden && $("#pobeg").open && $(".tab-button.is-active")?.dataset.tab === "misc"
    && state.activeMiscSection === "events";
  const mine = data => data && String(data.selfUserId) === me();
  const costText = cost => cost?.amount > 0 ? (labels[cost.key] || cost.key) + " × " + number(cost.amount) : "Бесплатно";
  const label = (title, value) => `<span><small>${esc(title)}</small><strong>${esc(value)}</strong></span>`;
  const local = (key, caption, primary = false) => `<button type="button" class="${primary ? "action-button" : "text-button"}" data-pb="${esc(key)}">${esc(caption)}</button>`;

  function action(cmd, primary = false, name = "") {
    if (!cmd) return "";
    if (cmd.id) choices.set(cmd.id, cmd);
    const caption = name || cmd.label;
    const cost = cmd.cost ? " · " + costText(cmd.cost) : "";
    const hint = cmd.blocked || cmd.warning || "";
    return `<button type="button" data-choice="${cmd.id || ""}" class="${primary ? "action-button" : "text-button"}"
      ${cmd.id && !stale ? "" : "disabled"} title="${esc(hint)}">${esc(caption + cost)}</button>`;
  }

  function bag() {
    return `<div class="pb-bag">${Object.entries(view.resources).map(([key, n]) => label(labels[key], number(n))).join("")}</div>`;
  }

  function planTable() {
    if (!plan) return "";
    if (plan.done) return `<p>Вещи уже собраны. Обновите побег, чтобы проверить доступ.</p>`;
    if (plan.price) return `<p>Все детали на месте.</p>${local("assemble", "Собрать за 1 папиросу", true)}`;
    return `<section class="pb-plan">
      <div class="pb-head"><h3>Ночные ходки</h3><span>${plan.runs == null ? "Часть зон недоступна" : "Осталось " + number(plan.runs)}
      ${plan.energy != null ? " · около " + number(plan.energy) + " энергии" : ""}</span></div>
      <p>Переход заполнит форму тюрьмы. Добавить ходки в очередь можно после проверки.</p>
      ${plan.zones.map(zone => `<div class="pb-zone">
        <strong>${esc(zone.name)}</strong><span>${number(zone.completed)} / ${number(zone.required)}</span>
        <span>${zone.energy == null ? "" : "≈ " + number(zone.energy) + " энергии"}</span>
        ${zone.unlocked && zone.left > 0
          ? objectiveButton({ tab: "prison", mode: "prison", id: zone.prisonId, isDay: false, runs: zone.left, label: "Осталось " + number(zone.left) })
          : `<span>${zone.unlocked ? zone.left === 0 ? "Проверьте деталь" : "Нет данных" : "Закрыта"}</span>`}
      </div>`).join("")}</section>`;
  }

  function base() {
    const { access, squad, heroes, teamSize, start, next } = view;
    const missing = !access.available && (access.reason === "escape_parts_required"
      || access.unlocked != null && access.required != null && access.unlocked < access.required);
    const count = squad.filter(Boolean).length;
    const slots = squad.map((id, i) => {
      const fighter = heroes.find(h => h.heroId === id);
      return `<div class="pb-member"><b>${i + 1}</b>
        ${fighter ? `<span><strong>${esc(fighter.name)}</strong><small>${esc(fighter.role)} · ур. ${number(fighter.level)}</small></span>${action(fighter.move)}`
          : `<span>Свободное место</span>`}
      </div>`;
    }).join("");
    const reserve = heroes.filter(h => h.owned && !h.slot && h.move);
    const title = access.available ? (count < teamSize ? "Соберите отряд" : "Отряд готов")
      : missing ? "Соберите вещи для побега" : access.reason === "authority_too_low" ? "Не хватает авторитета" : "Старт закрыт";
    const text = missing ? (access.unlocked === access.required && access.required
      ? "Все детали на месте. Проверьте комплект и соберите его за одну папиросу."
      : "Детали дают за ночные ходки. Когда будут все, соберите комплект за одну папиросу.")
      : access.available ? "Задача отряда — уйти как можно дальше до оцепления. Следите за временем и здоровьем бойцов."
      : "Для старта нужны все детали и достаточный авторитет.";
    const later = view.prices.filter(p => view.attempts != null && p.attempt > view.attempts + 1);
    return `<div class="pb-prep">
      <section class="pb-intro">
        <h3>${esc(title)}</h3>
        ${missing && access.required ? `<div class="pb-progress"><progress value="${access.unlocked || 0}" max="${access.required}"></progress>
          <strong>${number(access.unlocked)} / ${number(access.required)}</strong></div>` : ""}
        <p>${esc(text)}</p>
        <p>${access.authority ? "Авторитет от " + number(access.authority) + " · " : ""}Следующая попытка — ${next ? esc(costText(next)) : "цена неизвестна"}.</p>
        <div class="pb-buttons">
          ${missing ? local("plan", plan ? "Проверить заново" : "Проверить ходки", true) : ""}
          ${action(start, true)}
        </div>
        ${later.length ? `<details data-pb-fold="prices"><summary>Цены следующих попыток</summary>
          <div class="pb-prices">${later.map(row => label("№" + row.attempt, costText(row.cost))).join("")}</div></details>` : ""}
      </section>
      <section class="pb-team">
        <div class="pb-head"><h3>Отряд · ${count} из ${teamSize}</h3>${local("heroes", "Все бойцы")}</div>
        ${slots}
        ${reserve.length ? `<div class="pb-buttons">${reserve.slice(0, 3).map(h => action(h.move, false, "+ " + h.name)).join("")}</div>` : ""}
      </section>
    </div>${planTable()}
    <details class="pb-help"><summary>Как проходит побег</summary>
      <p>Выберите ${number(teamSize)} бойцов. Время на участок — ${number(view.secondsPerStage == null ? null : view.secondsPerStage / 60)} мин. Цена следующего старта меняется с каждой попыткой, её показывает игра.</p>
      <p>В схронах ищите ресурсы, в лагере лечите бойцов и восстанавливайте выносливость. Задания можно пропустить. На развилке выберите путь. При погоне можно вступить в бой или оставить одного бойца.</p>
      <p>Заначки идут на уровни, тайники — на бойцов, таланты и ящики. Автобой заканчивается после текущего боя.</p>
    </details>`;
  }

  function skillLine(s) {
    const stats = [s.passive ? "Пассивный" : s.stamina != null ? "Силы × " + number(s.stamina) : "",
      s.cooldown ? "Восстановление · " + number(s.cooldown) + " ход." : ""].filter(Boolean);
    return `<div class="pb-ability"><b>${esc(s.name)}</b> <small>${stats.join(" · ")}</small>
      ${s.description ? `<p>${esc(s.description)}</p>` : ""}</div>`;
  }

  function specTree(spec) {
    return `<details class="pb-spec" data-pb-fold="spec-${spec.specId}" ${spec.selected ? "open" : ""}>
      <summary>${esc(spec.name)}${spec.selected ? " · выбрано" : ""}</summary>
      <p>${esc(spec.description)} ${action(spec.choose)}</p>
      ${spec.tiers.map(tier => `<div class="pb-tier"><div><b>Ур. ${number(tier.required)}</b>
        <small>${esc(tier.reason || (tier.unlocked ? "Открыто" : tier.cost ? costText(tier.cost) : ""))}</small>
        ${action(tier.unlock)}</div>
        <div class="pb-options">${tier.choices.map(skill => `<div class="${skill.current ? "pb-chosen" : ""}">
          ${skillLine(skill)}${skill.current ? '<b class="pb-accent">✓ Выбрано</b>' : action(skill.choose, false, "Выбрать")}
        </div>`).join("")}</div></div>`).join("")}
    </details>`;
  }

  function heroRow(h) {
    const meta = h.slot ? "В отряде · место " + h.slot : h.owned ? h.rank
      : h.requiredKm ? "Нужен рекорд " + number(h.requiredKm) + " км" : h.rank;
    return `<article class="pb-hero">
      <div class="pb-head">
        <h4>${esc(h.name)} <small>${esc(h.role)} · ур. ${number(h.level)}</small></h4>
        <span class="${h.slot ? "pb-accent" : ""}">${esc(meta)}</span>
      </div>
      <div class="pb-stats">${["attack", "defense", "health", "stamina"].map(k => label(names[k], number(h.stats[k]))).join("")}</div>
      <div class="pb-buttons">${action(h.move, !h.slot)}${action(h.train)}${action(h.hire)}</div>
      <details data-pb-fold="hero-${h.heroId}">
        <summary>Навыки${h.specs.length ? " и таланты" : ""}</summary>
        ${h.skills.map(skillLine).join("")}
        <p>Резкость ${number(h.stats.speed)} · Крит ${number(h.stats.crit)}</p>
        ${h.next && h.owned ? `<p>Следующий уровень · ${Object.keys(names).filter(k => h.next[k] > h.stats[k])
          .map(k => names[k] + " +" + number(h.next[k] - h.stats[k])).join(" · ") || "без изменений"}</p>` : ""}
        ${h.specs.map(specTree).join("")}
      </details>
    </article>`;
  }

  function heroes() {
    const mine = view.heroes.filter(h => h.owned);
    const others = view.heroes.filter(h => !h.owned);
    return `${bag()}<h3>Мои бойцы · ${mine.length}</h3>
      ${view.run ? "<p>Состав отряда можно изменить после побега.</p>" : ""}
      <div class="pb-grid">${mine.map(heroRow).join("")}</div>
      ${others.length ? `<details class="pb-help" data-pb-fold="recruit"><summary>Найм и открытие бойцов · ${others.length}</summary>
        <div class="pb-grid">${others.map(heroRow).join("")}</div></details>` : ""}`;
  }

  function rewardName(key) {
    for (const names of [labels, CURRENCY_LABELS, BOSS_WEAPON_LABELS]) {
      if (Object.hasOwn(names, key)) return names[key];
    }
    return key;
  }

  function shop() {
    const store = view.store;
    const groups = [...new Set(store.packs.map(p => p.resource))];
    const drops = (store.possibleDrops || []).map(key => rewardName(key).toLowerCase());
    return `${bag()}<div class="pb-head"><h3>Сундук за тайники</h3>${action(store.chest, true)}</div>
      <p>${store.savings ? "Заначки × " + number(store.savings) + ". " : ""}${drops.length ? "Могут выпасть " + esc(drops.join(", ")) + ". " : ""}Открывается по одному сундуку.</p>
      <h3>Ресурсы за мыло</h3>
      <div class="pb-grid">${groups.map(k => `<section class="pb-hero">
        <h4>${esc(labels[k])}</h4>
        ${store.packs.filter(p => p.resource === k).map(p =>
          `<div class="pb-head pb-offer"><b>+${number(p.amount)}</b>${action(p.buy)}</div>`).join("")}
      </section>`).join("")}</div>
      <h3>Комплекты побега</h3>
      ${store.rewards.map(r => `<div class="pb-head pb-offer"><span>${esc(r.name)} · ${r.kind === "clothing" ? "вещи" : "наколки"}
        ${r.source ? `<small class="pb-origin">${esc(r.source)}</small>` : ""}</span><b>${number(r.have)} / ${number(r.total)}</b></div>`).join("")}`;
  }

  function ranking() {
    if (!top) return local("top", "Загрузить рекорды");
    return `<div class="pb-head"><h3>Самые дальние побеги</h3><span>Ваш рекорд · ${number(top.self.km)} км · ${top.self.place ? "место " + number(top.self.place) : "Вне рейтинга"}</span></div>
      <div class="pb-ranking">${top.rows.map(r => `<div class="pb-head pb-offer ${r.mine ? "pb-accent" : ""}">
        <b>${number(r.place)}</b><span translate="no">${esc(r.name || "Игрок")}</span><strong>${number(r.km)} км</strong>
      </div>`).join("") || "<p>В рейтинге пока нет игроков.</p>"}</div>`;
  }

  function fighter(h, current) {
    const status = { left: "Оставлен", fallen: "Выбыл" }[h.state];
    return `<div class="pb-fighter ${current ? "is-actor" : ""}">
      <div class="pb-head"><b>${current ? "▶ " : ""}${esc(h.name)}</b><span>${status || "Ур. " + number(h.level)}</span></div>
      ${!status ? `<div class="pb-bar"><span>Здоровье</span><progress max="${h.maxHealth || 1}" value="${h.health || 0}"></progress>
      <span>${number(h.health)} / ${number(h.maxHealth)}</span></div>
      <div class="pb-bar"><span>Силы</span><progress max="${h.maxStamina || 1}" value="${h.stamina || 0}"></progress>
      <span>${number(h.stamina)} / ${number(h.maxStamina)}</span></div>` : ""}
      ${h.actions?.length ? `<div class="pb-buttons">${h.actions.map(cmd => action(cmd)).join("")}</div>` : ""}
    </div>`;
  }

  function fight(b, active) {
    const side = hero => b.fighters.filter(f => f.hero === hero).map(f => fighter(f, f.id === b.actorId)).join("");
    const controls = !b.result && b.possible.some(s => s.hits.length)
      ? `<div class="pb-buttons">
        ${local(auto ? "stop" : "auto", auto ? "Остановить" : "Автобой до конца боя", true)}
        <label class="toggle"><input id="pobeg-skills" type="checkbox" ${skills ? "checked" : ""}> Использовать навыки</label>
      </div>` : "";
    return `<div class="pb-head"><h4>Раунд ${number(b.round)}</h4>${controls}</div>
      <div class="pb-sides"><div>${side(true)}</div><div>${side(false)}</div></div>
      ${auto ? "<p>Автобой включён. После победы отряд дождётся вашего решения.</p>" :
        b.possible.map(s => `<div class="pb-head pb-offer">${skillLine(s)}
          <div class="pb-buttons">${s.blocked ? esc(s.blocked) : s.hits.map(hit => action(hit.attack)).join("")}</div></div>`).join("")}
      ${active && !b.result && !b.possible.length ? "<p>Нет доступного хода. Обновите бой.</p>" : ""}`;
  }

  function route(r) {
    return `<div class="pb-head"><h3>${number(r.km)} км · ${esc(r.title)}</h3>
      <span class="pb-clock">До оцепления · <b data-pb-clock></b></span></div>
      ${r.detail ? "<p>" + esc(r.detail) + "</p>" : ""}
      ${r.battle ? fight(r.battle, r.active) : `${bag()}<div class="pb-grid">${r.squad.map(h => fighter(h, false)).join("")}</div>`}
      <div class="pb-head pb-end"><div class="pb-buttons">${r.actions.map((cmd, i) => action(cmd, i === 0)).join("")}</div>
        ${auto ? "" : action(r.finish, !r.active)}</div>`;
  }

  function status(message = "", error = false) {
    const target = $("#pobeg-status");
    target.hidden = !message;
    target.classList.toggle("is-error", error);
    target.textContent = message;
  }

  function busy(value) {
    pending = value;
    $("#pobeg-refresh").disabled = value || !!auto;
    $("#pobeg-body").setAttribute("aria-busy", String(value));
    for (const button of $("#pobeg").querySelectorAll("[data-choice],[data-pb],[data-pb-tab],[data-objective-link]")) {
      if (button.dataset.pb === "stop") continue;
      button.disabled = value || (button.hasAttribute("data-choice") && (!button.dataset.choice || stale))
        || (stale && ["assemble", "auto"].includes(button.dataset.pb));
    }
  }

  function currentBattle() {
    const b = view?.run?.battle;
    if (!b || b.result || b.battleId == null || !view.run.active || view.run.until <= Date.now()) return null;
    return [view.selfUserId, view.run.runSeq, view.run.nodeSeq, b.battleId].join("/");
  }

  function stop() {
    clearTimeout(timer);
    timer = null;
    auto = null;
  }

  function tick() {
    const r = view?.run;
    if (!r) return;
    const left = Math.max(0, Math.ceil((r.until - Date.now()) / 1000));
    const time = r.until == null ? "—" : Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0");
    for (const el of $("#pobeg").querySelectorAll("[data-pb-clock]")) el.textContent = time;
    if (auto && (auto !== currentBattle() || !visible() || tab !== "route")) {
      stop();
      render();
    }
    if (r.active && !left && !pending && !stale) {
      stale = true;
      status("Время истекло. Обновите побег, чтобы проверить результат.");
      busy(false);
    }
  }

  function render() {
    const body = $("#pobeg-body");
    const phase = $("#pobeg-phase");
    const brief = $("#pobeg-brief");
    const folds = new Set([...body.querySelectorAll("details[open]")].map(d => d.dataset.pbFold));
    choices.clear();
    $("#pobeg-nav").hidden = !view || !!view.inactive;
    if (!view || view.inactive) {
      phase.textContent = view?.inactive ? "недоступен" : "нет данных";
      brief.replaceChildren();
      body.replaceChildren();
      return;
    }
    for (const b of $("#pobeg-nav").querySelectorAll("[data-pb-tab]")) b.setAttribute("aria-pressed", String(b.dataset.pbTab === tab));
    const r = view.run;
    phase.textContent = r ? r.active ? "в пути" : "итоги" : view.start ? "готов" : "подготовка";
    brief.innerHTML = label("Отряд", view.squad.filter(Boolean).length + " / " + view.teamSize)
      + (r ? label("Дистанция", number(r.km) + " км") : view.access.required != null
        ? label("Детали", number(view.access.unlocked) + " / " + number(view.access.required))
        : label("Доступ", view.access.available ? "Открыт" : "Закрыт"))
      + label("Рекорд", number(view.bestKm) + " км")
      + (r ? '<span><small>До оцепления</small><strong data-pb-clock></strong></span>'
        : label("Попытка " + (view.attempts != null ? "№" + (view.attempts + 1) : ""), view.next ? costText(view.next) : "—"));
    body.innerHTML = tab === "heroes" ? heroes() : tab === "store" ? shop() : tab === "top" ? ranking()
      : r ? route(r) : base();
    for (const fold of body.querySelectorAll("[data-pb-fold]")) if (folds.has(fold.dataset.pbFold)) fold.open = true;
    tick();
    busy(pending);
  }

  function reset() {
    generation++;
    stop();
    view = plan = top = null;
    tab = "route";
    stale = false;
    skills = true;
    status();
    render();
    busy(false);
  }

  async function load(section = "", force = false) {
    if (pending) return null;
    stop();
    const version = ++generation;
    busy(true);
    status(section === "plan" ? "Проверяю недостающие детали и ночные ходки…" : "Обновляю данные…");
    try {
      const result = await apiRequest("GET", endpoint + (section ? "?section=" + section : force ? "?refresh=true" : ""));
      if (version !== generation || !mine(result)) return null;
      if (section === "plan") plan = result;
      else if (section === "top") top = result;
      else {
        const first = !view;
        view = result;
        stale = false;
        plan = top = null;
        if (first && view.inactive) $("#pobeg").open = false;
        if (view.run) $("#pobeg").open = true;
      }
      if (stale) status("Обновите побег перед следующим действием.", true);
      else status();
      render();
      return result;
    } catch (error) {
      if (version !== generation) return null;
      if (section === "plan") plan = null;
      else if (section === "top") top = null;
      else stale = true;
      render();
      status(error.message || "Не удалось обновить побег.", true);
      return null;
    } finally {
      if (version === generation) busy(false);
    }
  }

  async function refresh(force = false) {
    if (auto && !force) return view;
    const checkPlan = force && !!plan && tab === "route";
    const result = await load("", force);
    if (result && !result.inactive && tab === "top") await load("top");
    if (checkPlan && result && !result.inactive && !result.run && !result.access.available) await load("plan");
    return result;
  }

  function rewardMessage(result) {
    const pieces = result.items?.map(i => rewardName(i.key)
      + " +" + number(i.amount)) || [];
    if (result.km != null) pieces.unshift((result.record ? "Новый рекорд" : "Пройдено") + " · " + number(result.km) + " км");
    return result.warning || pieces.join(" · ") || "";
  }

  async function submit(choice, automatic = false) {
    if (pending || stale || !mine(view) || (automatic && (!visible() || auto !== currentBattle()))) return;
    const cmd = choices.get(choice);
    const assembly = choice === "assemble" && plan?.price;
    if (!cmd && !assembly) return;
    const cost = cmd?.cost;
    const warning = assembly ? "Собрать комплект за 1 папиросу?"
      : [cmd.warning, cost?.amount ? cmd.label + " · " + costText(cost) : ""].filter(Boolean).join("\n");
    if (warning && (automatic || !window.confirm(warning))) return;
    const version = ++generation;
    const account = me();
    busy(true);
    status(automatic ? "" : "Проверяю действие…");
    try {
      const result = await apiRequest("POST", assembly ? "/api/prison/parts/assemble" : endpoint + "/action", assembly
        ? { expectedAccountId: account, dryRun: false, kind: "escape", expectedCost: plan.price.amount,
          expectedCurrency: plan.price.currency, expectedCount: plan.unlocked }
        : { expectedAccountId: account, dryRun: false, choice });
      if (version !== generation || account !== me()) return;
      if (assembly) {
        plan = null;
        busy(false);
        void handleEconomyRefresh().catch(() => {});
        await refresh(true);
        return;
      }
      if (!mine(result) || !result.applied) throw new Error("Проверьте состояние побега.");
      if (mine(result.view)) {
        const live = result.view;
        if (!!view.run !== !!live.run) {
          plan = top = null;
          tab = "route";
        }
        view = live;
      } else {
        stale = true;
        stop();
      }
      if (auto && auto !== currentBattle()) stop();
      status(rewardMessage(result), stale);
      if (["cigarettes", "sugar", "soap"].includes(cost?.key) || result.items?.length) {
        void handleEconomyRefresh().catch(() => {});
      }
    } catch (error) {
      if (version !== generation) return;
      stop();
      stale = true;
      status(error.message || "Проверьте результат в игре перед повтором.", true);
    } finally {
      if (version === generation) {
        busy(false);
        render();
        if (auto) timer = setTimeout(autoHit, view.run.hitCooldownMs + 50);
      }
    }
  }

  function nextHit(battle, useSkills) {
    const ready = battle.possible.filter(skill => skill.hits.length && !skill.blocked);
    const fighter = hit => battle.fighters.find(f => f.id === hit.targetId);
    const first = s => [...s.hits].sort((a, b) => {
      const value = h => {
        const f = fighter(h);
        return f ? f.health / (s.target === "friend" ? f.maxHealth || 1 : 1) : 0;
      };
      return value(a) - value(b);
    })[0];
    const basic = ready.find(s => s.stamina === 0 && s.target === "enemy");
    if (useSkills) {
      const skill = ready.find(s => s.target === "deathFriend") || ready.find(s => {
        const ally = s.target === "friend" && fighter(first(s));
        return ally && ally.health < ally.maxHealth * 0.6;
      }) || ready.find(s => s !== basic && s.target !== "friend" && s.target !== "deathFriend");
      if (skill) return first(skill).attack;
    }
    return basic ? first(basic).attack : null;
  }

  function autoHit() {
    if (!pending && !stale && visible() && auto && auto === currentBattle() && tab === "route") {
      const cmd = nextHit(view.run.battle, skills);
      if (cmd?.id && !cmd.cost && !cmd.warning) {
        choices.set(cmd.id, cmd);
        void submit(cmd.id, true);
        return;
      }
    }
    stop();
    render();
  }

  function bind() {
    $("#pobeg-refresh").addEventListener("click", () => void refresh(true));
    $("#pobeg").addEventListener("toggle", () => {
      if (!$("#pobeg").open && auto) { stop(); render(); }
    });
    $("#pobeg-body").addEventListener("change", event => {
      if (event.target.id === "pobeg-skills") skills = event.target.checked;
    });
    $("#pobeg").addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button || button.disabled) return;
      const key = button.dataset.pb;
      if (key === "stop") { stop(); render(); return; }
      if (!mine(view) || pending) return;
      if (button.dataset.pbTab || key === "heroes") {
        stop();
        tab = button.dataset.pbTab || "heroes";
        if (!stale) status();
        render();
        if (tab === "top" && !top) void load("top");
      } else if (key === "plan" || key === "top") void load(key);
      else if (key === "auto" && !stale && currentBattle()) {
        auto = currentBattle();
        render();
        autoHit();
      } else if (key === "assemble" || button.dataset.choice) void submit(key || button.dataset.choice);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && auto) { stop(); render(); }
    });
    setInterval(() => { if (view?.run && (!document.hidden || auto)) tick(); }, 500);
  }

  function focus() {
    const panel = $("#pobeg");
    panel.open = true;
    if (view && !view.inactive && !pending && !auto) {
      tab = view.run ? "route" : "store";
      render();
    }
    panel.scrollIntoView({ block: "start" });
  }

  return { bind, refresh, reset, nextHit, focus };
})();

if (typeof module !== "undefined" && module.exports) module.exports = Pobeg;
