// Co-ordinates in the game's 702 x 3777 talent board, indexed by talent id.
// Levels, effects, names and unlocks always come from the current status.
function bindTalentTree() {
  const positions = [
    [165,120],[300,120],[428,120],[165,230],[300,230],[428,230],
    [200,360],[320,360],[450,360],[570,360],
    [170,500],[300,500],[430,500],[170,610],[300,610],[430,610],
    [205,815],[330,815],[330,915],[205,915],
    [200,1200],[385,1200],[570,1200],
    [200,1395],[320,1395],[320,1495],[200,1495],
    [200,1760],[335,1760],[235,2070],[195,2340],[320,2340],[320,2445],
    [205,2715],[335,2715],[164,2981],[268,2981],[371,2981],[268,3095],
    [195,3300],[320,3300],[320,3405],[195,3617],[320,3617],[320,3722],
  ];
  const sections = [
    [0,"Специализация в оружии"], [6,"Физические навыки"], [10,"Специализация в рукопашном бою"],
    [16,"Новый удар"], [20,"Суперталанты"], [23,"Увеличение урона"], [27,"Сила яда"],
    [29,"Физподготовка"], [30,"Оружейник"], [33,"Тактика"], [35,"Бывалый вояка"],
    [39,"Уважаемый боец"], [42,"Старожил"], [positions.length,"Другие таланты"],
  ];
  const dialog = $("#talent-dialog");
  const board = $("#talent-board");
  const choice = $("#talent-choice");
  const section = $("#talent-section");
  const branchList = $("#talent-branch");
  const reload = $("#talent-reload");
  const upgrade = $("#talent-upgrade");
  const close = $("#talent-close");
  const feedback = $("#talent-feedback");
  const account = () => String(state.auth?.auth?.selfUserId || "");
  const base = GAME_ASSET_BASE_URL + "/PrisonV3/talents/image/all/";
  board.style.backgroundImage = `url("${base}allTalantsBg.png")`;
  board.style.setProperty("--frame", `url("${base}ramTalant.png")`);
  board.style.setProperty("--super-frame", `url("${base}superTalantRam.png")`);
  let tree = null, selected = null, pending = false, stale = true, version = 0;
  const branch = id => sections.findLast(([first]) => first <= id);
  const current = () => tree?.talents.find(node => node.id === selected);
  const levelText = node => `${node.level}/${node.max}`;
  const effect = (node, level) => {
    if (!node.effect) return level ? "Открыт" : "Закрыт";
    const value = node.effect.step * level;
    return (value > 0 ? "+" : "") + (value || 0).toLocaleString("ru-RU", { maximumFractionDigits: 3 })
      + (node.effect.unit === "мин" ? " мин" : node.effect.unit);
  };

  function setControls() {
    const node = current();
    reload.disabled = pending;
    choice.disabled = section.disabled = pending || !tree;
    close.disabled = pending && !stale;
    upgrade.disabled = pending || stale || !node?.unlocked || node.level >= node.max || !tree.free;
    for (const button of branchList.querySelectorAll("button")) button.disabled = pending;
    upgrade.textContent = close.disabled ? "Вкладываем очко…" : node && node.level < node.max
      ? `Вложить 1 очко · ур. ${node.level + 1}` : node ? "Максимальный уровень" : "Вложить 1 очко";
    dialog.setAttribute("aria-busy", String(pending));
  }

  function selectNode(id, jump = false, message = "", applied = false) {
    selected = id;
    const node = current();
    if (!node) return;
    choice.value = id;
    section.value = branch(id)[0];
    const button = board.querySelector(`[data-node="${id}"]`);
    board.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
    button?.setAttribute("aria-pressed", "true");
    const maxed = node.level >= node.max;
    const siblings = tree.talents.filter(t => branch(t.id) === branch(id)).sort((a,b) => a.id - b.id);
    if (siblings.length > 1) {
      branchList.innerHTML = `<strong>${escapeHtml(branch(id)[1])}</strong>` + siblings.map(t => {
        const status = t.level >= t.max ? "max" : t.unlocked ? "open" : "locked";
        const stat = status === "locked" ? "Закрыт" : levelText(t);
        return `<button type="button" data-branch-node="${t.id}" aria-pressed="${t.id === id}" data-status="${status}">
          <span>${escapeHtml(t.name)}</span><b>${stat}</b>
        </button>`;
      }).join("");
    } else branchList.replaceChildren();
    const showLevel = Math.min(node.level + 1, node.max);
    const value = node.effect ? effect(node, showLevel).replace(/^[+-]/, "").replace("%", "") : "";
    const description = node.description.replace(/\{value\}\s*минут[ыа]?/g, "{value}").replaceAll("{value}", value);
    const reason = !tree.hasUnlocks ? "Доступность неизвестна. Обновите дерево."
      : maxed ? "" : !node.unlocked ? "Ветка ещё закрыта в игре." : !tree.free ? "Нет свободных очков." : "";
    $("#talent-info").innerHTML = `<div class="talent-node-title"><h3>${escapeHtml(node.name)}</h3><span>${levelText(node)}</span></div>
      <p>${escapeHtml(description)}</p>
      <div class="talent-effects">
        <div>Сейчас<strong>${effect(node, node.level)}</strong></div>
        ${maxed ? "" : `<div>После улучшения<strong>${effect(node, showLevel)}</strong></div>`}
      </div>`;
    feedback.textContent = message || (stale ? "Обновите дерево перед вложением очков." : reason);
    feedback.classList.toggle("is-success", applied && !stale);
    setControls();
    // Information below the board changes its visible height on phones.
    if (jump && button) {
      const area = $("#talent-scroll");
      area.scrollTop = Math.max(0, button.offsetTop - Math.min(area.clientHeight * .42, board.clientWidth * .19));
    }
  }

  function draw(data, message = "", applied = false) {
    if (!data || !account() || String(data.selfUserId) !== account()) {
      throw new Error("Аккаунт изменился. Откройте таланты заново.");
    }
    tree = data;
    stale = false;
    const remaining = Math.max(0, tree.requiredDamage - tree.currentDamage);
    if (tree.currentDamage != null && tree.requiredDamage != null) {
      renderBossTalents({
        currentDamage: tree.currentDamage, requiredDamage: tree.requiredDamage, remainingDamage: remaining,
        spentPoints: tree.spent, unspentPoints: tree.free, nextPoint: tree.spent + tree.free + 1,
        progressPercent: tree.requiredDamage ? Math.min(100, tree.currentDamage / tree.requiredDamage * 100) : 0, isMax: tree.isMax,
      });
    }
    $("#talent-free").textContent = "Свободно " + formatNumber(tree.free);
    $("#talent-spent").textContent = "Вложено " + formatNumber(tree.spent);
    $("#talent-progress").textContent = tree.isMax ? "Все очки получены" : tree.requiredDamage == null || tree.currentDamage == null
      ? "" : `До очка ещё ${formatNumber(Math.max(0, tree.requiredDamage - tree.currentDamage))} урона`;
    const sorted = [...tree.talents].sort((a,b) => a.id - b.id);
    section.replaceChildren(...sections.filter(([id]) => sorted.some(n => branch(n.id)[0] === id))
      .map(([id,name]) => new Option(name, id)));
    choice.replaceChildren(...sorted.map(n => new Option(`${n.name} · ${levelText(n)}${n.unlocked || n.level >= n.max ? "" : " · закрыт"}`, n.id)));
    const extras = [];
    board.replaceChildren(...sorted.flatMap(n => {
      const point = positions[n.id];
      const b = document.createElement("button");
      b.type = "button";
      b.className = "talent-node";
      b.dataset.node = n.id;
      b.dataset.status = n.level >= n.max ? "max" : n.unlocked ? "open" : "locked";
      b.title = `${n.name} · ${levelText(n)}${b.dataset.status === "locked" ? " · закрыт" : ""}`;
      b.setAttribute("aria-label", b.title);
      b.setAttribute("aria-pressed", "false");
      if (!point) {
        b.textContent = b.title;
        extras.push(b);
        return [];
      }
      b.style.left = (point[0] - 39) / 702 * 100 + "%";
      b.style.top = point[1] / 3777 * 100 + "%";
      if (n.id >= 20 && n.id <= 22) b.classList.add("talent-super");
      const icon = document.createElement("img");
      icon.alt = "";
      icon.addEventListener("error", () => icon.replaceWith(n.name.slice(0, 3)), { once: true });
      if (n.icon) icon.src = n.icon;
      const label = document.createElement("span");
      label.textContent = levelText(n);
      b.append(n.icon ? icon : n.name.slice(0, 3), label);
      return [b];
    }));
    const extra = document.createElement("div");
    extra.className = "talent-extras";
    extra.append(...extras);
    board.append(extra);
    const initial = current() || sorted.find(n => n.unlocked && n.level < n.max) || sorted[0];
    selectNode(initial.id, true, message, applied);
  }

  async function loadTree() {
    if (pending) return;
    const request = ++version;
    pending = stale = true;
    feedback.classList.remove("is-success");
    feedback.textContent = "Загружаем уровни…";
    setControls();
    try {
      const data = await apiRequest("GET", "/api/talents/tree");
      if (request === version) draw(data);
    } catch (error) {
      if (request === version) feedback.textContent = error.message;
    } finally {
      if (request === version) { pending = false; setControls(); }
    }
  }

  async function invest() {
    const node = current();
    if (upgrade.disabled || pending || !node || tree.selfUserId !== account()) return;
    const request = ++version;
    pending = true;
    feedback.classList.remove("is-success");
    feedback.textContent = "Проверяем уровень и свободные очки…";
    setControls();
    try {
      const result = await apiRequest("POST", "/api/talents/upgrade", {
        talentId: node.id, expectedLevel: node.level, expectedAccountId: tree.selfUserId, dryRun: false,
      }, { timeoutMs: 65_000 });
      if (request !== version) return;
      draw(result.tree, result.applied ? `Очко вложено. Уровень ${node.level + 1}.` : result.message, result.applied === true);
      if (result.applied) {
        void handleEconomyRefresh();
        void handleBossDashboard({ silent: true, showStatus: false, fast: true });
      }
    } catch (error) {
      if (request !== version) return;
      stale = true;
      feedback.textContent = error.message;
    } finally {
      if (request === version) { pending = false; setControls(); }
    }
  }

  document.addEventListener("click", event => {
    if (!event.target.closest("[data-open-talents]") || dialog.open) return;
    dialog.showModal();
    void loadTree();
  });
  board.addEventListener("click", event => {
    const btn = event.target.closest("[data-node]");
    if (btn && !pending) selectNode(Number(btn.dataset.node));
  });
  branchList.addEventListener("click", event => {
    const btn = event.target.closest("[data-branch-node]");
    if (!btn || pending) return;
    selectNode(Number(btn.dataset.branchNode), true);
    branchList.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
  });
  choice.addEventListener("change", () => selectNode(Number(choice.value), true));
  section.addEventListener("change", () => {
    const first = [...tree.talents].sort((a,b) => a.id - b.id).find(n => branch(n.id)[0] === Number(section.value));
    if (first) selectNode(first.id, true);
  });
  upgrade.addEventListener("click", invest);
  reload.addEventListener("click", loadTree);
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", e => { if (pending && !stale) e.preventDefault(); });
  dialog.addEventListener("close", () => {
    version++;
    pending = false;
    tree = selected = null;
    [choice, section, board, branchList, $("#talent-progress"), $("#talent-info"), $("#talent-free"), $("#talent-spent"), feedback]
      .forEach(element => element.replaceChildren());
  });
}
