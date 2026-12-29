/* Shared by the game panels and the local automation runners. */
(function (root, factory) {
  const rules = factory();
  if (typeof module === "object" && module.exports) module.exports = rules;
  else root.MiniGameRules = rules;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const pokerHands = [
    ["royal_flush", "Роял-флеш", "10 J Q K A одной масти"],
    ["straight_flush", "Стрит-флеш", "Пять карт подряд одной масти"],
    ["four_of_a_kind", "Каре", "Четыре карты одного ранга"],
    ["full_house", "Фулл-хаус", "Тройка и пара"],
    ["flush", "Флеш", "Пять карт одной масти"],
    ["straight", "Стрит", "Пять рангов подряд. Туз может идти перед двойкой"],
    ["three_of_a_kind", "Тройка", "Три карты одного ранга"],
    ["two_pair", "Две пары", "Две разные пары"],
    ["pair", "Пара", "Две карты одного ранга"],
    ["high_card", "Старшая карта", "Нет другой комбинации"],
  ].map(([code, label, description]) => ({ code, label, description }));

  function timestamp(value) {
    if (value == null || value === "") return null;
    const time = /^\d+$/.test(String(value)) ? Number(value) * (Number(value) < 1e11 ? 1000 : 1) : Date.parse(value);
    return Number.isFinite(time) ? time : null;
  }

  function katalaAvailability(state = {}, now = Date.now()) {
    const last = timestamp(state.lastFreePlayTime);
    const next = timestamp(state.nextFreeAt);
    const nextFreeAt = next ?? (last === null ? null : last + 86_400_000);
    const invalidTime = (state.nextFreeAt && next === null) || (next === null && state.lastFreePlayTime && last === null);
    const freeAvailable = state.available !== false && state.freeAvailable !== false && !invalidTime
      && (nextFreeAt === null || now >= nextFreeAt);
    return { freeAvailable, nextFreeAt };
  }

  function updateCardHands(hands, result) {
    if (!result?.ok) return hands;
    const [game, action] = String(result.action || "").split("-");
    if (!["poker", "katala"].includes(game)) return hands;
    if (action === "finish") return { ...hands, [game]: null };
    if (["start", "draw", "soap", "chips", "reroll"].includes(action)) return { ...hands, [game]: result.data };
    return hands;
  }

  function automationFor(automation = {}, kind) {
    return automation.jobs?.[kind] || (automation.kind === kind ? automation : { kind, running: false });
  }

  function gameRunEnded(previous, current) {
    if (!previous) return false;
    if (!previous.jobs) return Boolean(previous.running && (!current?.running || current.kind !== previous.kind));
    return Object.entries(previous.jobs).some(([kind, before]) => {
      if (!before?.running) return false;
      const after = current?.jobs?.[kind];
      return !after?.running || Boolean(before.startedAt && after.startedAt && after.startedAt !== before.startedAt);
    });
  }

  // Only the acted-on game is fetched after a manual move. Rubles are shared.
  function mergeGameUpdate(previous, update, kind) {
    const merged = { ...previous, ...update };
    const changed = update[kind];
    const balance = changed?.balances?.rubles;
    if (changed?.available && Number.isFinite(balance)) {
      for (const key of ["dice", "wheel", "fartovy", "katala"]) {
        if (key === kind || !merged[key]) continue;
        const game = merged[key];
        merged[key] = { ...game, rubles: balance, balances: { ...game.balances, rubles: balance } };
      }
    }
    return merged;
  }

  function pokerEntry(game = {}) {
    const positive = (n, fallback) => Number.isSafeInteger(Number(n)) && Number(n) > 0 ? Number(n) : fallback;
    const chipsCost = positive(game.entry?.chipsCost, 1);
    const soapCost = positive(game.entry?.soapCost, 5);
    const daily = game.entry?.soapDailyLimit;
    const remaining = daily != null && Number.isFinite(Number(daily)) && Number(daily) >= 0
      ? Math.max(0, Math.trunc(Number(daily)) - Math.max(0, Number(game.soapPlaysUsedToday) || 0)) : null;
    return { chipsCost, soapCost, remaining };
  }

  function wheelPrize(label) {
    const fixed = {
      empty: "Пусто", prize: "Главный приз", tattoo_part: "Часть наколки",
      ticket_1: "Билет", chefir_1: "Чифир", gun_1: "Самопал", poison_1: "Яд",
    };
    if (Object.hasOwn(fixed, label)) return fixed[label];
    const parts = /^(blue|paper|rubles|cigs|wheel_xp)_(\d+)$/.exec(String(label || ""));
    if (!parts) return String(label || "Приз").replaceAll("_", " ");
    const units = { blue: "Синие спички", paper: "Бумага", rubles: "Рубли", cigs: "Папиросы", wheel_xp: "Опыт колеса" };
    return units[parts[1]] + " +" + Number(parts[2]).toLocaleString("ru-RU");
  }

  function diceChests(state = {}) {
    const seen = new Set();
    const result = [];
    for (const offer of Array.isArray(state.chests) ? state.chests : []) {
      const chestId = Number(offer?.chestId);
      const cost = Number(offer?.costBlackMatches);
      if (!Number.isSafeInteger(chestId) || chestId <= 0 || !Number.isSafeInteger(cost) || cost <= 0 || seen.has(chestId)) continue;
      seen.add(chestId);
      result.push({ chestId, cost });
    }
    return result;
  }

  function diceChestPurchase(state, { chestId, expectedPrice }) {
    const offer = diceChests(state).find(chest => chest.chestId === chestId);
    if (!offer || offer.cost !== expectedPrice) throw new Error("Сундук или цена изменились. Обновите игры.");
    const balance = Number(state.balances?.blackMatches ?? state.balances?.black_matches);
    if (!Number.isSafeInteger(balance) || balance < offer.cost) throw new Error("Не хватает чёрных спичек.");
    return { chestId };
  }

  function diceBet(bets, betId, expectedPrice) {
    const bet = Array.isArray(bets) && Number.isSafeInteger(betId) && betId > 0
      && bets.find(item => Number(item.betId) === betId);
    if (!bet || !Number.isSafeInteger(Number(bet.priceRubles)) || Number(bet.priceRubles) <= 0) {
      throw new Error("Ставка костей недоступна.");
    }
    if (expectedPrice != null && Number(expectedPrice) !== Number(bet.priceRubles)) {
      throw new Error("Ставка изменилась. Обновите игры.");
    }
    return bet;
  }

  function diceEntryIssue(state, price) {
    if (state.tutorialDone === false) return "Сначала пройдите обучение в игре.";
    if (state.activeGame) return "Партия уже идёт. Обновите игры, чтобы продолжить.";
    if (!(Number(state.balances?.rubles) >= Number(price))) return "Не хватает рублей на ставку.";
    return "";
  }

  function diceStepMatches(game, expected) {
    return !!game && (!expected || (String(expected.gameId) === String(game.gameId) && Number(expected.seq) === Number(game.seq)));
  }

  // The game replies to roll and claim with the complete next board. Reject
  // partial or repeated boards so the runner can fall back to a fresh read.
  function diceStateAfterAction(previous, action, data) {
    if (!data || typeof data !== "object") return null;
    if (action === "finish") {
      return data.state?.activeGame === null && data.state.balances ? data.state : null;
    }
    const game = action === "start" ? data.activeGame : data.game;
    if (game?.gameId == null || !Number.isSafeInteger(game.seq) || game.seq < 0
      || typeof game.dicesDropped !== "boolean" || typeof game.canFinish !== "boolean"
      || !Number.isSafeInteger(game.currentRound) || !Number.isFinite(game.currentPoints)
      || !Number.isFinite(game.savedPoints) || game.dicesDropped && !game.field) return null;
    if (action === "start") return data.balances ? data : null;
    const last = previous.activeGame;
    if (!last || game.gameId !== last.gameId || game.seq <= last.seq) return null;
    return { ...previous, activeGame: game };
  }

  function wheelProgress(state) {
    const target = Number(state.wheelXpToNext);
    const current = Number(state.wheelXp);
    if (!(target > 0) || !Number.isFinite(current) || current < 0 || state.wheelXp == null) return null;
    return { current, target, remaining: Math.max(0, target - current) };
  }

  // A budget is a ceiling for the entire run, including spins bought with
  // winnings. An already open dice game does not require another entry fee.
  function costLimit(kind, input, game = {}) {
    const amount = n => Math.max(0, Math.trunc(Number(n)) || 0);
    if (kind === "katala") return { rubles: amount(input.budgetRubles) };
    if (kind === "poker") {
      const { chipsCost, soapCost } = pokerEntry(game);
      return { chips: amount(input.chipHands) * chipsCost, soap: amount(input.soapHands) * soapCost };
    }
    if (kind === "dice") {
      const entries = Math.max(0, amount(input.maxGames) - Number(Boolean(game.activeGame)));
      const price = (game.bets || []).find(bet => Number(bet.betId) === Number(input.betId))?.priceRubles;
      return { rubles: Math.min(entries, Math.floor(amount(input.budgetRubles) / (price || 1))) * amount(price) };
    }
    if (kind === "wheel") return { tickets: amount(input.maxSpins) };
    if (kind === "fartovy") return { slotsGrass: input.freeOnly ? 0 : amount(input.bet) * amount(input.maxSpins) };
    return {};
  }

  const ranks = { T: 10, J: 11, Q: 12, K: 13, A: 14 };
  const suits = { h: "hearts", d: "diamonds", c: "clubs", s: "spades", "♥": "hearts", "♦": "diamonds", "♣": "clubs", "♠": "spades" };

  function normalizePokerCard(card, index = 0) {
    const raw = String(typeof card === "string" ? card : card?.code || card?.card ||
      (card?.rank ? [card.rank, card.suit].join("_") : card?.id || "")).trim();
    const parts = /^(10|1[1-4]|[2-9AJQKT])(?:[_-]?(hearts|diamonds|clubs|spades|[HDCS♥♦♣♠]))?$/i.exec(raw);
    const token = parts?.[1]?.toUpperCase();
    const suit = String(parts?.[2] || card?.suit || "").toLowerCase();
    const rank = ranks[token] || Number(token) || 0;
    return { index, raw, rank, suit: Object.hasOwn(suits, suit) ? suits[suit] : suit };
  }

  function getPokerStraightHigh(cards) {
    const ranks = [...new Set(cards.map((card) => card.rank))].sort((left, right) => left - right);
    if (ranks.includes(14)) ranks.unshift(1);
    let streak = 1;
    let best = 0;
    for (let index = 1; index < ranks.length; index += 1) {
      if (ranks[index] === ranks[index - 1] + 1) {
        streak += 1;
        if (streak >= 5) best = ranks[index];
      } else {
        streak = 1;
      }
    }
    return best;
  }

  function evaluatePokerHand(rawCards) {
    const cards = (Array.isArray(rawCards) ? rawCards : []).map(normalizePokerCard).filter((card) => card.rank > 0);
    if (cards.length < 5) {
      return { code: "incomplete", rank: 0, cards };
    }
    const counts = new Map();
    cards.forEach((card) => counts.set(card.rank, (counts.get(card.rank) || 0) + 1));
    const groups = [...counts.entries()].sort((left, right) => (
      right[1] - left[1] || right[0] - left[0]
    ));
    const flush = cards.every((card) => card.suit && card.suit === cards[0].suit);
    const straightHigh = getPokerStraightHigh(cards);
    let code = "high_card";
    let rank = 1;
    if (flush && straightHigh === 14 && cards.some((card) => card.rank === 10)) {
      code = "royal_flush"; rank = 10;
    } else if (flush && straightHigh) {
      code = "straight_flush"; rank = 9;
    } else if (groups[0][1] === 4) {
      code = "four_of_a_kind"; rank = 8;
    } else if (groups[0][1] === 3 && groups[1] && groups[1][1] === 2) {
      code = "full_house"; rank = 7;
    } else if (flush) {
      code = "flush"; rank = 6;
    } else if (straightHigh) {
      code = "straight"; rank = 5;
    } else if (groups[0][1] === 3) {
      code = "three_of_a_kind"; rank = 4;
    } else if (groups[0][1] === 2 && groups[1] && groups[1][1] === 2) {
      code = "two_pair"; rank = 3;
    } else if (groups[0][1] === 2) {
      code = "pair"; rank = 2;
    }
    return { code, rank, cards, groups, flush, straightHigh };
  }

  function pokerReplacement(cards, evaluation, targets) {
    if (cards.length !== 5 || targets.includes(evaluation.code)) return [];
    const candidates = [];
    const add = (kept, score) => candidates.push({ kept: new Set(kept.map((c) => c.index)), score });
    for (const target of targets) {
      if (["flush", "straight_flush", "royal_flush"].includes(target)) {
        for (const suit of new Set(cards.map((c) => c.suit))) {
          const suited = cards.filter((c) => c.suit === suit && (target !== "royal_flush" || c.rank >= 10));
          if (target === "straight_flush") {
            for (let start = 1; start <= 10; start += 1) {
              const window = suited.filter((c) => c.rank >= start && c.rank < start + 5 || c.rank === 14 && start === 1);
              add(window, window.length * 10 + 1);
            }
          } else add(suited, suited.length * 10 + 1);
        }
      } else if (target === "straight") {
        for (let start = 1; start <= 10; start += 1) {
          const window = cards.filter((c) => c.rank >= start && c.rank < start + 5 || c.rank === 14 && start === 1);
          add([...new Map(window.map((c) => [c.rank, c])).values()], new Set(window.map((c) => c.rank)).size * 10);
        }
      } else if (["pair", "three_of_a_kind", "four_of_a_kind", "full_house", "two_pair"].includes(target)) {
        const groups = [...new Set(cards.map((c) => c.rank))].map((rank) => cards.filter((c) => c.rank === rank))
          .sort((a, b) => b.length - a.length || b[0].rank - a[0].rank);
        const kept = ["full_house", "two_pair"].includes(target)
          ? groups.slice(0, 2).filter((g) => g.length >= 2).flat() : groups[0];
        add(kept.length ? kept : groups[0], (kept.length || groups[0].length) * 10 + 2);
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    const kept = candidates[0]?.kept || new Set();
    return cards.filter((c) => !kept.has(c.index)).map((c) => c.index);
  }

  // The game's scoring table: straight, three pairs, triples through six of a kind, singles 1/5.
  function scoreDice(values) {
    const counts = Array(7).fill(0);
    for (const value of values) {
      if (!Number.isInteger(value) || value < 1 || value > 6) return 0;
      counts[value] += 1;
    }
    if (values.length === 6 && counts.slice(1).every((n) => n === 1)) return 1000;
    if (values.length === 6 && counts.filter((n) => n === 2).length === 3) return 750;
    let points = 0;
    for (let value = 1; value <= 6; value += 1) {
      const count = counts[value];
      if (count >= 3) points += (value === 1 ? 1000 : value * 100) * (count - 2);
      else if (value === 1 || value === 5) points += count * (value === 1 ? 100 : 50);
      else if (count) return 0;
    }
    return points;
  }

  function chooseDice(field = {}) {
    const entries = Object.entries(field).map(([id, value]) => [Number(id), Number(value)])
      .filter(([id, value]) => Number.isInteger(id) && id > 0 && value >= 1 && value <= 6).slice(0, 6);
    let best = { ids: [], points: 0 };
    for (let mask = 1; mask < 2 ** entries.length; mask += 1) {
      const selected = entries.filter((_, index) => mask & (1 << index));
      const points = scoreDice(selected.map(([, value]) => value));
      if (points > best.points || points > 0 && points === best.points && selected.length < best.ids.length) {
        best = { ids: selected.map(([id]) => id), points };
      }
    }
    return best;
  }

  function diceDecision(game, bankAt = 300) {
    if (!game) return { action: "stop", reason: "no_active_game" };
    if (game.canFinish) return { action: "finish" };
    if (!game.dicesDropped) return { action: "roll" };
    const selection = chooseDice(game.field);
    if (!selection.points) return { action: "stop", reason: "dice_state_unresolved" };
    return {
      action: "claim", ids: selection.ids, points: selection.points,
      endRound: Number(game.currentPoints || 0) + selection.points >= Math.max(300, bankAt),
    };
  }
  return { pokerHands, normalizePokerCard, evaluatePokerHand, pokerEntry, wheelPrize, wheelProgress, costLimit,
    katalaAvailability, updateCardHands, pokerReplacement, scoreDice, chooseDice, diceDecision, diceChests,
    diceChestPurchase, diceBet, diceEntryIssue, diceStepMatches, diceStateAfterAction, automationFor, gameRunEnded, mergeGameUpdate };
});
