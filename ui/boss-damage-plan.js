"use strict";

// The same pure planner runs in a browser worker and in the Node tests.
(function init(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else if (typeof WorkerGlobalScope !== "undefined" && root instanceof WorkerGlobalScope) {
    root.onmessage = ({ data }) => root.postMessage(api.buildPlan(data));
  } else root.BossDamagePlan = api;
})(globalThis, () => {
  function parseBudget(input) {
    const text = String(input ?? "").trim().toLowerCase();
    const match = text.match(/^(\d+|\d{1,3}(?:[ \u00a0\u202f_]\d{3})+)(?:[.,](\d+))?\s*(тыс|млн|млрд|трлн|[кkмmb])?$/u);
    if (!match) return null;
    const digits = { тыс: 3, к: 3, k: 3, млн: 6, м: 6, m: 6, млрд: 9, b: 9, трлн: 12 }[match[3]] || 0;
    const fraction = (match[2] || "").replace(/0+$/, "");
    if (fraction.length > digits) return null;
    const value = Number(match[1].replace(/[\s_]/g, "") + fraction.padEnd(digits, "0"));
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }

  const amount = value => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
  const whole = value => Math.floor(amount(value));
  const empty = () => ({ poison: 0, gunshot: 0, knife: 0, extra: 0, items: 0 });
  const stats = ["poison", "gunshot", "knife", "extra", "items"];
  const precision = 1_000_000;

  function bonus(item) {
    const value = item.combatStatsBonus || item.combat_stats_bonus || {};
    return {
      poison: amount(value.poison), gunshot: amount(value.gunshot), knife: amount(value.knife),
      extra: amount(value.maxEnergy ?? value.maxenergy) + amount(value.biceps)
        + amount(value.bossAttackLimit) + amount(value.comboSaveChance),
      items: 1,
    };
  }

  function add(target, values, scale = 1) {
    for (const key of stats) target[key] += values[key] * scale;
    return target;
  }

  // An item pool is a set of alternatives, not a bundle awarded on every win.
  // One opportunity is worth the mean of the pieces still missing, up to the
  // size of the pool. Independent rolls (solo tattoo, box, combo, global) add.
  function preparePools(bosses) {
    const items = new Map();
    const pools = [];
    function register(group, battle = false) {
      const source = Array.isArray(group?.missing) ? group.missing : group?.items || [];
      const buckets = new Map();
      const seen = new Set();
      for (const item of source) {
        if (!item || item.owned || !item.type || !(Number(item.id) > 0)) continue;
        const id = item.type + ":" + Number(item.id);
        if (seen.has(id)) continue;
        seen.add(id);
        if (!items.has(id)) items.set(id, { score: bonus(item), occurrences: 0 });
        const piece = items.get(id);
        piece.occurrences++;
        const key = item.requiredDamageSharePercent ? "solo" : item.viaBox ? "box"
          : battle && item.type === "tattoo" ? "tattoo" : "regular";
        if (!buckets.has(key)) {
          const pool = { index: pools.length, pieces: [], total: empty(), shared: [] };
          pools.push(pool);
          buckets.set(key, pool);
        }
        buckets.get(key).pieces.push(piece);
      }
      // Regular rolls are spread across the entire mode, including clothing.
      // A personal-damage threshold adds a roll for tattoos only. Store both
      // in integer units so an ordinary roll still has weight 1 / total.
      const tattoos = buckets.get("tattoo")?.pieces.length || 0;
      const total = tattoos + (buckets.get("regular")?.pieces.length || 0);
      for (const [key, pool] of buckets) {
        pool.step = key === "tattoo" ? tattoos : 1;
        pool.extraStep = key === "tattoo" ? total : 0;
        pool.capacity = (key === "tattoo" || key === "regular" ? total : pool.pieces.length) * pool.step;
      }
      return [...buckets.values()];
    }

    for (const boss of bosses) {
      const global = register(boss.rewards?.globalDrop);
      const byMode = (groups, battle) => new Map((groups || []).map(group => [group.key, register(group, battle)]));
      const battles = byMode(boss.rewards?.battleModes, true);
      const combos = byMode(boss.rewards?.comboModes);
      for (const fight of boss.choices) {
        const combo = fight.comboMode && fight.comboEarns !== false ? combos.get(fight.comboMode) : null;
        fight.pools = [...global, ...(battles.get(fight.mode) || []), ...(combo || [])];
        fight.extraTattoos = fight.pools.some(pool => pool.extraStep) ? whole(fight.extraTattoos) : 0;
      }
      // When loot and keys tie, prefer a combo that can reach its last
      // hit, then the user's preferred template.
      boss.choices = boss.choices.filter((choice, index, list) => !list.some((other, j) =>
        other.mode === choice.mode && other.hp === choice.hp && other.rewardKeys >= choice.rewardKeys
        && other.extraTattoos >= choice.extraTattoos
        && choice.pools.every(pool => other.pools.includes(pool))
        && (other.rewardKeys > choice.rewardKeys || other.extraTattoos > choice.extraTattoos || other.pools.length > choice.pools.length
          || (Boolean(other.comboEarns) !== Boolean(choice.comboEarns) ? other.comboEarns : j < index))));
    }

    // The current catalog has disjoint pools. Keep fractional progress for
    // any item shared by several sources so its bonus can never be counted twice.
    const shared = [];
    for (const piece of items.values()) {
      if (piece.occurrences > 1) {
        piece.index = shared.length;
        shared.push(piece.score);
      }
    }
    for (const pool of pools) {
      for (const piece of pool.pieces) {
        if (piece.occurrences > 1) pool.shared.push(piece.index);
        else add(pool.total, piece.score);
      }
    }
    return { shared, poolCount: pools.length };
  }

  function gain(fight, counts, shares) {
    const score = empty();
    for (const pool of fight.pools) {
      const n = counts[pool.index];
      counts[pool.index] += pool.step + fight.extraTattoos * pool.extraStep;
      if (n >= pool.capacity) continue;
      // Round cumulative scores so taking the last piece always gives the full total.
      const before = n * precision / pool.capacity;
      const after = Math.min(counts[pool.index], pool.capacity) * precision / pool.capacity;
      for (const key of stats) {
        score[key] += Math.round(pool.total[key] * after) - Math.round(pool.total[key] * before);
      }
      for (const index of pool.shared) {
        shares[index] = Math.min(precision, shares[index] + Math.round(after) - Math.round(before));
      }
    }
    return score;
  }

  function compare(a, b) {
    return a.poison - b.poison || a.gunshot - b.gunshot || a.knife - b.knife
      || a.extra - b.extra || a.items - b.items || b.hp - a.hp || b.count - a.count;
  }

  // For a fixed balance of keys only retain plans that improve the reward
  // over every cheaper plan. HP is never rounded or used as an array index.
  function prune(points) {
    points.sort((a, b) => a.hp - b.hp || compare(b, a));
    const result = [];
    for (const point of points) {
      if (!result.length || compare(point, result[result.length - 1]) > 0) result.push(point);
    }
    return result;
  }

  // Each group contains alternatives with identical key constraints. A leaf
  // holds fights of one boss. A pair joins two compatible groups. First find
  // an upper bound by charging a price per HP, ignoring the total budget.
  function priceGroups(graph, stat, price) {
    for (const group of graph) {
      let best = -Infinity, hp = Infinity, count = Infinity, value = 0, choice;
      for (const option of group.options) {
        const gain = option.left ? option.left.value + option.right.value : option[stat];
        const cost = option.left ? option.left.hp + option.right.hp : option.hp;
        const fights = option.left ? option.left.count + option.right.count : option.count;
        const score = gain - cost * price;
        if (score > best || (score === best && (cost < hp || (cost === hp && fights < count)))) {
          best = score;
          hp = cost;
          count = fights;
          value = gain;
          choice = option;
        }
      }
      group.best = best;
      group.value = value;
      group.hp = hp;
      group.count = count;
      group.choice = choice;
    }
  }

  function costBounds(group, stat, price) {
    let min = Infinity, max = 0;
    for (const option of group.options) {
      if (stat && (option.left ? option.left.best + option.right.best : option[stat] - price * option.hp)
        < group.best - group.allow) continue;
      const cost = option.left ? option.left.min + option.right.min : option.hp;
      if (cost < min) {
        group.cheapest = option;
        min = cost;
      }
      max = Math.max(max, option.left ? option.left.max + option.right.max : option.hp);
    }
    group.min = min;
    group.max = max;
  }

  function join(a, b) {
    return {
      hp: a.hp + b.hp, count: a.count + b.count, a, b,
      poison: a.poison + b.poison, gunshot: a.gunshot + b.gunshot, knife: a.knife + b.knife,
      extra: a.extra + b.extra, items: a.items + b.items,
    };
  }

  function chosenPlan(group, key = "choice") {
    const { left, right } = group[key];
    return left ? join(chosenPlan(left, key), chosenPlan(right, key)) : group[key];
  }

  function collectFights(plan, fights = []) {
    if (plan.a) collectFights(plan.a, fights);
    if (plan.b) collectFights(plan.b, fights);
    if (plan.fight) fights.push(plan.fight);
    return fights;
  }

  function splitCost(low, high) {
    const costs = plan => {
      const map = new Map();
      for (const { bossId, hp } of collectFights(plan)) map.set(bossId, (map.get(bossId) || 0) + hp);
      return map;
    };
    const cheaper = costs(low);
    let delta = 0, split;
    for (const [bossId, hp] of costs(high)) {
      const diff = hp - (cheaper.get(bossId) || 0);
      if (diff > delta) {
        delta = diff;
        split = { bossId, cut: hp - Math.ceil(diff / 2) };
      }
    }
    return { split };
  }

  // Any feasible plan that beats the incumbent must be within "gap" of
  // the relaxed score. Propagate that bound to exactly the key combinations
  // that could still improve it, then do sparse integer knapsack on them.
  function search(graph, stat, price, budget, gap) {
    const root = graph.at(-1);
    for (const group of graph) {
      group.allow = -1;
      group.upper = -1;
      group.lower = Infinity;
    }
    root.allow = gap;
    // Narrow the range of relevant HP too. If the rest of the queue
    // cannot use the leftover budget, keeping cheaper variants is pointless.
    for (let i = graph.length - 1; i >= 0; i--) {
      const group = graph[i];
      if (group.allow < 0 || !group.options[0].left) continue;
      for (const { left, right } of group.options) {
        const allow = group.allow - Math.max(0, group.best - left.best - right.best);
        if (allow < 0) continue;
        left.allow = Math.max(left.allow, allow);
        right.allow = Math.max(right.allow, allow);
      }
    }
    for (const group of graph) {
      if (group.allow >= 0) costBounds(group, stat, price);
    }
    root.lower = root.upper = budget;
    for (let i = graph.length - 1; i >= 0; i--) {
      const group = graph[i];
      if (group.upper < 0 || !group.options[0].left) continue;
      for (const { left, right } of group.options) {
        if (left.best + right.best < group.best - group.allow || left.min + right.min > group.upper) continue;
        left.upper = Math.max(left.upper, group.upper - right.min);
        left.lower = Math.min(left.lower, group.lower - right.max);
        right.upper = Math.max(right.upper, group.upper - left.min);
        right.lower = Math.min(right.lower, group.lower - left.max);
      }
    }
    for (const group of graph) {
      group.front = [];
      if (group.allow < 0 || group.upper < 0) continue;
      const threshold = group.best - group.allow;
      if (!group.options[0].left) {
        group.front = group.options.filter(p => p.hp <= group.upper && p[stat] - price * p.hp >= threshold);
        continue;
      }
      const points = new Map();
      let pairs = 0;
      for (const { left, right } of group.options) {
        if (left.best + right.best < threshold || !right.front.length) continue;
        let hi = right.front.length - 1, lo = hi;
        for (const a of left.front) {
          if (a.hp + right.front[0].hp > group.upper) break;
          while (a.hp + right.front[hi].hp > group.upper) hi--;
          // Below the lower bound even the most expensive rest of the
          // queue fits. Only the best option in this prefix is useful.
          lo = Math.min(lo, hi);
          while (lo > 0 && a.hp + right.front[lo].hp > group.lower) lo--;
          // Split the search before a wide range of HP consumes the worker's
          // memory. Both partitions are solved, so no queue is discarded.
          pairs += hi - lo + 1;
          if (pairs > 8_000_000 || points.size > 120_000) return null;
          for (let j = lo; j <= hi; j++) {
            const b = right.front[j], hp = a.hp + b.hp;
            if (a[stat] + b[stat] - price * hp < threshold) continue;
            const prev = points.get(hp);
            if (prev && prev.poison > a.poison + b.poison) continue;
            const point = join(a, b);
            if (!prev || compare(point, prev) > 0) points.set(hp, point);
          }
        }
      }
      group.front = prune([...points.values()]);
    }
    return root.front.at(-1);
  }

  function optimize(graph, budget) {
    const root = graph.at(-1);
    for (const stat of stats) {
      priceGroups(graph, stat, 0);
      if (root.hp <= budget) {
        // The global maximum fits. Freeze this stat before optimizing the next.
        for (const group of graph) {
          group.options = group.options.filter(p =>
            (p.left ? p.left.value + p.right.value : p[stat]) === group.value);
          costBounds(group);
        }
        continue;
      }
      let low = chosenPlan(root, "cheapest"), high = chosenPlan(root);
      let price;
      // Find supporting plans on opposite sides of the budget. The line
      // between them bounds the achievable score without rounding any HP.
      for (;;) {
        price = (high[stat] - low[stat]) / (high.hp - low.hp);
        priceGroups(graph, stat, price);
        if (root.best <= low[stat] - low.hp * price + 0.01) break;
        if (root.hp <= budget) low = chosenPlan(root);
        else high = chosenPlan(root);
      }
      const bound = root.best + budget * price;
      let gap = Math.max(0, bound - low[stat]) + 1;
      // Start close to the upper bound. An improved feasible plan often
      // lets us prove optimality with a much smaller set of partial queues.
      for (let trial = Math.min(precision, gap); ; trial = Math.min(trial * 4, gap)) {
        const answer = search(graph, stat, price, budget, trial);
        if (answer === null) return splitCost(low, high);
        if (answer) gap = Math.min(gap, bound - answer[stat] + 1);
        if (trial >= gap) return answer || splitCost(low, high);
      }
    }
    return chosenPlan(root);
  }

  function groupFor(groups, demand, supply, shares) {
    const key = demand.join(",") + "|" + supply.join(",") + "|" + shares.join(",");
    if (!groups.has(key)) groups.set(key, { demand, supply, shares, options: [] });
    return groups.get(key);
  }

  // A child needs its keys before the attack, in ascending HP order. Check
  // every prefix ending just before the source can pay out more keys. A tie
  // is legal because the source is placed first among equal-HP fights.
  function ownPlans(boss, budget, rewards) {
    const groups = new Map();
    const counts = Array(rewards.poolCount).fill(0);
    const parentSteps = boss.parent?.steps || [];
    const cap = boss.children.length ? boss.steps.map(() => boss.stock) : [];
    const parentDemand = parentSteps.map(() => 0);
    const start = { ...empty(), hp: 0, count: 0 };
    function visit(first, point, supply, demand, shares, stock) {
      if (point.hp > boss.maxHp) return;
      if (point.hp >= boss.minHp) {
        groupFor(groups, demand, supply.map((n, j) => Math.min(n, boss.needs[j])), shares).options.push(point);
      }
      if (point.count >= boss.limit || (boss.self && stock < boss.required)) return;
      for (let i = first; i < boss.choices.length; i++) {
        const fight = boss.choices[i];
        const hp = point.hp + fight.hp;
        if (hp > budget) break;
        // A replay of an exhausted pool is useful only as a key source.
        if (!boss.self && !boss.children.length && !fight.pools.some(pool => counts[pool.index] < pool.capacity)) continue;
        const nextShares = shares.slice();
        const score = gain(fight, counts, nextShares);
        const awarded = fight.rewardKeys - (boss.self ? boss.required : 0);
        const next = { hp, count: point.count + 1, a: point, fight };
        for (const key of stats) next[key] = point[key] + score[key];
        visit(i, next,
          supply.map((n, j) => {
            // A self-funded source must still be able to pay the entry
            // fee after all smaller fights, before receiving its own keys.
            if (boss.self && fight.hp === boss.steps[j]) return Math.min(n, stock - boss.required);
            return n + (fight.hp < boss.steps[j] ? awarded : 0);
          }),
          demand.map((n, j) => n + (fight.hp < parentSteps[j] ? boss.required : 0)),
          nextShares, stock + awarded);
        for (const pool of fight.pools) counts[pool.index] -= pool.step + fight.extraTattoos * pool.extraStep;
      }
    }
    visit(0, start, cap, parentDemand, Array(rewards.shared.length).fill(0), boss.stock);
    for (const group of groups.values()) group.options = prune(group.options);
    return [...groups.values()];
  }

  function buildGraph(root, budget, rewards) {
    const graph = [];
    function record(groups) {
      for (const group of groups) {
        costBounds(group);
        graph.push(group);
      }
      return groups;
    }

    function branch(boss) {
      let plans = record(ownPlans(boss, budget, rewards));
      const remaining = boss.needs.slice();
      for (const [i, node] of boss.children.entries()) {
        const child = branch(node);
        remaining.forEach((n, j) => {
          if (node.choices[0]?.hp < boss.steps[j]) remaining[j] -= node.required * node.limit;
        });
        const groups = new Map();
        for (const a of plans) {
          for (const b of child) {
            if (a.min + b.min > budget || b.demand.some((need, j) => need > a.supply[j])) continue;
            const supply = i === boss.children.length - 1 ? [] :
              a.supply.map((n, j) => Math.min(remaining[j], n - b.demand[j]));
            const shares = a.shares.map((n, j) => Math.min(precision, n + b.shares[j]));
            groupFor(groups, a.demand, supply, shares).options.push({ left: a, right: b });
          }
        }
        plans = record([...groups.values()]);
      }
      return plans;
    }

    const choices = branch(root);
    if (!choices.length) return [];
    if (rewards.shared.length) {
      const options = choices.map(left => {
        const point = { ...empty(), hp: 0, count: 0 };
        left.shares.forEach((share, j) => add(point, rewards.shared[j], share));
        const right = { options: [point] };
        record([right]);
        return { left, right };
      });
      record([{ options }]);
    }
    return graph;
  }

  function buildPlan({ budget, bosses }) {
    if (!Number.isSafeInteger(budget) || budget <= 0) throw new RangeError("Invalid damage budget");
    const nodes = new Map();
    for (const row of bosses) {
      const id = Number(row.id);
      const choices = (row.choices || []).filter(f => Number.isSafeInteger(f.hp) && f.hp > 0 && f.hp <= budget)
        .map(f => ({ ...f, bossId: id, rewardKeys: whole(f.rewardKeys) })).sort((a, b) => a.hp - b.hp);
      nodes.set(id, {
        id, choices, rewards: row.rewards, stock: whole(row.stock), required: whole(row.required),
        source: Number(row.source), limit: whole(row.limit), children: [], minHp: 0, maxHp: budget,
      });
    }
    const root = { choices: [], stock: 0, children: [], steps: [], needs: [], limit: 0, minHp: 0, maxHp: 0 };
    for (const node of nodes.values()) {
      const source = node.required ? nodes.get(node.source) : null;
      if (node.required && !source) node.limit = 0;
      if (source === node) {
        node.self = true;
        node.choices.sort((a, b) => a.hp - b.hp || b.rewardKeys - a.rewardKeys);
      }
      else if (source) {
        // Never bootstrap a circular chain with keys that are not in stock.
        let parent = source;
        while (parent && parent !== node) parent = parent.parent;
        if (parent) node.limit = Math.min(node.limit, Math.floor(source.stock / node.required));
        else node.parent = source;
      }
      (node.parent || root).children.push(node);
    }
    const rewards = preparePools([...nodes.values()]);
    // Drop key constraints already covered by stock. This also separates
    // independent branches before the knapsack pass.
    function prepare(node, depth) {
      node.depth = depth;
      node.limit = node.choices.length ? Math.min(node.limit, Math.floor(budget / node.choices[0].hp)) : 0;
      const earned = Math.max(0, ...node.choices.map(f => f.rewardKeys)) * node.limit;
      for (const child of node.children) {
        child.limit = Math.min(child.limit, Math.floor((node.stock + earned) / child.required));
        prepare(child, depth + 1);
      }
      node.children = node.children.filter(child => child.limit || child.children.length);
      const needs = hp => node.children.reduce((sum, child) =>
        sum + (child.choices[0]?.hp < hp ? child.limit * child.required : 0), 0);
      if (!node.self && node.stock >= needs(Infinity)) {
        for (const child of node.children) {
          child.parent = null;
          root.children.push(child);
        }
        node.children = [];
        node.choices = node.choices.filter(f => f.pools.length);
      }
      if (!node.choices.length || (!node.children.length && !node.choices.some(f => f.pools.length))) node.limit = 0;
      if (!node.limit) node.choices = [];
      const steps = node.choices.filter(f => node.self
        ? needs(f.hp) > 0 : f.rewardKeys && needs(f.hp) > node.stock).map(f => f.hp);
      node.steps = [...new Set([...steps, Infinity])];
      node.needs = node.steps.map(needs);
      node.size = 1 + node.children.reduce((sum, child) => sum + child.size, 0);
      node.children.sort((a, b) => a.size - b.size);
    }
    for (const child of root.children.slice()) prepare(child, 1);
    root.children = root.children.filter(child => child.limit || child.children.length);
    root.children.sort((a, b) => (b.choices.at(-1)?.hp || 0) - (a.choices.at(-1)?.hp || 0));
    function solve() {
      const graph = buildGraph(root, budget, rewards);
      if (!graph.length) return null;
      const result = optimize(graph, budget);
      if (!result.split) return result;
      graph.length = 0;
      const { bossId, cut } = result.split;
      const boss = nodes.get(bossId);
      const { minHp, maxHp } = boss;
      boss.maxHp = cut;
      const left = solve();
      boss.maxHp = maxHp;
      boss.minHp = cut + 1;
      const right = solve();
      boss.minHp = minHp;
      return left && (!right || compare(left, right) >= 0) ? left : right;
    }
    const best = solve();
    const fights = collectFights(best);
    fights.sort((a, b) => a.hp - b.hp || nodes.get(a.bossId).depth - nodes.get(b.bossId).depth || a.bossId - b.bossId);
    const counts = Array(rewards.poolCount).fill(0);
    const shares = Array(rewards.shared.length).fill(0);
    const totals = empty();
    const entries = fights.map(fight => {
      const { pools, ...entry } = fight;
      const before = shares.slice();
      const score = gain(fight, counts, shares);
      shares.forEach((share, i) => add(score, rewards.shared[i], share - before[i]));
      for (const key of stats) score[key] /= precision;
      add(totals, score);
      const node = nodes.get(entry.bossId);
      if (node.required) {
        const source = nodes.get(node.source);
        if (source.stock < node.required) throw new Error("Insufficient planned keys");
        source.stock -= node.required;
      }
      node.stock += entry.rewardKeys;
      return { ...entry, score };
    });
    return { entries, totals, budget, spent: best.hp, remaining: budget - best.hp };
  }

  return { parseBudget, buildPlan };
});
