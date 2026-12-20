// active Chart.js instances so we can update periods and theme in place
const dyslinksCharts = {
  visits: null,
  referrers: null,
  browsers: null,
  os: null,
};

let currentStatsPeriod = "day";
let activeMapPath = null;
let cachedMapTooltip = null;
let cachedTooltipHalfWidth = 40;
let mapTooltipRafId = 0;
let pendingTooltipX = 0;
let pendingTooltipY = 0;
let cachedMapPathsFragment = null;
let mapLoadPromise = null;

const CHART_FONT_FAMILY = "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";

function prefersReducedMotion() {
  return Boolean(typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

function getChartTheme() {
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  return {
    isDark,
    accent: isDark ? "rgb(139, 124, 248)" : "rgb(124, 107, 246)",
    accentRgb: isDark ? "139, 124, 248" : "124, 107, 246",
    tooltipBg: isDark ? "rgba(25, 25, 34, 0.96)" : "rgba(255, 255, 255, 0.96)",
    tooltipTitle: isDark ? "#f4f4f5" : "#18181b",
    tooltipBody: isDark ? "#a69bff" : "#5b46d9",
    tooltipBorder: isDark ? "#2c2c38" : "#e4e4e7",
    tickColor: isDark ? "#8e8e9a" : "#71717a",
    gridColor: isDark ? "rgba(34, 34, 41, 0.85)" : "rgba(228, 228, 231, 0.75)",
    legendColor: isDark ? "#d4d4d8" : "#3f3f46",
  };
}

function getTooltipOptions(theme, enabled = true) {
  return {
    enabled,
    backgroundColor: theme.tooltipBg,
    titleColor: theme.tooltipTitle,
    titleFont: { family: CHART_FONT_FAMILY, weight: "600", size: 12 },
    bodyFont: { family: CHART_FONT_FAMILY, weight: "600", size: 13 },
    bodyColor: theme.tooltipBody,
    padding: 10,
    cornerRadius: 8,
    borderColor: theme.tooltipBorder,
    borderWidth: 1,
    displayColors: false,
  };
}

function parsePeriodDataset(el, period) {
  if (!el || !el.dataset) return [];
  const raw = el.dataset[period || "day"];
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

// create views chart labels for a period
function createViewsChartLabel(period) {
  const now = new Date();
  const labels = [];

  if (period === "day") {
    const nowHour = now.getHours();
    for (let i = 23; i >= 0; --i) {
      let h = nowHour - i;
      if (h < 0) h = 24 + h;
      labels.push(`${String(Math.floor(h)).padStart(2, "0")}:00`);
    }
  } else if (period === "week") {
    for (let i = 6; i >= 0; --i) {
      const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      labels.push(`${date.getDate()} ${date.toLocaleString("default", { month: "short" })}`);
    }
  } else if (period === "month") {
    for (let i = 29; i >= 0; --i) {
      const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      labels.push(`${date.getDate()} ${date.toLocaleString("default", { month: "short" })}`);
    }
  } else if (period === "year") {
    for (let i = 11; i >= 0; --i) {
      const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
      labels.push(`${date.toLocaleString("default", { month: "short" })} ${date.toLocaleString("default", { year: "numeric" })}`);
    }
  }

  return labels;
}

function getVisitsMaxTicksLimitX(period) {
  return period === "year" ? 6 : period === "month" ? 15 : 12;
}

function createVisitsGradient(canvas, theme) {
  const gradient = canvas.getContext("2d").createLinearGradient(0, 0, 0, 280);
  gradient.addColorStop(0, `rgba(${theme.accentRgb}, 0.36)`);
  gradient.addColorStop(1, `rgba(${theme.accentRgb}, 0.02)`);
  return gradient;
}

// beautify browser labels
function beautifyBrowserName(name) {
  const map = {
    firefox: "Firefox",
    chrome: "Chrome",
    edge: "Edge",
    opera: "Opera",
    safari: "Safari",
    other: "Other",
    ie: "IE",
  };
  return map[name] || name;
}

// beautify OS labels
function beautifyOsName(name) {
  const map = {
    android: "Android",
    ios: "iOS",
    linux: "Linux",
    macos: "macOS",
    windows: "Windows",
    other: "Other",
  };
  return map[name] || name;
}

// create views chart
function createViewsChart(period, theme) {
  const canvas = document.querySelector("canvas.visits");
  if (!canvas) return;

  const data = parsePeriodDataset(canvas, period);
  const labels = createViewsChartLabel(period);
  canvas.setAttribute("aria-label", `Visits over the last ${period}`);

  dyslinksCharts.visits = new Chart(canvas, {
    type: "line",
    data: {
      labels,
      datasets: [{
        label: "Views",
        data,
        tension: 0.3,
        pointRadius: 2,
        pointHoverRadius: 5,
        pointBackgroundColor: theme.accent,
        fill: {
          target: "start",
        },
        backgroundColor: createVisitsGradient(canvas, theme),
        borderColor: theme.accent,
        borderWidth: 2,
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      ...(prefersReducedMotion() ? { animation: false } : {}),
      plugins: {
        legend: {
          display: false,
        },
        tooltip: getTooltipOptions(theme)
      },
      interaction: {
        intersect: false,
        mode: "index",
      },
      scales: {
        y: {
          grace: "10%",
          beginAtZero: true,
          grid: { color: theme.gridColor },
          ticks: {
            precision: 0,
            maxTicksLimit: 5,
            color: theme.tickColor
          }
        },
        x: {
          grid: { color: theme.gridColor },
          ticks: {
            maxTicksLimit: getVisitsMaxTicksLimitX(period),
            color: theme.tickColor
          }
        }
      }
    }
  });
}

// shared horizontal bar chart helper for browsers and operating systems
function createHorizontalBarChart(key, selector, labelFormatter, period, theme) {
  const canvas = document.querySelector(selector);
  if (!canvas) return;

  const data = parsePeriodDataset(canvas, period);

  dyslinksCharts[key] = new Chart(canvas, {
    type: "bar",
    data: {
      labels: data.map(function (d) { return labelFormatter(d.name); }),
      datasets: [{
        label: "Views",
        data: data.map(function (d) { return d.value; }),
        backgroundColor: `rgba(${theme.accentRgb}, 0.72)`,
        borderColor: theme.accent,
        borderWidth: 1,
        borderRadius: 6,
        barThickness: 18,
        maxBarThickness: 22,
        hoverBackgroundColor: `rgba(${theme.accentRgb}, 0.92)`,
        hoverBorderWidth: 1.5
      }]
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      ...(prefersReducedMotion() ? { animation: false } : {}),
      plugins: {
        legend: {
          display: false,
        },
        tooltip: getTooltipOptions(theme)
      },
      interaction: {
        intersect: false,
        mode: "index",
        axis: "y"
      },
      scales: {
        x: {
          grace: "10%",
          beginAtZero: true,
          grid: { color: theme.gridColor },
          ticks: {
            precision: 0,
            maxTicksLimit: 6,
            color: theme.tickColor
          }
        },
        y: {
          grid: { display: false },
          ticks: {
            autoSkip: false,
            color: theme.tickColor
          }
        }
      }
    }
  });
}

function buildReferrersChartState(rawData, theme) {
  const data = Array.isArray(rawData) ? rawData.slice() : [];
  const maxVal = data.reduce((max, item) => Math.max(max, Number(item && item.value) || 0), 1);

  return {
    labels: data.map(function (d) { return String((d && d.name) || "").replace(/\[dot\]/g, "."); }),
    values: data.map(function (d) { return Number(d && d.value) || 0; }),
    backgroundColor: data.map(function (d) {
      const val = Number(d && d.value) || 0;
      return `rgba(${theme.accentRgb}, ${Math.max((val / maxVal) - 0.15, 0.14).toFixed(2)})`;
    }),
    borderColor: `rgba(${theme.accentRgb}, 0.9)`,
    hoverBackgroundColor: `rgba(${theme.accentRgb}, 0.95)`,
    hoverBorderWidth: 2,
    tooltipEnabled: data.length > 0,
  };
}

// create referrers chart
function createReferrersChart(period, theme) {
  const canvas = document.querySelector("canvas.referrers");
  if (!canvas) return;

  const state = buildReferrersChartState(parsePeriodDataset(canvas, period), theme);

  dyslinksCharts.referrers = new Chart(canvas, {
    type: "doughnut",
    data: {
      labels: state.labels,
      datasets: [{
        label: "Views",
        data: state.values,
        backgroundColor: state.backgroundColor,
        borderWidth: 1,
        borderColor: state.borderColor,
        hoverBackgroundColor: state.hoverBackgroundColor,
        hoverBorderWidth: state.hoverBorderWidth,
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      ...(prefersReducedMotion() ? { animation: false } : {}),
      cutout: "62%",
      plugins: {
        legend: {
          position: window.innerWidth <= 640 ? "bottom" : "left",
          labels: {
            boxWidth: 14,
            boxHeight: 14,
            padding: 14,
            color: theme.legendColor,
            font: { family: CHART_FONT_FAMILY, size: 12.5 }
          }
        },
        tooltip: getTooltipOptions(theme, state.tooltipEnabled)
      }
    }
  });
}

function updateChartsPeriod(period) {
  const theme = getChartTheme();

  if (dyslinksCharts.visits) {
    const chart = dyslinksCharts.visits;
    chart.data.labels = createViewsChartLabel(period);
    chart.data.datasets[0].data = parsePeriodDataset(chart.canvas, period);
    chart.options.scales.x.ticks.maxTicksLimit = getVisitsMaxTicksLimitX(period);
    chart.canvas.setAttribute("aria-label", `Visits over the last ${period}`);
    if (typeof chart.resize === "function") chart.resize();
    chart.update("none");
  }

  if (dyslinksCharts.referrers) {
    const chart = dyslinksCharts.referrers;
    const state = buildReferrersChartState(parsePeriodDataset(chart.canvas, period), theme);
    const ds = chart.data.datasets[0];
    chart.data.labels = state.labels;
    ds.data = state.values;
    ds.backgroundColor = state.backgroundColor;
    ds.borderColor = state.borderColor;
    ds.hoverBackgroundColor = state.hoverBackgroundColor;
    ds.hoverBorderWidth = state.hoverBorderWidth;
    chart.options.plugins.tooltip = getTooltipOptions(theme, state.tooltipEnabled);
    if (typeof chart.resize === "function") chart.resize();
    chart.update("none");
  }

  const barConfigs = [
    ["browsers", beautifyBrowserName],
    ["os", beautifyOsName],
  ];
  for (let i = 0; i < barConfigs.length; i++) {
    const [key, formatter] = barConfigs[i];
    const chart = dyslinksCharts[key];
    if (!chart) continue;
    const raw = parsePeriodDataset(chart.canvas, period);
    chart.data.labels = raw.map(function (d) { return formatter(d.name); });
    chart.data.datasets[0].data = raw.map(function (d) { return d.value; });
    if (typeof chart.resize === "function") chart.resize();
    chart.update("none");
  }
}

function updateChartsTheme() {
  const theme = getChartTheme();

  if (dyslinksCharts.visits) {
    const chart = dyslinksCharts.visits;
    const ds = chart.data.datasets[0];
    ds.backgroundColor = createVisitsGradient(chart.canvas, theme);
    ds.borderColor = theme.accent;
    ds.pointBackgroundColor = theme.accent;
    chart.options.plugins.tooltip = getTooltipOptions(theme);
    chart.options.scales.y.grid.color = theme.gridColor;
    chart.options.scales.y.ticks.color = theme.tickColor;
    chart.options.scales.x.grid.color = theme.gridColor;
    chart.options.scales.x.ticks.color = theme.tickColor;
    chart.update("none");
  }

  const barKeys = ["browsers", "os"];
  for (let i = 0; i < barKeys.length; i++) {
    const chart = dyslinksCharts[barKeys[i]];
    if (!chart) continue;
    const ds = chart.data.datasets[0];
    ds.backgroundColor = `rgba(${theme.accentRgb}, 0.72)`;
    ds.borderColor = theme.accent;
    ds.hoverBackgroundColor = `rgba(${theme.accentRgb}, 0.92)`;
    chart.options.plugins.tooltip = getTooltipOptions(theme);
    chart.options.scales.x.grid.color = theme.gridColor;
    chart.options.scales.x.ticks.color = theme.tickColor;
    chart.options.scales.y.ticks.color = theme.tickColor;
    chart.update("none");
  }

  if (dyslinksCharts.referrers) {
    const chart = dyslinksCharts.referrers;
    const state = buildReferrersChartState(parsePeriodDataset(chart.canvas, currentStatsPeriod), theme);
    const ds = chart.data.datasets[0];
    ds.backgroundColor = state.backgroundColor;
    ds.borderColor = state.borderColor;
    ds.hoverBackgroundColor = state.hoverBackgroundColor;
    ds.hoverBorderWidth = state.hoverBorderWidth;
    chart.options.plugins.legend.labels.color = theme.legendColor;
    chart.options.plugins.tooltip = getTooltipOptions(theme, state.tooltipEnabled);
    chart.update("none");
  }
}

// A keyboard-readable equivalent of the hover tooltips, also usable without Chart.js.
function renderChartDetails(period) {
  const labels = createViewsChartLabel(period);
  const charts = [
    ["visits", "Visits", (_, index) => labels[index] ?? String(index + 1)],
    ["referrers", "Referrers", name => String(name || "").replace(/\[dot\]/g, ".")],
    ["browsers", "Browsers", beautifyBrowserName],
    ["os", "Operating systems", beautifyOsName],
  ];
  for (const [key, title, format] of charts) {
    const canvas = document.querySelector("canvas." + key);
    if (!canvas) continue;
    const box = canvas.parentElement;
    const data = parsePeriodDataset(canvas, period);
    const values = data.map(item => Number(key === "visits" ? item : item && item.value) || 0);
    const hasData = values.some(value => value > 0);
    box.hidden = !hasData || !dyslinksCharts[key];
    const previous = box.nextElementSibling;
    const panel = document.createElement(hasData ? "details" : "p");
    panel.className = "chart-details";
    if (hasData) {
      panel.open = box.hidden || Boolean(previous?.open);
      const summary = document.createElement("summary");
      summary.textContent = title + " by " + (key === "visits" ? "time" : "count");
      const list = document.createElement("dl");
      data.forEach((item, index) => {
        const label = document.createElement("dt");
        label.textContent = format(item && item.name, index);
        const value = document.createElement("dd");
        value.textContent = String(values[index]);
        list.append(label, value);
      });
      panel.append(summary, list);
    } else {
      panel.textContent = key === "visits" ? "No tracked visits in this period." : "No data for this period.";
    }
    if (previous?.classList.contains("chart-details")) previous.replaceWith(panel);
    else box.after(panel);
  }
}

function changeStatsPeriod(event) {
  const btn = event.currentTarget || (event.target.closest ? event.target.closest("button[data-period]") : event.target);
  const period = btn && btn.dataset ? btn.dataset.period : null;
  if (!period) return;
  currentStatsPeriod = period;

  const periodItems = document.querySelectorAll("#stats .stats-period [data-period]");
  const buttons = document.querySelectorAll("#stats .stats-nav .nav");
  if (!buttons || !periodItems) return;

  mapTooltipHoverOut();

  buttons.forEach(function (b) {
    const isActive = b === btn;
    b.classList.toggle("active", isActive);
    b.setAttribute("aria-pressed", isActive ? "true" : "false");
  });

  periodItems.forEach(function (el) {
    el.classList.toggle("hidden", el.dataset.period !== period);
  });

  renderChartDetails(period);
  updateChartsPeriod(period);
  ensureMapLoadedAndFeed(period);
}

// render compact country breakdown below map for small/unknown regions
function renderMapCountriesList(entries, nameById) {
  const container = document.getElementById("map-countries-list");
  if (!container) return;

  const nonZero = entries
    .filter(function (item) { return item.value > 0; })
    .toSorted(function (a, b) { return b.value - a.value; });

  if (!nonZero.length) {
    const empty = document.createElement("span");
    empty.className = "map-countries-empty";
    empty.textContent = "No country visits recorded in this period";
    container.replaceChildren(empty);
    return;
  }

  const pills = nonZero.map(function (item) {
    const code = String(item.name || "").toLowerCase();
    const label = code === "unknown"
      ? "Unknown"
      : (nameById[code] || code.toUpperCase());

    const pill = document.createElement("span");
    pill.className = "map-country-pill";

    const nameEl = document.createElement("span");
    nameEl.className = "map-country-name";
    nameEl.textContent = label;

    const countEl = document.createElement("span");
    countEl.className = "map-country-count";
    countEl.textContent = String(item.value);

    pill.append(nameEl, countEl);
    return pill;
  });

  container.replaceChildren(...pills.slice(0, 8));
  if (pills.length > 8) {
    const more = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "More countries (" + (pills.length - 8) + ")";
    more.append(summary, ...pills.slice(8));
    container.append(more);
  }
}

// fetch and parse world map SVG paths once, caching parsed nodes in memory
function loadMapSvg(mapEl) {
  if (!mapEl) return Promise.resolve();
  if (mapEl.querySelector("path")) {
    return Promise.resolve();
  }
  if (cachedMapPathsFragment) {
    mapEl.replaceChildren(cachedMapPathsFragment.cloneNode(true));
    return Promise.resolve();
  }
  const src = mapEl.dataset.mapSrc;
  if (!src) return Promise.resolve();

  if (!mapLoadPromise) {
    mapLoadPromise = fetch(src, { credentials: "same-origin" })
      .then(function (res) {
        if (!res.ok) throw new Error("Failed to load world map");
        return res.text();
      })
      .then(function (svgText) {
        const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
        const paths = doc.querySelectorAll("path");
        const fragment = document.createDocumentFragment();
        for (let i = 0; i < paths.length; i++) {
          fragment.appendChild(document.importNode(paths[i], true));
        }
        cachedMapPathsFragment = fragment;
        return fragment;
      })
      .catch(function () {
        mapLoadPromise = null;
        return null;
      });
  }

  return mapLoadPromise.then(function (fragment) {
    if (fragment && mapEl.isConnected && !mapEl.querySelector("path")) {
      mapEl.replaceChildren(fragment.cloneNode(true));
    }
  });
}

function attachMapListeners(map) {
  if (!map || map.dataset.listenersBound === "true") return;
  map.dataset.listenersBound = "true";
  map.addEventListener("pointermove", mapTooltipHoverOver);
  map.addEventListener("pointerleave", mapTooltipHoverOut);
  map.addEventListener("pointerdown", mapTooltipHoverOver);
}

function ensureMapLoadedAndFeed(period) {
  const map = document.querySelector("svg.map");
  if (!map) return;
  if (!parsePeriodDataset(map, period).some(item => item.value > 0)) {
    map.classList.add("hidden");
    renderMapCountriesList([], {});
    return;
  }
  attachMapListeners(map);
  if (map.querySelector("path")) {
    feedMapData(period);
    return;
  }
  loadMapSvg(map).then(function () {
    feedMapData(currentStatsPeriod || period);
  });
}

// add data to the map
function feedMapData(period) {
  const map = document.querySelector("svg.map");
  if (!map) return;
  attachMapListeners(map);
  const paths = map.querySelectorAll("path");

  const raw = parsePeriodDataset(map, period || "day");

  const nameById = Object.create(null);
  for (let i = 0; i < paths.length; ++i) {
    const id = String(paths[i].dataset.id || "").toLowerCase();
    if (id) {
      nameById[id] = paths[i].getAttribute("aria-label") || id.toUpperCase();
    }
  }

  const countsById = Object.create(null);
  let maxMapped = 0;
  for (let i = 0; i < raw.length; ++i) {
    const key = String(raw[i].name || "").toLowerCase();
    const val = Number(raw[i].value) || 0;
    countsById[key] = (countsById[key] || 0) + val;
    if (nameById[key] && countsById[key] > maxMapped) {
      maxMapped = countsById[key];
    }
  }

  map.classList.toggle("hidden", !maxMapped);
  const denom = maxMapped > 0 ? maxMapped : 1;

  for (let i = 0; i < paths.length; ++i) {
    const pathEl = paths[i];
    const id = String(pathEl.dataset.id || "").toLowerCase();
    const views = countsById[id] || 0;
    pathEl.dataset.views = String(views);

    const prevColor = pathEl.dataset.colorClass;
    if (prevColor) {
      pathEl.classList.remove(prevColor);
    }

    if (views > 0) {
      const nextColor = `color-${Math.min(6, Math.max(1, Math.ceil((views / denom) * 6)))}`;
      pathEl.classList.add(nextColor);
      pathEl.dataset.colorClass = nextColor;
    } else {
      delete pathEl.dataset.colorClass;
    }
  }

  const aggregatedEntries = Object.entries(countsById).map(function ([name, value]) { return { name, value }; });
  renderMapCountriesList(aggregatedEntries, nameById);
}

function getMapTooltip() {
  if (cachedMapTooltip && cachedMapTooltip.isConnected) {
    return cachedMapTooltip;
  }
  cachedMapTooltip = document.getElementById("map-tooltip");
  return cachedMapTooltip;
}

function flushTooltipPosition() {
  mapTooltipRafId = 0;
  const tooltip = getMapTooltip();
  if (!tooltip || !activeMapPath) return;
  const pad = 12;
  const halfW = cachedTooltipHalfWidth;
  const clampedX = Math.min(Math.max(pendingTooltipX, halfW + pad), window.innerWidth - halfW - pad);
  const clampedY = Math.max(pendingTooltipY, 44);
  tooltip.style.left = clampedX + "px";
  tooltip.style.top = clampedY + "px";
}

function scheduleTooltipPosition(clientX, clientY) {
  pendingTooltipX = typeof clientX === "number" ? clientX : 0;
  pendingTooltipY = typeof clientY === "number" ? clientY : 0;
  if (typeof window.requestAnimationFrame === "function") {
    if (!mapTooltipRafId) {
      mapTooltipRafId = window.requestAnimationFrame(flushTooltipPosition);
    }
  } else {
    flushTooltipPosition();
  }
}

// handle map tooltip hover (uses top-layer popover="manual" when supported)
function mapTooltipHoverOver(evt) {
  const e = evt || window.event;
  const tooltip = getMapTooltip();
  if (!tooltip || !e || !e.target) return;

  const rawTarget = e.target;
  const target = rawTarget.tagName && rawTarget.tagName.toLowerCase() === "path" && rawTarget.dataset && rawTarget.dataset.id
    ? rawTarget
    : (rawTarget.closest ? rawTarget.closest("path[data-id]") : null);

  if (!target || !target.dataset || !target.dataset.id) {
    mapTooltipHoverOut();
    return;
  }

  if (activeMapPath !== target) {
    if (activeMapPath) {
      activeMapPath.classList.remove("active");
    }
    activeMapPath = target;
    target.classList.add("active");

    const name = target.getAttribute("aria-label") || target.dataset.id.toUpperCase();
    const views = target.dataset.views || "0";
    tooltip.textContent = `${name}: ${views}`;

    if (typeof tooltip.showPopover === "function") {
      try {
        if (!tooltip.matches(":popover-open")) {
          tooltip.showPopover();
        }
      } catch (_) {
        tooltip.classList.add("visible");
      }
    } else {
      tooltip.classList.add("visible");
    }

    cachedTooltipHalfWidth = (tooltip.offsetWidth || 80) / 2;
  }

  scheduleTooltipPosition(e.clientX, e.clientY);
}

function mapTooltipHoverOut() {
  if (mapTooltipRafId && typeof window.cancelAnimationFrame === "function") {
    window.cancelAnimationFrame(mapTooltipRafId);
  }
  mapTooltipRafId = 0;

  const tooltip = getMapTooltip();
  if (tooltip) {
    if (typeof tooltip.hidePopover === "function") {
      try {
        if (tooltip.matches(":popover-open")) {
          tooltip.hidePopover();
        }
      } catch (_) {
        // ignore
      }
    }
    tooltip.classList.remove("visible");
  }
  if (activeMapPath) {
    activeMapPath.classList.remove("active");
    activeMapPath = null;
  }
}

window.addEventListener("scroll", mapTooltipHoverOut, { passive: true });
document.addEventListener("keydown", function (evt) {
  if (evt.key === "Escape" && activeMapPath) {
    mapTooltipHoverOut();
  }
});
document.addEventListener("pointerdown", function (evt) {
  if (activeMapPath && (!evt.target || !evt.target.closest || !evt.target.closest("svg.map"))) {
    mapTooltipHoverOut();
  }
});

function destroyCharts() {
  const keys = Object.keys(dyslinksCharts);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const chart = dyslinksCharts[key];
    if (chart) {
      try {
        chart.destroy();
      } catch (_) {
        // ignore destroy errors
      }
      dyslinksCharts[key] = null;
    }
  }
}

// create stats charts
function createCharts() {
  const activeBtn = document.querySelector("#stats .stats-nav button[aria-pressed='true']")
    || document.querySelector("#stats .stats-nav button.active");
  currentStatsPeriod = activeBtn && activeBtn.dataset && activeBtn.dataset.period ? activeBtn.dataset.period : "day";

  ensureMapLoadedAndFeed(currentStatsPeriod);
  destroyCharts();
  if (typeof Chart === "undefined") {
    renderChartDetails(currentStatsPeriod);
    return;
  }
  if (Chart.defaults && Chart.defaults.font) {
    Chart.defaults.font.family = CHART_FONT_FAMILY;
  }
  const theme = getChartTheme();
  createViewsChart(currentStatsPeriod, theme);
  createHorizontalBarChart("browsers", "canvas.browsers", beautifyBrowserName, currentStatsPeriod, theme);
  createReferrersChart(currentStatsPeriod, theme);
  createHorizontalBarChart("os", "canvas.os", beautifyOsName, currentStatsPeriod, theme);
  renderChartDetails(currentStatsPeriod);
}

// re-theme existing charts in place when user toggles dark/light mode
window.addEventListener("dyslinks:themechange", function () {
  if (document.querySelector("#stats canvas")) {
    updateChartsTheme();
  }
});

// update doughnut legend position when crossing mobile/desktop breakpoint
if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
  const mobileLegendQuery = window.matchMedia("(max-width: 640px)");
  const syncReferrersLegend = function () {
    const chart = dyslinksCharts.referrers;
    if (!chart || !chart.options?.plugins?.legend) return;
    const nextPos = mobileLegendQuery.matches ? "bottom" : "left";
    if (chart.options.plugins.legend.position !== nextPos) {
      chart.options.plugins.legend.position = nextPos;
      chart.update("none");
    }
  };
  if (typeof mobileLegendQuery.addEventListener === "function") {
    mobileLegendQuery.addEventListener("change", syncReferrersLegend);
  }
}

// Strict-CSP HTMX hooks & delegated stats UI listeners
document.addEventListener("htmx:configRequest", function (evt) {
  if (evt.target && evt.target.id === "stats-section") {
    const params = typeof getQueryParams === "function" ? getQueryParams() : {};
    const id = typeof params.id === "string" ? params.id.trim() : "";
    if (!id) {
      evt.preventDefault();
      evt.target.innerHTML =
        '<div class="stats-error">' +
          '<p role="alert">ID is invalid.</p>' +
          '<div class="stats-back-to-home"><a class="back-to-home" href="/">← Back to homepage</a></div>' +
        "</div>";
      return;
    }
    evt.detail.path = "/api/links/" + encodeURIComponent(id) + "/stats";
  }
});

document.addEventListener("htmx:afterSwap", function (evt) {
  if (evt.target && evt.target.id === "stats-section") {
    mapTooltipHoverOut();
    cachedMapTooltip = null;
    if (typeof formatDateHour === "function") formatDateHour("#stats .last-update-value");
    createCharts();
  }
});

document.addEventListener("click", function (evt) {
  const btn = evt.target && evt.target.closest ? evt.target.closest("[data-action='stats-period']") : null;
  if (btn) {
    changeStatsPeriod({ currentTarget: btn, target: evt.target });
  }
});
