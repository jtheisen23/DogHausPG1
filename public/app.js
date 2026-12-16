// App shell: loads the signed-in user, builds filters and tabs, keeps state in
// the URL hash (so any view can be bookmarked or shared), and renders views.

import { disposeCharts, rethemeCharts } from './js/charts.js';
import { adminView } from './js/admin.js';
import * as views from './js/views.js';
import { compareRange, COMPARES, daysBetween, fmtDateLong, fmtRange, h, localToday, PRESETS, presetRange } from './js/util.js';

const TABS = [
  { id: 'overview', label: 'Overview', section: 'sales', render: views.overview },
  { id: 'locations', label: 'Compare locations', section: 'sales', render: views.locations },
  { id: 'mix', label: 'Sales mix', section: 'sales', render: views.mix },
  { id: 'discounts', label: 'Discounts & comps', section: 'discounts', render: views.discounts },
  { id: 'labor', label: 'Labor', section: 'labor', render: views.labor },
  { id: 'items', label: 'Menu items', section: 'items', render: views.items },
  { id: 'kitchen', label: 'Kitchen', section: 'kitchen', render: views.kitchen },
  { id: 'sevenshifts', label: '7shifts', section: 'sevenshifts', render: views.sevenShifts },
  { id: 'admin', label: 'Admin', admin: true, render: adminView },
];

const $ = (id) => document.getElementById(id);
let user;
let allLocations = [];
let state;
let renderSeq = 0;

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
async function request(path, opts = {}) {
  const res = await fetch(path, { credentials: 'same-origin', ...opts, headers: { Accept: 'application/json', ...(opts.headers || {}) } });
  let body = null;
  try { body = await res.json(); } catch { /* non-JSON (e.g. Access login page) */ }
  if (!res.ok) {
    const err = new Error(body?.error || (res.status === 401 ? 'Your session expired — reload the page to sign in again.' : `Request failed (${res.status})`));
    err.status = res.status;
    throw err;
  }
  if (!body) throw new Error('Unexpected response — reload the page to sign in again.');
  return body;
}

function queryParams(extra) {
  const q = resolvedPeriods();
  const p = new URLSearchParams({ start: q.current.start, end: q.current.end, locations: state.locs.join(',') });
  if (q.compare) { p.set('cstart', q.compare.start); p.set('cend', q.compare.end); }
  for (const [k, v] of Object.entries(extra || {})) p.set(k, v);
  return p;
}

// ---------------------------------------------------------------------------
// State <-> URL hash
// ---------------------------------------------------------------------------
function defaultGrain(period) {
  const days = daysBetween(period.start, period.end) + 1;
  return days <= 45 ? 'day' : days <= 200 ? 'week' : 'month';
}

function readState() {
  const p = new URLSearchParams(location.hash.slice(1));
  const allowedTabs = visibleTabs().map((t) => t.id);
  const ids = allLocations.map((l) => l.id);
  const s = {
    tab: allowedTabs.includes(p.get('tab')) ? p.get('tab') : allowedTabs[0],
    preset: PRESETS.some(([k]) => k === p.get('preset')) ? p.get('preset') : 'last7',
    start: p.get('start') || '',
    end: p.get('end') || '',
    cmp: COMPARES.some(([k]) => k === p.get('cmp')) ? p.get('cmp') : null,
    cstart: p.get('cstart') || '',
    cend: p.get('cend') || '',
    grain: ['day', 'week', 'month'].includes(p.get('grain')) ? p.get('grain') : null,
    locs: (p.get('loc') || '').split(',').filter((x) => ids.includes(x)),
  };
  if (!s.locs.length) s.locs = ids;
  if (s.preset === 'custom' && !(s.start && s.end)) {
    Object.assign(s, presetRange('last7'));
  }
  if (!s.grain) s.grain = defaultGrain(s.preset === 'custom' ? s : presetRange(s.preset));
  if (!s.cmp) s.cmp = defaultCompare(s.preset === 'custom' ? s : presetRange(s.preset));
  return s;
}

/**
 * "Same period last year" only means something once every store has a year of
 * sales. Until then last year is mostly empty, so default to the same days previous week.
 */
function defaultCompare(current) {
  const firsts = allLocations.map((l) => l.first_sales_date);
  if (!current?.start || !firsts.length || firsts.some((d) => !d)) return 'prev';
  const lastYearStart = compareRange('yoy364', current).start;
  return firsts.every((d) => d <= lastYearStart) ? 'yoy364' : 'prev';
}

function writeState() {
  const p = new URLSearchParams({ tab: state.tab, preset: state.preset, cmp: state.cmp, grain: state.grain });
  if (state.preset === 'custom') { p.set('start', state.start); p.set('end', state.end); }
  if (state.cmp === 'custom') { p.set('cstart', state.cstart); p.set('cend', state.cend); }
  if (state.locs.length !== allLocations.length) p.set('loc', state.locs.join(','));
  history.replaceState(null, '', `#${p}`);
}

function resolvedPeriods() {
  const current = state.preset === 'custom' ? { start: state.start, end: state.end } : presetRange(state.preset);
  let compare = null;
  if (state.cmp === 'custom') compare = state.cstart && state.cend ? { start: state.cstart, end: state.cend } : null;
  else if (state.cmp !== 'none') compare = compareRange(state.cmp, current);
  return { current, compare };
}

// ---------------------------------------------------------------------------
// Filters, tabs
// ---------------------------------------------------------------------------
function visibleTabs() {
  return TABS.filter((t) => (t.admin ? user.isAdmin : user.sections[t.section]));
}

function buildFilters() {
  const preset = $('f-preset');
  preset.replaceChildren(...PRESETS.map(([k, label]) => h('option', { value: k }, label)));
  const cmp = $('f-compare');
  cmp.replaceChildren(...COMPARES.map(([k, label]) => h('option', { value: k }, label)));

  preset.addEventListener('change', () => {
    state.preset = preset.value;
    if (state.preset === 'custom') {
      const cur = resolvedPeriods().current;
      state.start = state.start || cur?.start || localToday();
      state.end = state.end || cur?.end || localToday();
    }
    state.grain = defaultGrain(resolvedPeriods().current);
    update();
  });
  cmp.addEventListener('change', () => {
    state.cmp = cmp.value;
    if (state.cmp === 'custom' && !(state.cstart && state.cend)) {
      const guess = compareRange('yoy364', resolvedPeriods().current);
      state.cstart = guess.start;
      state.cend = guess.end;
    }
    update();
  });
  for (const [id, key] of [['f-start', 'start'], ['f-end', 'end'], ['f-cstart', 'cstart'], ['f-cend', 'cend']]) {
    $(id).addEventListener('change', (e) => {
      state[key] = e.target.value;
      const a = key.startsWith('c') ? 'cstart' : 'start';
      const b = key.startsWith('c') ? 'cend' : 'end';
      if (state[a] && state[b] && state[a] > state[b]) state[key === a ? b : a] = state[key];
      update();
    });
  }
  $('f-grain').addEventListener('change', (e) => { state.grain = e.target.value; update(); });

  buildLocationPicker();

  // Phones: filters fold behind a summary button.
  $('filters-toggle').addEventListener('click', () => setFiltersOpen(!$('filters').classList.contains('open')));
}

function setFiltersOpen(open) {
  $('filters').classList.toggle('open', open);
  $('filters-toggle').setAttribute('aria-expanded', String(open));
  $('filters-toggle-text').textContent = open ? 'Done' : 'Filters';
}

// ---------------------------------------------------------------------------
// Location dropdown: "All locations" first, then each location. Clicking a
// name shows only that location; its checkbox adds it to or removes it from
// the selection, so several can still be combined.
// ---------------------------------------------------------------------------
const locColor = (l) => `var(--s${(l.colorIndex % 8) + 1})`;
const allLocationIds = () => allLocations.map((l) => l.id);
let locPicker = null;

function locSummary() {
  if (state.locs.length === allLocations.length) return 'All locations';
  if (state.locs.length === 1) return allLocations.find((l) => l.id === state.locs[0])?.name || state.locs[0];
  return `${state.locs.length} locations`;
}

function buildLocationPicker() {
  const root = $('f-locations');
  if (allLocations.length < 2) { $('f-locations-field').hidden = true; return; }

  const button = h('button', {
    type: 'button', class: 'select-btn', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-controls': 'f-loc-menu',
    onclick: () => (menu.hidden ? open() : close()),
    onkeydown: (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); open(); } },
  });
  const choose = (locs) => { state.locs = locs; close(true); update(); };
  const allBtn = h('button', { type: 'button', class: 'loc-option loc-all', onclick: () => choose(allLocationIds()) },
    h('span', { class: 'tick', 'aria-hidden': 'true' }), 'All locations');
  const rows = allLocations.map((l) => {
    const cb = h('input', {
      type: 'checkbox',
      'aria-label': `Include ${l.name}`,
      onchange: () => {
        const ids = cb.checked ? [...state.locs, l.id] : state.locs.filter((x) => x !== l.id);
        if (!ids.length) { cb.checked = true; return; } // keep at least one
        state.locs = allLocationIds().filter((x) => ids.includes(x));
        update();
      },
    });
    const name = h('button', { type: 'button', class: 'loc-option', title: `Show only ${l.name}`, onclick: () => choose([l.id]) },
      h('span', { class: 'dot', style: { '--dot': locColor(l) } }), h('span', { class: 'loc-name' }, l.name));
    return { id: l.id, cb, name, el: h('div', { class: 'loc-row' }, h('label', { class: 'loc-check' }, cb), name) };
  });
  const menu = h('div', { class: 'loc-menu', id: 'f-loc-menu', hidden: true, onkeydown: (e) => {
    const items = [allBtn, ...rows.map((r) => r.name)];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = i < 0 ? 0 : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next].focus();
    }
  } },
  allBtn,
  h('div', { class: 'loc-sep', role: 'separator' }),
  rows.map((r) => r.el),
  h('div', { class: 'loc-hint muted small' }, 'Click a name to show only it · tick boxes to combine'));

  function open() {
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    (state.locs.length === allLocations.length ? allBtn : rows.find((r) => state.locs.includes(r.id))?.name || allBtn).focus();
  }
  function close(focusButton) {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (focusButton) button.focus();
  }
  document.addEventListener('pointerdown', (e) => { if (!root.contains(e.target)) close(); });
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(true); });
  root.addEventListener('focusout', (e) => { if (e.relatedTarget && !root.contains(e.relatedTarget)) close(); });

  root.replaceChildren(button, menu);
  locPicker = { button, allBtn, rows };
}

function syncLocationPicker() {
  if (!locPicker) return;
  const { button, allBtn, rows } = locPicker;
  const all = state.locs.length === allLocations.length;
  const selected = allLocations.filter((l) => state.locs.includes(l.id));
  allBtn.setAttribute('aria-pressed', String(all));
  for (const r of rows) {
    const on = state.locs.includes(r.id);
    r.cb.checked = on;
    r.cb.disabled = on && state.locs.length === 1; // the last one can't be unticked
    r.name.setAttribute('aria-pressed', String(!all && state.locs.length === 1 && on));
  }
  const dots = all ? null : h('span', { class: 'dots', 'aria-hidden': 'true' },
    selected.slice(0, 4).map((l) => h('span', { class: 'dot', style: { '--dot': locColor(l) } })));
  button.replaceChildren(...[dots, h('span', { class: 'select-btn-text' }, locSummary()), h('span', { class: 'caret', 'aria-hidden': 'true' }, '▾')].filter(Boolean));
  button.title = selected.map((l) => l.name).join(', ');
  button.setAttribute('aria-label', `Locations: ${all ? 'all' : selected.map((l) => l.name).join(', ')}`);
}

function syncFilters() {
  $('f-preset').value = state.preset;
  $('f-compare').value = state.cmp;
  $('f-grain').value = state.grain;
  $('f-custom').hidden = state.preset !== 'custom';
  $('f-ccustom').hidden = state.cmp !== 'custom';
  $('f-start').value = state.start;
  $('f-end').value = state.end;
  $('f-cstart').value = state.cstart;
  $('f-cend').value = state.cend;
  syncLocationPicker();
  const { current, compare } = resolvedPeriods();
  $('period-label').replaceChildren(...[
    h('div', {}, h('b', {}, fmtRange(current))),
    compare ? h('div', {}, `vs ${fmtRange(compare)}`) : null,
  ].filter(Boolean));
  const presetLabel = state.preset === 'custom' ? 'Custom dates' : PRESETS.find(([k]) => k === state.preset)?.[1];
  $('filters-summary-main').textContent = allLocations.length > 1 ? `${presetLabel} · ${locSummary()}` : presetLabel;
  $('filters-summary-sub').textContent = current?.start ? `${fmtRange(current)}${compare ? ` vs ${fmtRange(compare)}` : ''}` : 'Pick a start and end date';
  // Filters don't apply on the admin tab.
  $('filters').hidden = state.tab === 'admin';
}

function buildTabs() {
  const tabs = $('tabs');
  tabs.replaceChildren(...visibleTabs().map((t) =>
    h('button', {
      class: 'tab', role: 'tab', type: 'button', dataset: { id: t.id },
      onclick: () => {
        if (state.tab === t.id) return;
        state.tab = t.id;
        setFiltersOpen(false);
        // The tabs stay on screen while scrolling, so a new tab can be opened
        // from far down the page: start it at the top of its content.
        const top = $('topbar').offsetHeight;
        if (window.scrollY > top) window.scrollTo({ top });
        update();
      },
    }, t.label)));
  tabs.addEventListener('scroll', syncTabFades, { passive: true });
  window.addEventListener('resize', syncTabFades);
}

/** Fades the tab strip's edge where more tabs are scrolled out of view (phones). */
function syncTabFades() {
  const tabs = $('tabs');
  tabs.classList.toggle('fade-l', tabs.scrollLeft > 4);
  tabs.classList.toggle('fade-r', tabs.scrollLeft + tabs.clientWidth < tabs.scrollWidth - 4);
}

function syncTabs() {
  const tabs = $('tabs');
  let active = null;
  for (const b of tabs.children) {
    const on = b.dataset.id === state.tab;
    b.setAttribute('aria-selected', String(on));
    if (on) active = b;
  }
  // Keep the selected tab visible in the scrolling tab strip.
  if (active && (active.offsetLeft < tabs.scrollLeft || active.offsetLeft + active.offsetWidth > tabs.scrollLeft + tabs.clientWidth)) {
    tabs.scrollLeft = Math.max(0, active.offsetLeft - 24);
  }
  syncTabFades();
}

/**
 * The controls bar sticks to the top of the screen: it gets a shadow once the
 * header has scrolled away, and cards scrolled into view stop below it.
 */
function initStickyControls() {
  const controls = $('controls');
  new IntersectionObserver(([e]) => controls.classList.toggle('stuck', !e.isIntersecting)).observe($('topbar'));
  new ResizeObserver(() => document.documentElement.style.setProperty('--controls-h', `${controls.offsetHeight}px`)).observe(controls);
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------
function update() {
  writeState();
  syncFilters();
  syncTabs();
  render();
}

/**
 * A period that starts before the earliest loaded day (while the backfill
 * runs, or before its FROM date) would show understated totals and inflated
 * changes, so say so instead of letting the numbers mislead.
 */
function historyWarning({ current, compare }) {
  const firsts = allLocations
    .filter((l) => state.locs.includes(l.id))
    // A store whose data starts on its first sales day (startDate) isn't missing history.
    .filter((l) => !(l.first_sales_date && l.first_business_date >= l.first_sales_date))
    .map((l) => l.first_business_date)
    .filter(Boolean)
    .sort();
  const loadedFrom = firsts[firsts.length - 1]; // the location with the least history
  if (!loadedFrom) return null;
  const partial = [];
  if (current.start < loadedFrom) partial.push('the selected dates');
  if (compare && compare.start < loadedFrom) partial.push('the comparison dates');
  if (!partial.length) return null;
  return h('div', { class: 'notice' },
    h('b', {}, `Data starts ${fmtDateLong(loadedFrom)}. `),
    `Totals and changes for ${partial.join(' and ')} are incomplete because earlier days aren't in the dashboard yet.`);
}

/** Says which selected stores hadn't opened yet during the comparison dates, so a flat comparison isn't mistaken for missing data. */
function openingNotice({ compare }) {
  if (!compare) return null;
  const late = allLocations.filter((l) => state.locs.includes(l.id) && l.first_sales_date && l.first_sales_date > compare.start);
  if (!late.length) return null;
  const names = late.map((l) => `${l.name} (first sales ${fmtDateLong(l.first_sales_date)})`).join(', ');
  return h('div', { class: 'notice' },
    h('b', {}, 'Not open for all of the comparison dates: '),
    `${names}. Their comparison numbers are $0 before they opened.`,
    state.cmp === 'prev' ? '' : ' For a like-for-like comparison, compare to the same days previous week.');
}

async function render() {
  const seq = ++renderSeq;
  const view = $('view');
  const tab = TABS.find((t) => t.id === state.tab);
  const periods = resolvedPeriods();
  view.classList.add('loading');

  if (!periods.current?.start || !periods.current?.end) {
    view.classList.remove('loading');
    view.replaceChildren(h('div', { class: 'empty' }, 'Pick a start and end date.'));
    return;
  }

  const ctx = {
    user,
    q: { ...periods, locations: state.locs, grain: state.grain },
    loc: (id) => allLocations.find((l) => l.id === id) || { id, name: id, colorIndex: 0 },
    api: (path, extra, opts = {}) => request(opts.noQuery ? path : `${path}?${queryParams(extra)}`),
    post: (path, body) => request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    del: (path) => request(path, { method: 'DELETE' }),
    rerender: () => render(),
  };

  try {
    const node = await tab.render(ctx);
    if (seq !== renderSeq) return; // a newer render started
    disposeCharts();
    const notices = tab.id === 'admin' ? [] : [historyWarning(periods), openingNotice(periods)].filter(Boolean);
    view.replaceChildren(...notices, node);
  } catch (err) {
    if (seq !== renderSeq) return;
    disposeCharts();
    view.replaceChildren(h('div', { class: 'error' }, err.message));
  } finally {
    if (seq === renderSeq) view.classList.remove('loading');
  }
}

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------
function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem('theme'); } catch { /* storage blocked */ }
  const buttons = [...$('theme-toggle').querySelectorAll('button')];
  const apply = (mode) => {
    // 'auto' removes the override so the page follows the device setting.
    if (mode === 'light' || mode === 'dark') document.documentElement.dataset.theme = mode;
    else delete document.documentElement.dataset.theme;
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.theme === mode));
    rethemeCharts();
  };
  apply(saved === 'light' || saved === 'dark' ? saved : 'auto');
  for (const b of buttons) {
    b.addEventListener('click', () => {
      try { localStorage.setItem('theme', b.dataset.theme); } catch { /* ignore */ }
      apply(b.dataset.theme);
    });
  }
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => rethemeCharts());
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
  initTheme();
  try {
    ({ user } = await request('/api/me'));
    const { locations } = await request('/api/locations');
    allLocations = locations.map((l, i) => ({ ...l, colorIndex: i }));
  } catch (err) {
    $('filters').hidden = true;
    $('view').replaceChildren(h('div', { class: 'card error' }, err.message));
    return;
  }

  $('user-badge').replaceChildren(h('b', {}, user.name || user.email), ` · ${user.isAdmin ? 'Admin' : 'Viewer'}`);
  $('sign-out').title = `Signed in as ${user.email}`;
  const lastSync = allLocations.map((l) => l.last_synced_at).filter(Boolean).sort().pop();
  const lastDate = allLocations.map((l) => l.last_business_date).filter(Boolean).sort().pop();
  const when = (iso) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  if (lastDate) {
    // Yesterday is only final once re-synced after the day ended; until then
    // late orders (the dinner rush) may be missing.
    const withYesterday = allLocations.filter((l) => l.yesterday_synced_at);
    const final = withYesterday.length && withYesterday.every((l) => l.yesterday_complete);
    const pending = withYesterday.length && !final;
    const yesterdayNote = !withYesterday.length ? '' : final ? ' · yesterday final ✓' : ' · yesterday not final yet';
    const el = $('freshness');
    el.textContent = `Data through ${fmtDateLong(lastDate)}${lastSync ? ` · synced ${when(lastSync)}` : ''}${yesterdayNote}`;
    el.title = pending
      ? `Yesterday's late orders may still be missing (last updated ${when(withYesterday.map((l) => l.yesterday_synced_at).sort()[0])}).`
      : el.textContent;
  }

  if (!allLocations.length && !user.isAdmin) {
    $('filters').hidden = true;
    $('view').replaceChildren(h('div', { class: 'card empty' }, 'Your account has no locations assigned yet. Ask an admin to grant access.'));
    return;
  }

  state = readState();
  buildFilters();
  buildTabs();
  initStickyControls();
  window.addEventListener('hashchange', () => {
    state = readState();
    syncFilters();
    syncTabs();
    render();
  });
  await new Promise((r) => (window.echarts ? r() : window.addEventListener('load', r, { once: true })));
  update();
}

boot();
