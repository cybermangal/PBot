// Only choose a destination. Claiming, spending and queueing stay in their own forms.
const ObjectiveTools = (() => {
  const links = {
    SpitSoup: ["friends", "Харкнуть", "Harknut"],
    AddYeast: ["friends", "Подкинуть дрожжи", "TossDroj"],
    BicepsTrain: ["friends", "К бицухе", "UpgradeBiceps"],
    StressVictim: ["friends", "К наезду", "Fight"],
    UseHomieHeat: ["friends", "К подогреву", "heat"],
    SendStash: ["misc", "К нычкам", "stashes"],
    SendStashToPlayer: ["misc", "К нычкам", "stashes"],
    CollectProfit: ["prison", "К прибыли", "profit"],
    PrisonRun: ["prison", "К тюрьме", "prison"],
    PrisonEarnAuthority: ["prison", "К тюрьме", "prison"],
    MasterSession: ["prison", "К мастеру", "master"],
    MasterEarnIntellect: ["prison", "К мастеру", "master"],
    KillBoss: ["bosses", "Выбрать босса", "boss"],
    ScamGambler: ["misc", "К Катале", "katala"],
    wheel: ["misc", "К колесу", "wheel"],
    fartovy: ["misc", "К Фартовому", "fartovy"],
  };
  const kinds = new Map([
    ["boss", "KillBoss"], ["master", "MasterSession"], ["prison", "PrisonRun"],
    ["podogrev", "UseHomieHeat"], ["katala", "ScamGambler"], ["wheel", "wheel"], ["fartovy", "fartovy"],
  ]);
  const interactions = new Map([["harknut", "SpitSoup"], ["fight", "StressVictim"], ["send_stash", "SendStash"]]);

  function shodnyakDestination(task) {
    if (!task?.isMine || task.state !== "in_progress" || task.canSubmit) return null;
    const type = task.goalType;
    const goal = task.goal || {};
    const remaining = Number(task.target) - Number(task.progress || 0);
    if (!(remaining > 0)) return null;
    if (type === "zaruba_win" || type === "signet") return { tab: "zaruba", label: "К Зарубам" };
    if (type === "boss_damage") return { tab: "bosses", label: "К бою", mode: "battle" };
    const key = new Map([
      ["boss_win", "KillBoss"], ["boss_win_any", "KillBoss"], ["boss_solo", "KillBoss"],
      ["prison_day", "PrisonRun"], ["prison_night", "PrisonRun"], ["master", "MasterSession"],
      ["stash_give", "SendStash"], ["card_game", "ScamGambler"],
    ]).get(type);
    if (!key) return null;
    const target = destination({ ...task, action: key, context: { ...goal, isDay: type !== "prison_night" } });
    if (!target || target.tab === "prison" && !target.id) return null;
    if (target.tab === "prison") target.runs = Math.min(remaining, 10000);
    if (target.tab === "bosses" && goal.mode && goal.mode !== "any") {
      target.battleMode = goal.mode === "solo" ? "odin" : goal.mode;
    }
    return target;
  }

  function destination(task, knowledge = {}) {
    if (!task || task.completed || task.expired || knowledge.known === false) return null;
    const kind = knowledge.kind || task.kind;
    const key = task.action || (task.execution?.strategy === "wait_profit" ? "CollectProfit" : null)
      || (kind === "friend" ? interactions.get(knowledge.objective || task.objective) : kinds.get(kind))
      || task.rawType;
    if (!Object.hasOwn(links, key)) return null;
    const [tab, label, mode] = links[key];
    const context = task.context || {};
    const id = Number(context[mode + "Id"] ?? task[mode + "Id"] ?? task.targetId
      ?? (key === "PrisonEarnAuthority" ? task.authorityPrisonId : null));
    if (mode === "boss" && !(Number.isSafeInteger(id) && id > 0)) return null;
    const required = Number(task.requiredAmount ?? task.targetAmount ?? task.target ?? task.amount ?? task.count);
    const current = Number(task.currentAmount ?? task.progress ?? 0);
    const left = required - current;
    return {
      tab, mode, label, id: Number.isSafeInteger(id) && id > 0 ? id : null,
      isDay: (context.isDay ?? task.isDay) !== false,
      count: Number.isSafeInteger(left) && left > 0 ? Math.min(left, 100) : 1,
      ...(["MasterSession", "PrisonRun"].includes(task.action) && Number.isSafeInteger(left) && left > 0
        ? { runs: Math.min(left, 10000) } : {}),
    };
  }

  function taskStatus(task, knowledge) {
    if (task.completed) return "done";
    if (task.execution?.status === "blocked" || task.skipPending || !knowledge.known) return "blocked";
    return "active";
  }

  function canSkip(task, active) {
    return Boolean(active && !active.finishedSuccess && !active.finishedFail && !active.allClosed && !task.completed && !task.skipPending
      && String(task.taskId ?? "").trim() && Number.isSafeInteger(task.skipCostSoap) && task.skipCostSoap > 0);
  }

  return { destination, taskStatus, canSkip, shodnyakDestination };
})();
if (typeof module !== "undefined" && module.exports) module.exports = ObjectiveTools;
