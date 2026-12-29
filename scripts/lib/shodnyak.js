// The guild board has a separate calendar. It can be live even when
// /api/events/active is empty. A GET never takes or hands in a task.
const { toBool } = require("./friends-maintenance");

const FILTERS = ["owner", "state", "tab", "category"];
const PAGE_SIZE = 12;
const activeWrites = new Set();

function number(value) {
  return value == null || typeof value === "boolean" || String(value).trim() === "" || !Number.isFinite(Number(value))
    ? null : Number(value);
}

function dataOf(response, label) {
  const payload = response?.data;
  if (!response?.ok || !payload || payload.success === false || payload.data?.success === false || payload.ok === false
    || payload.data?.ok === false || payload.error || payload.data?.error) {
    const reason = payload?.message || payload?.error || payload?.code;
    const message = typeof reason === "string" ? reason.slice(0, 180) : "HTTP " + (response?.status || "?");
    throw new Error(`Сходняк. ${label} — ${message}`);
  }
  return payload?.data ?? payload ?? {};
}

function taskOf(row) {
  const goal = row.goal || {};
  return {
    taskId: number(row.taskId), title: String(row.title || ""), tab: row.tab, category: row.category,
    goalType: row.goalType, state: row.state, isMine: row.isMine === true, points: number(row.points),
    goal: {
      prisonId: number(goal.prisonId), masterId: number(goal.masterId), bossId: number(goal.bossId),
      mode: typeof goal.mode === "string" ? goal.mode : null,
    },
    target: number(row.target), progress: number(row.progress),
    deadlineIfTakenAt: number(row.deadlineIfTakenAt), deadlineAt: number(row.deadlineAt),
    submitUntil: number(row.submitUntil),
    canTake: row.actions?.canTake === true && row.state === "available",
    canSubmit: row.actions?.canSubmit === true && row.isMine === true,
    canRefuse: row.actions?.canRefuse === true && row.isMine === true && row.state === "in_progress",
  };
}

function boardQuery(filters, options) {
  const page = Number(options.page);
  const query = { page: Number.isSafeInteger(page) && page > 0 ? page : 1, pageSize: Number(options.pageSize) === 30 ? 30 : PAGE_SIZE };
  for (const filter of filters) {
    const key = filter.key;
    if (key === "state" && options.owner === "mine" && (!options.state || options.state === "available")) continue;
    const value = options[key] ?? (key === "state" ? "available" : "all");
    if (value && value !== "all" && filter.options.some((option) => option.key === value)) query[key] = value;
  }
  return query;
}

async function readShodnyak(client, selfUserId, options = {}, includeBoard = true) {
  const response = await client.shodnyak.state();
  const reason = response?.data?.code || response?.data?.error;
  if ([400, 404].includes(response?.status) && ["no_event", "event_not_active", "no_active_run"].includes(reason)) {
    return { selfUserId, phase: "inactive", tasks: [], items: [], filters: [] };
  }
  const raw = dataOf(response, "Не удалось загрузить событие");
  if (typeof raw.phase !== "string") throw new Error("Игра не вернула состояние Сходняка.");
  const filters = (raw.filters || []).filter((filter) => FILTERS.includes(filter.key)).map((filter) => ({
    key: filter.key, title: filter.title,
    options: (filter.options || []).map(({ key, title }) => ({ key, title })),
  }));
  const query = boardQuery(filters, options);
  const guild = raw.guild;
  const cells = raw.me?.cells;
  const reward = raw.placeReward;
  const board = {
    selfUserId, runId: number(raw.runId), phase: raw.phase,
    workEndsAt: number(raw.workEndsAt), rewardEndsAt: number(raw.rewardEndsAt),
    nextRunStartsAt: number(raw.nextRunStartsAt), filters, query,
    guild: guild ? { id: guild.guildId, name: guild.name, points: number(guild.points), place: number(guild.place) } : null,
    contribution: number(raw.me?.contribution), free: number(cells?.free), slots: number(cells?.total),
    soap: number(raw.me?.soap), refusePrice: number(raw.me?.refusePriceSoap),
    cellPrice: number(cells?.priceSoap), maxCells: number(cells?.max), canBuyCell: cells?.canBuy === true,
    available: number(raw.board?.available), tasks: (raw.myTasks || []).map(taskOf),
    reward: reward ? {
      canClaim: reward.canClaim === true && !reward.claimed, claimed: Boolean(reward.claimed),
      place: number(reward.place), claimUntil: number(reward.claimUntil),
    } : null,
    items: [], page: 1, pages: 1, total: 0,
  };
  if (!includeBoard || !board.runId || !guild || raw.phase !== "work") return board;
  for (let attempt = 0; attempt < 2; attempt++) {
    const page = dataOf(await client.shodnyak.board(query), "Не удалось загрузить делюги");
    if (number(page.runId) !== board.runId || page.phase !== board.phase || !Array.isArray(page.items)) {
      throw new Error("Сходняк изменился. Обновите список делюг.");
    }
    board.total = number(page.totalCount) ?? page.items.length;
    board.pages = Math.max(1, Math.ceil(board.total / (number(page.pageSize) || PAGE_SIZE)));
    board.page = number(page.page) || query.page;
    if (query.page > board.pages && !page.items.length && !attempt) {
      query.page = board.pages;
      continue;
    }
    board.query.page = board.page;
    board.items = page.items.map(taskOf);
    break;
  }
  return board;
}

// Re-read the run, ownership and game action flags under a per-account lock.
// A task that left the page must never be replaced with another one.
async function actShodnyak(client, selfUserId, options = {}) {
  const { action, expectedAccountId, runId, taskId } = options;
  if (!selfUserId || String(expectedAccountId) !== String(selfUserId)) throw new Error("Аккаунт сменился. Обновите Сходняк.");
  if (!["take", "submit", "claim", "buyCell", "refuse"].includes(action)) throw new Error("Неизвестное действие Сходняка.");
  if (activeWrites.has(selfUserId)) throw new Error("Дождитесь завершения предыдущего действия Сходняка.");
  activeWrites.add(selfUserId);
  try {
    const board = await readShodnyak(client, selfUserId, options.query, action === "take");
    if (!board.runId || board.runId !== number(runId) || String(options.guildId ?? "") !== String(board.guild?.id ?? "")) {
      throw new Error("Сходняк или бригада изменились. Обновите список.");
    }
    let task;
    if (action === "take") {
      task = board.items.find((row) => row.taskId === number(taskId));
      if (!task?.canTake || !(board.free > 0)) throw new Error("Делюга уже недоступна или нет свободного места. Обновите список.");
    } else if (action === "submit") {
      task = board.tasks.find((row) => row.taskId === number(taskId));
      if (!task?.canSubmit) throw new Error("Эту делюгу сейчас нельзя сдать.");
    } else if (action === "refuse" || action === "buyCell") {
      if (board.phase !== "work" || !board.guild) throw new Error("Приём делюг завершён.");
      const price = action === "refuse" ? board.refusePrice : board.cellPrice;
      if (!Number.isSafeInteger(price) || price < 0 || price !== options.expectedSoap) {
        throw new Error("Цена изменилась или недоступна. Обновите Сходняк.");
      }
      if (price > 0 && (board.soap == null || board.soap < price)) throw new Error("Не хватает мыла.");
      if (action === "refuse") {
        task = board.tasks.find((row) => row.taskId === number(taskId));
        if (!task?.canRefuse) throw new Error("Отказ от этой делюги уже недоступен.");
      } else if (!board.canBuyCell || board.free !== 0 || board.slots == null || options.expectedSlots !== board.slots
        || (board.maxCells != null && board.slots >= board.maxCells)) {
        throw new Error("Число свободных мест изменилось или покупка недоступна.");
      }
    } else if (!board.reward?.canClaim) {
      throw new Error("Награда за место пока недоступна или уже получена.");
    }
    if (!["claim", "buyCell"].includes(action) && !task?.taskId) throw new Error("Не выбрана делюга.");
    const dryRun = toBool(options.dryRun, false);
    if (!dryRun) {
      const result = action === "claim" ? await client.shodnyak.claim(board.runId)
        : action === "buyCell" ? await client.shodnyak.buyCell(board.runId)
        : await client.shodnyak[action](board.runId, task.taskId);
      dataOf(result, "Игра не приняла действие");
    }
    return { selfUserId, runId: board.runId, action, task, dryRun };
  } finally {
    activeWrites.delete(selfUserId);
  }
}

module.exports = { readShodnyak, actShodnyak };
