(function (root) {
  "use strict";
  const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
  const numberFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
  const shortFormat = new Intl.NumberFormat("ru-RU", { notation: "compact", maximumFractionDigits: 1 });
  const format = (value) => numberFormat.format(Number(value) || 0);
  const timeFormat = new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" });
  const dateFormat = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const dayFormat = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", year: "numeric" });
  const date = (value, full = false) => (full ? dateFormat : timeFormat).format(new Date(value));
  const METRICS = {
    bossDamage: "Общий урон за интервал", cumulativeBossDamage: "Накопленный общий урон",
    damage: "Личный урон за интервал", cumulativeDamage: "Накопленный личный урон",
  };
  const labels = { bossDamage: "Общий урон", damage: "Личный урон" };
  const sums = { bossDamage: "cumulativeBossDamage", damage: "cumulativeDamage" };
  const baseMetric = (metric) => Object.keys(sums).find((key) => sums[key] === metric) || metric;
  const bossName = (boss) => boss.title || `Босс № ${boss.bossId ?? "?"}`;
  const modeName = (mode) => ({ pacansky: "Пацанский", blotnoy: "Блатной", avtoritetny: "Авторитетный", vorovskoy: "Воровской", odin: "В одного", brigade: "Бригадный" }[mode] || mode || "");
  const hasData = (report) => Boolean(report.bosses?.length || report.timeline?.length || report.summary?.battles);
  const hasHealth = (row) => row?.progressIntervals > 0 || row?.bossDamage > 0;
  const known = (row, key) => {
    if (key === "bossDamage") return hasHealth(row);
    if (key === "damage" && (row.damage == null || !row.damage && row.unknownDamageHits)) return false;
    return true;
  };
  const approximate = (row, key) => key === "bossDamage" && row.estimatedFinishDamage > 0
    || key === "cumulativeBossDamage" && row.cumulativeEstimatedFinishDamage > 0;
  const valueText = (row, key) => known(row, key) ? (approximate(row, key) ? "≈ " : "") + format(row[key]) : "—";

  function metrics(report, metric, titles = {}) {
    const { summary, previous } = report;
    if (!summary || !hasData(report)) return "";
    const hasPrevious = previous && (previous.damage || previous.bossDamage || previous.hits || previous.started || previous.completed || previous.surrendered);
    return Object.entries(labels).map(([key, label]) => {
      const current = summary[key];
      const active = key === baseMetric(metric);
      const comparable = hasPrevious && known(summary, key) && known(previous, key);
      const delta = comparable ? Math.round(current - previous[key]) : null;
      const change = !comparable ? key === "bossDamage" && !hasHealth(summary) ? "Нет замеров HP" : "Нет сравнения"
        : !delta ? "Без изменений" : (delta > 0 ? "+" : "−") + format(Math.abs(delta));
      const periodName = report.comparison?.partialDay ? "Вчера к этому времени" : "Предыдущий период";
      const title = [titles[key] || label, comparable && periodName + " — " + valueText(previous, key)].filter(Boolean).join(". ");
      const suffix = report.comparison?.partialDay ? " к тому же времени вчера" : " к прошлому периоду";
      const estimate = comparable && (approximate(summary, key) || approximate(previous, key));
      return `<button type="button" class="history-metric" data-history-metric="${key}" aria-pressed="${active}" title="${escape(title)}">
        <span>${label}</span><strong>${valueText(summary, key)}</strong>
        <small class="${delta > 0 ? "gain" : delta < 0 ? "loss" : ""}">${estimate && delta ? "≈ " : ""}${change}${delta ? suffix : ""}</small>
      </button>`;
    }).join("");
  }

  function intervalValue(report, bucket, key) {
    if (key === "cumulativeBossDamage" && !hasHealth(report.summary)) return "—";
    if (key === "cumulativeDamage" && report.summary && !known(report.summary, "damage")) return "—";
    if (key === "bossDamage" && !hasHealth(bucket)) {
      const active = bucket.damage || bucket.hits || bucket.started || bucket.completed || bucket.surrendered;
      if (active || !hasHealth(report.summary)) return "—";
    }
    if (key === "damage" && !known(bucket, key)) return "—";
    return (approximate(bucket, key) ? "≈ " : "") + format(bucket[key]);
  }

  function pointLabel(report, metric, index) {
    const bucket = report.buckets[index];
    const end = Date.parse(bucket.at) + (report.bucketMs || 0);
    const time = date(bucket.at, true) + (report.bucketMs ? " – " + date(Math.min(end, Date.parse(report.to) || end)) : "");
    const tooltip = `${time} · ${METRICS[metric]} · ${intervalValue(report, bucket, metric)}`;
    return { time, tooltip };
  }

  function readout(report, metric, index) {
    const bucket = report.buckets[index];
    const { time } = pointLabel(report, metric, index);
    const values = [["bossDamage", "Общий"], ["damage", "Личный"]];
    const stamp = report.period === "daily" && report.bucketMs === 3600000
      ? `<button type="button" data-history-hour="${index}" title="Открыть этот час с шагом в две минуты">${escape(time)} · подробнее ↗</button>`
      : `<time>${escape(time)}</time>`;
    return stamp + values.map(([key, label]) => {
      const selected = baseMetric(metric) === key;
      const cumulative = metric.startsWith("cumulative");
      const text = intervalValue(report, bucket, cumulative ? sums[key] : key);
      return `<span class="${selected ? "is-current" : ""}">${label}${cumulative ? " Σ" : ""} <b>${text}</b></span>`;
    }).join("");
  }

  function chart(report, metric = "bossDamage", selectedIndex) {
    if (!Object.hasOwn(METRICS, metric)) metric = "bossDamage";
    const buckets = report.buckets || [];
    if (!buckets.length) return "";
    const cumulative = metric.startsWith("cumulative");
    const values = buckets.map((bucket) => Math.max(0, Number(bucket[metric]) || 0));
    const peak = Math.max(...values);
    const selected = Number.isInteger(selectedIndex) && selectedIndex >= 0 && selectedIndex < buckets.length
      ? selectedIndex : cumulative ? values.length - 1 : values.indexOf(peak);
    const unit = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, peak / 4))));
    const max = Math.max(4, Math.ceil(peak / (4 * unit)) * 4 * unit);
    const step = 1000 / buckets.length;
    const x = (index) => (index + 0.5) * step;
    const y = (index) => 200 - values[index] / max * 200;
    const scale = [4, 3, 2, 1, 0].map((n) => `<span style="bottom:${n * 25}%">${escape(shortFormat.format(n * max / 4))}</span>`).join("");
    const grid = [0, 50, 100, 150, 200].map((line) => `<line x1="0" x2="1000" y1="${line}" y2="${line}" class="history-grid-line"/>`).join("");
    const points = buckets.map((_, i) => `${x(i)},${y(i)}`).join(" ");
    const line = cumulative ? `<polyline points="${points}" vector-effect="non-scaling-stroke" class="history-chart-line"/>` : "";
    const bars = buckets.map((bucket, i) => {
      const height = values[i] ? Math.max(2, 200 - y(i)) : 0;
      const shape = cumulative
        ? `<ellipse cx="${x(i)}" cy="${y(i)}" rx="${step * 0.105}" ry="3.5" class="history-chart-dot"/>`
        : `<rect x="${x(i) - step * .36}" y="${200 - height}" width="${step * .72}" height="${height}" rx="3" class="history-chart-bar"/>`;
      return `<g data-history-point="${i}" class="${i === selected ? "is-current" : ""}">
        <rect x="${i * step}" y="-5" height="216" width="${step}" class="history-column"/>${shape}</g>`;
    }).join("");
    const ticks = Math.min(4, buckets.length);
    const axis = Array.from({ length: ticks + 1 }, (_, i) => {
      const index = Math.round(i * buckets.length / ticks);
      const at = buckets[index]?.at || report.chartEnd || report.to || buckets.at(-1).at;
      return `<span style="left:${100 * index / buckets.length}%">${escape(date(at, report.period === "weekly"))}</span>`;
    }).join("");
    return `<div class="history-chart-card" data-series="${baseMetric(metric)}">
      <div class="history-plot"><div class="history-scale">${scale}</div>
        <svg class="history-chart" viewBox="0 0 1000 200" preserveAspectRatio="none" tabindex="0" role="slider"
          aria-label="${escape(METRICS[metric])}" aria-valuemin="0" aria-valuemax="${buckets.length - 1}" aria-valuenow="${selected}"
          aria-valuetext="${escape(pointLabel(report, metric, selected).tooltip)}">${grid}${line}${bars}</svg>
        <div class="history-x-axis">${axis}</div>
      </div>
      <div class="history-readout">
        <button type="button" data-point-shift="-1" aria-label="Предыдущий интервал" ${selected ? "" : "disabled"}>‹</button>
        <div data-point-info>${readout(report, metric, selected)}</div>
        <button type="button" data-point-shift="1" aria-label="Следующий интервал" ${selected === values.length - 1 ? "disabled" : ""}>›</button>
      </div>
    </div>`;
  }

  function table(report, view = {}) {
    const source = report.fights || report.timeline || [];
    if (!source.length) return "";
    const fields = ["at", "bossDamage", "damage"];
    const key = fields.includes(view.sort) ? view.sort : "at";
    const limit = 12;
    const pages = Math.ceil(source.length / limit);
    const page = Math.max(0, Math.min(view.page || 0, pages - 1));
    const orderValue = row => key === "at" ? Date.parse(row.at) : row[key];
    const sorted = [...source].sort((a, b) => {
      if (known(a, key) !== known(b, key)) return known(a, key) ? -1 : 1;
      return (orderValue(b) - orderValue(a)) * (view.asc ? -1 : 1);
    });
    const data = sorted.slice(page * limit, (page + 1) * limit);
    const head = (field, label) => `<th aria-sort="${key !== field ? "none" : view.asc ? "ascending" : "descending"}"><button type="button" data-history-sort="${field}">${label}${key === field ? view.asc ? " ↑" : " ↓" : ""}</button></th>`;
    const rows = data.map(row => `<tr><td><strong>${escape(bossName(row))}</strong><small>${escape(modeName(row.mode))}</small></td>
        <td data-label="Общий урон">${valueText(row, "bossDamage")}</td>
        <td data-label="Личный урон">${valueText(row, "damage")}</td>
        <td data-label="Последняя запись">${row.at ? escape(date(row.at, true)) : "—"}</td></tr>`).join("");
    const selector = pages > 3
      ? `<select data-history-jump aria-label="Страница списка боёв">${Array.from({ length: pages }, (_, i) =>
        `<option value="${i}" ${page === i ? "selected" : ""}>${i + 1} / ${pages}</option>`).join("")}</select>`
      : `<span>${page + 1} / ${pages}</span>`;
    const controls = pages > 1 ? `<div class="history-pages"><button type="button" class="text-button" data-history-page="-1" ${page ? "" : "disabled"}>Назад</button>
      ${selector}
      <button type="button" class="text-button" data-history-page="1" ${page + 1 >= pages ? "disabled" : ""}>Далее</button></div>` : "";
    const mobileSort = source.length > 1 ? `<div class="history-mobile-sort">
        <label class="field"><span>Сортировка</span><select data-history-field>${fields.map(field =>
          `<option value="${field}" ${key === field ? "selected" : ""}>${labels[field] || "Последняя запись"}</option>`).join("")}</select></label>
        <button type="button" class="text-button" data-history-order="${key}" aria-label="Сменить порядок на ${view.asc ? "убывание" : "возрастание"}">${view.asc ? "↑" : "↓"}</button>
      </div>` : "";
    return `<div class="history-list-head"><strong>Бои за период · ${format(report.summary?.battles ?? source.length)}</strong>${controls}</div>${mobileSort}
      ${report.summary?.battles > source.length ? `<p class="inline-note">Показаны последние ${format(source.length)} боёв за период.</p>` : ""}
      <table class="data-table history-results"><thead><tr><th>Бой</th>${head("bossDamage", "Общий урон")}${head("damage", "Личный урон")}${head("at", "Последняя запись")}</tr></thead><tbody>${rows}</tbody></table>`;
  }

  function panels(report, metric = "bossDamage", view = {}) {
    const last = report.activityDays?.[0];
    const measured = report.activityDays?.find(row => row.hasBossDamage);
    const toMeasured = measured
      ? `<button type="button" class="text-button" data-history-measured="${escape(measured.day)}">К общему урону за ${escape(dayFormat.format(new Date(measured.day + "T12:00:00")))}</button>`
      : "";
    const warnings = [];
    const summary = report.summary || {};
    if (report.recordingError) warnings.push("Ошибка записи истории. " + report.recordingError.message);
    if (summary.unknownDamageHits) warnings.push("Часть личного урона не удалось измерить.");
    const covered = summary.coveredBattles ?? summary.measuredBattles;
    if (covered && covered < summary.battles) {
      warnings.push(`Данные об общем уроне есть в ${format(covered)} из ${format(summary.battles)} боёв. Остальные бои не влияют на сумму.`);
    }
    const note = warnings.length ? `<p class="history-warning">${escape(warnings.join(" "))}</p>` : "";
    if (!hasData(report)) {
      return note + `<div class="history-empty"><strong>За этот период боёв ещё нет</strong>${last
        ? `<p>Последняя запись в журнале — ${escape(dayFormat.format(new Date(last.lastAt)))}, ${date(last.lastAt)}.</p><button class="action-button" type="button" data-history-last>К последнему бою</button>${measured?.day !== last.day ? toMeasured : ""}`
        : "<p>Когда начнётся бой, здесь появятся данные об уроне.</p>"}</div>`;
    }
    const missing = baseMetric(metric) === "bossDamage" && !hasHealth(summary) && !report.buckets?.some((row) => row.bossDamage > 0);
    const plot = missing ? `<div class="history-empty"><strong>В этих боях нет замеров снижения HP</strong>
      ${summary.damage ? '<button type="button" class="text-button" data-history-metric="damage">Показать личный урон</button>' : ""}${toMeasured}</div>`
      : baseMetric(metric) === "damage" && !known(summary, "damage")
        ? '<div class="history-empty"><strong>Нет замеров личного урона</strong></div>' : chart(report, metric, view.point);
    return plot + note + `<div id="history-detail">${table(report, view)}</div>`;
  }

  function localInput(value) {
    const stamp = new Date(value);
    return new Date(stamp.getTime() - stamp.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  function calendarRange(day) {
    const from = new Date(day + "T00:00:00");
    const to = new Date(from);
    to.setDate(from.getDate() + 1);
    return { from: from.toISOString(), to: to.toISOString() };
  }

  function localDay(offset = 0, date = new Date()) {
    const stamp = new Date(date);
    stamp.setDate(stamp.getDate() + offset);
    return localInput(stamp).slice(0, 10);
  }

  function dayPreset(day) {
    return day === localDay() ? "today" : day === localDay(-1) ? "yesterday" : "calendar";
  }

  function calendarComparison(day, now = new Date()) {
    const previous = new Date(day + "T00:00:00");
    const midnight = previous.toISOString();
    previous.setDate(previous.getDate() - 1);
    const until = new Date(now);
    until.setDate(until.getDate() - 1);
    return { previousFrom: previous.toISOString(), previousTo: day === localDay(0, now) ? until.toISOString() : midnight };
  }

  function createView({ document, refresh, metricTitles, onFinishPreference }) {
    const $ = (id) => document.getElementById(id);
    const panel = document.querySelector(".friends-damage-section-card");
    const period = $("personal-history-period"), metric = $("personal-history-metric");
    const end = $("personal-history-to"), days = $("history-days");
    const finishes = $("history-include-finishes");
    const summary = $("friends-damage-summary"), content = $("friends-damage-panels");
    const view = { page: 0, returnPoint: null };
    let report = null, day = "", hour = null, exactEnd = "";
    const reset = (includeFinishes = true) => {
      hour = null;
      day = "";
      exactEnd = "";
      end.value = "";
      period.value = "daily";
      metric.value = "bossDamage";
      finishes.checked = includeFinishes;
      $("history-date-settings").open = false;
      days.replaceChildren(new Option("Выбрать дату", ""));
      days.disabled = true;
      view.page = 0;
      view.point = null;
      view.returnPoint = null;
      view.sort = null;
      view.asc = false;
      render(null);
    };
    function params() {
      const result = new URLSearchParams({ period: day ? "daily" : period.value, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
      if (finishes.checked) result.set("includeFinishes", "true");
      if (day) {
        const range = calendarRange(day);
        result.set("from", range.from);
        result.set("to", range.to);
        const comparison = calendarComparison(day);
        result.set("previousFrom", comparison.previousFrom);
        result.set("previousTo", comparison.previousTo);
      } else if (end.value) {
        result.set("to", exactEnd || new Date(end.value).toISOString());
      }
      result.set("view", "damage");
      return result;
    }
    function syncDates() {
      if (day) period.value = dayPreset(day);
      $("history-back-to-day").hidden = !hour;
      $("history-day-field").hidden = !day;
      $("history-end-field").hidden = Boolean(day);
      $("history-now").disabled = !end.value && !day;
      $("history-next").disabled = (!end.value && !day) || Date.parse(report?.to) >= Date.now();
      $("history-prev").disabled = !report;
    }
    function syncFilters() {
      const entries = report.activityDays || [];
      days.replaceChildren(new Option("Выбрать дату", ""), ...entries.map((row) => {
        const label = dayFormat.format(new Date(row.day + "T12:00:00"));
        return new Option(label + (row.hasBossDamage ? " · есть общий урон" : ""), row.day);
      }));
      if (day && !entries.some((row) => row.day === day)) days.add(new Option(dayFormat.format(new Date(day + "T12:00:00")), day));
      days.value = day;
      days.disabled = !entries.length && !day;
    }
    function renderChart() {
      if (!report) return;
      const base = baseMetric(metric.value);
      summary.innerHTML = metrics(report, metric.value, metricTitles);
      summary.hidden = !hasData(report);
      $("history-metric-bar").hidden = summary.hidden;
      $("history-sum-control").hidden = !sums[base];
      $("history-sum").checked = metric.value !== base;
      const minutes = report.bucketMs / 60000;
      const step = minutes < 60 ? minutes + " мин" : minutes / 60 + " ч";
      $("history-plot-title").textContent = METRICS[metric.value];
      $("history-step").textContent = "Шаг " + step;
      content.innerHTML = panels(report, metric.value, view);
    }
    function render(payload, error) {
      if (report?.from !== payload?.from || report?.to !== payload?.to || report?.period !== payload?.period) {
        view.page = 0;
        view.point = view.returnPoint;
      }
      view.returnPoint = null;
      report = payload;
      if (report?.comparison?.partialDay && report.buckets?.length) {
        // A calendar day in progress ends at the current hour on the plot.
        // Keep the full calendar boundaries for previous/next navigation.
        const now = Date.parse(report.generatedAt);
        const shown = report.buckets.filter((bucket) => Date.parse(bucket.at) <= now);
        if (shown.length) report = { ...report, buckets: shown, chartEnd: Date.parse(shown.at(-1).at) + report.bucketMs };
      }
      const note = $("friends-damage-note");
      const totals = $("history-totals");
      const estimate = report?.finishEstimates;
      $("history-finishes").hidden = false;
      $("history-finish-note").textContent = estimate?.damage
        ? `≈ ${format(estimate.damage)} урона по остатку HP перед наградой`
        : estimate?.previous ? "В предыдущем периоде есть оценка по остатку HP." : "";
      syncDates();
      note.classList.toggle("is-error", Boolean(error));
      if (!report) {
        note.textContent = error || "Загружаем историю боёв…";
        summary.hidden = $("history-metric-bar").hidden = true;
        summary.replaceChildren();
        content.replaceChildren();
        totals.textContent = "";
        return;
      }
      syncFilters();
      const range = day ? dayFormat.format(new Date(report.from))
        : date(report.from, true) + " — " + date(report.to, true) + " · местное время";
      note.textContent = range + (report.comparison?.partialDay ? " · к " + date(report.generatedAt) : "")
        + (estimate?.included && estimate.damage ? " · ≈ с оценкой добивания" : "");
      const until = report.comparison?.partialDay ? report.generatedAt : report.to;
      totals.textContent = "Всего до " + date(until, true) + " · общий " +
        (estimate?.included && estimate.allTime ? "≈ " : "") + (report.summary.allTimeBossDamage ? format(report.summary.allTimeBossDamage) : "—")
        + " · личный " + format(report.summary.allTimeDamage);
      renderChart();
    }
    function setDay(value) {
      hour = null;
      exactEnd = "";
      if (value || day) period.value = value ? dayPreset(value) : "daily";
      day = value;
      end.value = day ? localInput(calendarRange(day).to) : "";
      days.value = day;
      refresh();
    }
    function openHour(index) {
      if (report?.period !== "daily" || report.bucketMs !== 3600000 || !report.buckets[index]) return;
      const to = new Date(Date.parse(report.buckets[index].at) + report.bucketMs).toISOString();
      // Preserve exact seconds and the UTC offset even if the native field
      // only displays minutes or the local clock repeats an hour in autumn.
      hour = { day, end: end.value, exactEnd, index };
      exactEnd = to;
      day = days.value = "";
      period.value = "hourly";
      end.value = localInput(to);
      refresh();
      panel.scrollIntoView({ block: "start" });
    }
    function selectWindow(windowPeriod = "daily", windowMetric = "bossDamage") {
      day = days.value = end.value = exactEnd = "";
      hour = null;
      period.value = windowPeriod;
      metric.value = windowMetric;
      view.page = 0;
      view.point = view.returnPoint = null;
      view.sort = null;
      view.asc = false;
    }
    function shift(direction) {
      if (!report) return;
      if (day) {
        const nextDay = localDay(direction, day + "T12:00:00");
        setDay(nextDay > localDay() ? "" : nextDay);
        return;
      }
      const last = Date.parse(report.to);
      const next = last + direction * (last - Date.parse(report.from));
      end.value = next >= Date.now() ? "" : localInput(next);
      exactEnd = end.value ? new Date(next).toISOString() : "";
      refresh();
    }
    function inspect(index) {
      const svg = content.querySelector(".history-chart");
      if (!svg || !report) return;
      const last = report.buckets.length - 1;
      const next = Math.max(0, Math.min(last, index));
      view.point = next;
      if (Number(svg.getAttribute("aria-valuenow")) === next) return;
      svg.querySelector(".is-current")?.classList.remove("is-current");
      svg.querySelector(`[data-history-point="${next}"]`)?.classList.add("is-current");
      svg.setAttribute("aria-valuenow", next);
      svg.setAttribute("aria-valuetext", pointLabel(report, metric.value, next).tooltip);
      content.querySelector("[data-point-info]").innerHTML = readout(report, metric.value, next);
      content.querySelector('[data-point-shift="-1"]').disabled = next === 0;
      content.querySelector('[data-point-shift="1"]').disabled = next === last;
    }
    function fromPointer(event) {
      const point = event.target.closest("[data-history-point]");
      if (point) inspect(Number(point.dataset.historyPoint));
    }
    content.addEventListener("pointerover", fromPointer);
    content.addEventListener("pointerdown", fromPointer);
    content.addEventListener("keydown", (event) => {
      if (!event.target.classList.contains("history-chart")) return;
      const index = Number(event.target.getAttribute("aria-valuenow"));
      if (event.key === "Enter") {
        event.preventDefault();
        openHour(index);
        return;
      }
      const steps = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: report.buckets.length - 1 };
      if (!Object.hasOwn(steps, event.key)) return;
      event.preventDefault();
      inspect(steps[event.key]);
    });
    content.addEventListener("change", (event) => {
      if (report && event.target.matches("[data-history-jump]")) {
        view.page = Number(event.target.value);
        $("history-detail").innerHTML = table(report, view);
        content.querySelector("[data-history-jump]")?.focus({ preventScroll: true });
        return;
      }
      if (!report || !event.target.matches("[data-history-field]")) return;
      view.sort = event.target.value;
      view.page = 0;
      view.asc = false;
      $("history-detail").innerHTML = table(report, view);
      content.querySelector("[data-history-field]")?.focus({ preventScroll: true });
    });
    panel.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (!button || !report) return;
      const data = button.dataset;
      if (data.historyHour != null) openHour(Number(data.historyHour));
      if (data.historyLast != null) setDay(report.activityDays[0].day);
      if (data.historyMeasured) {
        metric.value = "bossDamage";
        setDay(data.historyMeasured);
      }
      if (data.historyMetric) {
        const key = data.historyMetric;
        metric.value = $("history-sum").checked && sums[key] ? sums[key] : key;
        renderChart();
        summary.querySelector(`[data-history-metric="${key}"]`)?.focus({ preventScroll: true });
      }
      if (data.pointShift) inspect(Number(content.querySelector(".history-chart").getAttribute("aria-valuenow")) + Number(data.pointShift));
      const sort = data.historyOrder || data.historySort;
      if (data.historyPage || sort) {
        view.page = data.historyPage ? view.page + Number(data.historyPage) : 0;
        if (sort) {
          view.asc = (view.sort || "at") === sort && !view.asc;
          view.sort = sort;
        }
        $("history-detail").innerHTML = table(report, view);
        const selector = data.historyPage ? "page" : data.historyOrder ? "order" : "sort";
        const value = data.historyPage || sort;
        $("history-detail").querySelector(`[data-history-${selector}="${value}"]`)?.focus({ preventScroll: true });
      }
    });
    $("history-sum").addEventListener("change", (event) => {
      const key = baseMetric(metric.value);
      metric.value = event.target.checked && sums[key] ? sums[key] : key;
      renderChart();
    });
    $("history-prev").addEventListener("click", () => shift(-1));
    $("history-next").addEventListener("click", () => shift(1));
    $("history-now").addEventListener("click", () => setDay(""));
    $("history-back-to-day").addEventListener("click", () => {
      if (!hour) return;
      period.value = "daily";
      day = hour.day;
      end.value = hour.end;
      exactEnd = hour.exactEnd;
      view.returnPoint = hour.index;
      hour = null;
      refresh();
    });
    $("history-custom-time").addEventListener("click", () => {
      $("history-day-field").hidden = true;
      $("history-end-field").hidden = false;
      end.focus();
    });
    end.addEventListener("blur", syncDates);
    finishes.addEventListener("change", () => {
      onFinishPreference?.(finishes.checked);
      refresh();
    });
    $("friends-damage-refresh-btn").addEventListener("click", () => refresh());
    days.addEventListener("change", () => setDay(days.value));
    metric.addEventListener("change", renderChart);
    period.addEventListener("change", () => {
      if (period.value === "today") return setDay(localDay());
      if (period.value === "yesterday") return setDay(localDay(-1));
      if (day && (day >= localDay() || period.value === "daily")) end.value = "";
      hour = null;
      day = days.value = "";
      if (!end.value) exactEnd = "";
      refresh();
    });
    end.addEventListener("change", () => {
      if (!end.validity.valid) return;
      hour = null;
      if (day) period.value = "daily";
      day = days.value = exactEnd = "";
      refresh();
    });
    return { render, reset, params, selectWindow, selectDay: () => selectWindow() };
  }

  const api = { chart, panels, metrics, table, calendarRange, calendarComparison, localDay, createView, METRICS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PbotBossHistory = api;
})(typeof window !== "undefined" ? window : globalThis);
