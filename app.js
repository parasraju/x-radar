// Static radar. Reads data/data.json only — never the X API.
// Cache-bust with ?t= so a replaced snapshot is not stuck in the browser or CDN.

export const REFRESH_INTERVAL_MS = 5 * 60 * 1000;

const AGO_TICK_MS = 30 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const SVG_NS = 'http://www.w3.org/2000/svg';

const TABS = [
  { id: 'posts', label: 'Posts' },
  { id: 'replies', label: 'Replies' },
  { id: 'comments', label: 'Comments on my posts' },
  { id: 'mentions', label: 'Mentions' },
];

const NOUNS = {
  posts: ['post', 'posts'],
  replies: ['reply', 'replies'],
  comments: ['comment', 'comments'],
  mentions: ['mention', 'mentions'],
};

const numberFormat = new Intl.NumberFormat('en-US');
const istDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const istTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const istDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const state = {
  tab: 'posts',
  sort: 'newest',
  q: '',
  waitingOnly: false,
};

let snapshot = null;
let booted = false;
let pending = null;
let lastFetchAt = 0;
let chartMode = 'activity';
let tabsReady = false;

let profileEl;
let tilesEl;
let chartEl;
let tabsEl;
let searchEl;
let sortEl;
let waitingEl;
let waitingLabel;
let feedMeta;
let feedList;
let footerEl;

export function pageBaseHref(locationHref) {
  const url = new URL(locationHref);
  const parts = url.pathname.split('/');
  const last = parts[parts.length - 1];
  if (last && last.includes('.')) parts.pop();
  let path = parts.join('/');
  if (!path.endsWith('/')) path += '/';
  if (!path.startsWith('/')) path = `/${path}`;
  url.pathname = path.replace(/\/{2,}/g, '/');
  url.search = '';
  url.hash = '';
  return url.href;
}

export function dataRequestUrl(locationHref, now = Date.now()) {
  const url = new URL('data/data.json', pageBaseHref(locationHref));
  url.searchParams.set('t', String(now));
  return url.href;
}

export function lastUpdatedLabel(generatedAt, now = Date.now()) {
  const then = new Date(generatedAt).getTime();
  if (!Number.isFinite(then)) return 'Last updated unknown';
  const elapsed = Math.max(0, now - then);
  const minutes = Math.floor(elapsed / 60000);
  if (minutes < 1) return 'Last updated less than a minute ago';
  if (minutes < 60) {
    return `Last updated ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `Last updated ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  }
  const days = Math.floor(hours / 24);
  return `Last updated ${days} ${days === 1 ? 'day' : 'days'} ago`;
}

export function refreshNow() {
  return load();
}

function init() {
  cacheDom();
  readState();
  ensureTabs();
  bindControls();
  syncControls();
  load();
  setInterval(renderUpdatedLabel, AGO_TICK_MS);
  setInterval(() => load(), REFRESH_INTERVAL_MS);
  document.addEventListener('visibilitychange', () => {
    renderUpdatedLabel();
    if (document.visibilityState === 'visible' && Date.now() - lastFetchAt >= REFRESH_INTERVAL_MS) {
      load();
    }
  });
}

function cacheDom() {
  profileEl = document.getElementById('profile');
  tilesEl = document.getElementById('tiles');
  chartEl = document.getElementById('chart');
  tabsEl = document.getElementById('tabs');
  searchEl = document.getElementById('search');
  sortEl = document.getElementById('sort');
  waitingEl = document.getElementById('waiting-only');
  waitingLabel = document.getElementById('waiting-label');
  feedMeta = document.getElementById('feed-meta');
  feedList = document.getElementById('feed-list');
  footerEl = document.getElementById('footer');
}

function readState() {
  const params = new URLSearchParams(window.location.search);
  const tab = params.get('tab');
  if (TABS.some((item) => item.id === tab)) state.tab = tab;
  const sort = params.get('sort');
  if (['newest', 'oldest', 'likes', 'impressions', 'replies'].includes(sort)) state.sort = sort;
  state.q = (params.get('q') || '').slice(0, 200);
  state.waitingOnly = params.get('waiting') === '1';
}

function syncControls() {
  searchEl.value = state.q;
  sortEl.value = state.sort;
  waitingEl.checked = state.waitingOnly;
}

function bindControls() {
  searchEl.addEventListener('input', () => {
    state.q = searchEl.value.slice(0, 200);
    writeUrl();
    renderFeed();
  });
  sortEl.addEventListener('change', () => {
    state.sort = sortEl.value;
    writeUrl();
    renderFeed();
  });
  waitingEl.addEventListener('change', () => {
    state.waitingOnly = waitingEl.checked;
    writeUrl();
    renderFeed();
  });
  for (const button of document.querySelectorAll('[data-chart]')) {
    button.addEventListener('click', () => {
      chartMode = button.dataset.chart === 'impressions' ? 'impressions' : 'activity';
      for (const peer of document.querySelectorAll('[data-chart]')) {
        peer.setAttribute('aria-pressed', peer === button ? 'true' : 'false');
      }
      renderChart();
    });
  }
}

function writeUrl() {
  const params = new URLSearchParams();
  if (state.tab !== 'posts') params.set('tab', state.tab);
  if (state.sort !== 'newest') params.set('sort', state.sort);
  if (state.q) params.set('q', state.q);
  if (state.waitingOnly) params.set('waiting', '1');
  const query = params.toString();
  const next = query ? `${window.location.pathname}?${query}` : window.location.pathname;
  const current = `${window.location.pathname}${window.location.search}`;
  if (next !== current) history.replaceState(null, '', next);
}

function load() {
  if (pending) return pending;
  pending = loadOnce().finally(() => {
    pending = null;
  });
  return pending;
}

async function loadOnce() {
  lastFetchAt = Date.now();
  const scrollY = window.scrollY;
  try {
    const response = await fetch(dataRequestUrl(window.location.href), {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`Could not load data/data.json (HTTP ${response.status}).`);
    }
    let next;
    try {
      next = await response.json();
    } catch {
      throw new Error('data/data.json is not valid JSON.');
    }
    assertSnapshot(next);
    const changed = !snapshot || JSON.stringify(snapshot) !== JSON.stringify(next);
    snapshot = next;
    if (!booted || changed) {
      render();
      if (booted) window.scrollTo(0, scrollY);
    } else {
      renderUpdatedLabel();
    }
    booted = true;
    document.body.removeAttribute('aria-busy');
    clearRefreshError();
  } catch (error) {
    if (!booted) showFatal(error);
    else showRefreshError(error);
  }
}

function assertSnapshot(data) {
  if (!data || typeof data !== 'object') throw new Error('Snapshot was empty.');
  if (!data.profile || typeof data.profile.username !== 'string') {
    throw new Error('Snapshot is missing a profile.');
  }
  for (const key of ['posts', 'comments', 'mentions']) {
    if (!Array.isArray(data[key])) throw new Error(`Snapshot is missing ${key}.`);
  }
  if (!Number.isFinite(new Date(data.generated_at).getTime())) {
    throw new Error('Snapshot time is missing.');
  }
}

function showFatal(error) {
  console.error(error);
  const banner = el('p', 'banner');
  banner.setAttribute('role', 'alert');
  let message = error && error.message ? error.message : 'Could not read the snapshot.';
  if (window.location.protocol === 'file:') {
    message += ' Open this site over HTTP. Browsers block fetch() on file:// pages.';
  }
  banner.textContent = message;
  profileEl.replaceChildren(banner);
  document.body.removeAttribute('aria-busy');
}

function showRefreshError(error) {
  console.error(error);
  const node = document.getElementById('refresh-status');
  if (!node) return;
  node.hidden = false;
  node.textContent = 'Could not refresh data/data.json. Showing the last snapshot loaded in this tab.';
}

function clearRefreshError() {
  const node = document.getElementById('refresh-status');
  if (!node) return;
  node.hidden = true;
  node.textContent = '';
}

function render() {
  renderProfile();
  renderTiles();
  renderChart();
  renderNeeds();
  renderTops();
  renderNotes();
  renderFooter();
  renderFeed();
}

function renderUpdatedLabel() {
  const node = document.getElementById('updated-label');
  if (!node || !snapshot) return;
  const text = lastUpdatedLabel(snapshot.generated_at);
  if (node.textContent !== text) node.textContent = text;
}

function renderProfile() {
  const profile = snapshot.profile;
  const metrics = profile.public_metrics || {};
  const main = el('div');
  main.append(el('p', 'kicker', 'X radar'));
  const nameRow = el('div', 'name-row');
  nameRow.append(el('h1', '', profile.name || profile.username));
  if (profile.verified) nameRow.append(verifiedBadge());
  main.append(nameRow);
  const handle = externalLink(`@${profile.username}`, profileUrl(profile.username), 'handle');
  main.append(handle);
  if (profile.description) main.append(el('p', 'bio', profile.description));
  main.append(statList(metrics));
  main.append(coverageLine());

  const side = el('div', 'profile-side');
  side.append(radarMark());
  const stamp = el('p', 'snapshot');
  stamp.append('Snapshot ');
  const time = el('time', '', formatIst(snapshot.generated_at));
  time.dateTime = snapshot.generated_at;
  stamp.append(time);
  side.append(stamp);
  const updated = el('p', 'updated', lastUpdatedLabel(snapshot.generated_at));
  updated.id = 'updated-label';
  updated.title = `generated_at ${snapshot.generated_at}`;
  side.append(updated);
  side.append(externalLink('View on X', profileUrl(profile.username), 'button'));

  profileEl.replaceChildren(buildAvatar(profile), main, side);
  document.title = `Radar · ${profile.name || profile.username} (@${profile.username})`;
}

function statList(metrics) {
  const ul = el('ul', 'stats');
  const rows = [
    [metrics.followers_count, 'follower', 'followers'],
    [metrics.following_count, 'following', 'following'],
    [metrics.tweet_count, 'post', 'posts'],
    [metrics.like_count, 'like given', 'likes given'],
  ];
  for (const [value, singular, plural] of rows) {
    const count = num0(value);
    const li = el('li');
    li.append(el('span', 'num', formatNum(count)));
    li.append(` ${count === 1 ? singular : plural}`);
    ul.append(li);
  }
  return ul;
}

function coverageLine() {
  const listed = snapshot.profile.public_metrics?.tweet_count;
  const have = snapshot.posts.length;
  const line = el('p', 'coverage');
  if (Number.isFinite(listed) && listed !== have) {
    line.classList.add('warn');
    line.textContent = `Snapshot has ${formatNum(have)} posts; the profile lists ${formatNum(listed)}.`;
  } else if (Number.isFinite(listed)) {
    line.textContent = `Snapshot includes all ${formatNum(have)} posts listed on the profile.`;
  } else {
    line.textContent = `Snapshot includes ${formatNum(have)} posts.`;
  }
  return line;
}

function renderTiles() {
  const generated = new Date(snapshot.generated_at).getTime();
  const recent = snapshot.posts.filter((post) => {
    const created = new Date(post.created_at).getTime();
    return Number.isFinite(created) && created >= generated - WEEK_MS;
  });
  const recentOriginal = recent.filter((post) => post.type !== 'reply').length;
  const recentReplies = recent.filter((post) => post.type === 'reply').length;
  const replies = snapshot.posts.filter((post) => post.type === 'reply');
  const likes = sumMetrics(snapshot.posts, 'like_count');
  const impressions = sumMetrics(snapshot.posts, 'impression_count');
  const waiting = snapshot.comments.filter((comment) => comment.replied_by_me === false);

  const weekStart = formatIst(new Date(generated - WEEK_MS).toISOString());
  tilesEl.replaceChildren(
    statTile(
      'Posts in the last 7 days',
      recent.length,
      `${formatNum(recentOriginal)} original · ${formatNum(recentReplies)} replies`,
      `Counted from ${weekStart} until this snapshot`,
    ),
    statTile(
      'Replies sent',
      replies.length,
      `${formatNum(recentReplies)} in the last 7 days`,
    ),
    statTile('Total likes', likes, 'received on his posts'),
    statTile('Total impressions', impressions, `across ${formatNum(snapshot.posts.length)} posts`),
    waitingTile(waiting.length),
  );
}

function statTile(label, value, note, title) {
  const tile = el('article', 'tile');
  if (title) tile.title = title;
  tile.append(el('p', 'tile-label', label));
  tile.append(el('p', 'tile-value num', formatNum(value)));
  tile.append(el('p', 'tile-note', note));
  return tile;
}

function waitingTile(count) {
  const tile = el('a', count ? 'tile tile-alert' : 'tile');
  tile.href = '#needs';
  tile.append(el('p', 'tile-label', 'Needs a reply'));
  tile.append(el('p', 'tile-value num', formatNum(count)));
  tile.append(el('p', 'tile-note', 'comments still waiting for his reply'));
  return tile;
}

function renderChart() {
  const days = buildDays();
  chartEl.replaceChildren();
  if (!days.length) {
    chartEl.append(el('p', 'empty', 'No posts to chart in this snapshot.'));
    return;
  }

  const scroll = el('div', 'chart-scroll');
  const tip = el('div', 'chart-tip');
  tip.hidden = true;
  const svg = drawChart(days, tip, scroll);
  scroll.append(svg, tip);
  scroll.addEventListener('mouseleave', () => {
    tip.hidden = true;
  });
  chartEl.append(scroll, legend(), chartCaption(days), daysTable(days));
}

function legend() {
  const row = el('div', 'legend');
  if (chartMode === 'impressions') {
    row.append(swatch('swatch-impressions', 'Impressions'));
    return row;
  }
  row.append(
    swatch('swatch-original', 'Original posts'),
    swatch('swatch-reply', 'Replies'),
    swatch('swatch-likes', 'Likes (line, own scale)'),
  );
  return row;
}

function swatch(className, label) {
  const item = el('span');
  const mark = el('i', className);
  item.append(mark, label);
  return item;
}

function chartCaption(days) {
  const quiet = days.filter((day) => day.originals + day.replies === 0).length;
  const note = el('p', 'chart-caption');
  if (chartMode === 'impressions') {
    note.textContent = 'Bars are impressions per day (IST). A single post can dwarf the rest; the table has the counts. ';
  } else {
    note.textContent = 'Bars are posts per day (IST), split into originals and replies. The line is likes received, on its own scale. ';
  }
  if (quiet) {
    note.append(`${formatNum(quiet)} ${quiet === 1 ? 'day has' : 'days have'} no posts in this range. Empty days are gaps, not estimated activity.`);
  }
  return note;
}

function drawChart(days, tip, scroll) {
  const width = Math.max(640, days.length * 28 + 80);
  const height = 228;
  const pad = { l: 40, r: chartMode === 'activity' ? 40 : 16, t: 16, b: 32 };
  const innerW = width - pad.l - pad.r;
  const innerH = height - pad.t - pad.b;
  const slot = innerW / days.length;
  const series = days.map((day) => (
    chartMode === 'impressions' ? day.impressions : day.originals + day.replies
  ));
  const max = Math.max(1, ...series);
  const likesMax = Math.max(1, ...days.map((day) => day.likes));
  const showLikes = chartMode === 'activity' && days.some((day) => day.likes > 0);

  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': chartLabel(days),
  });
  svg.style.width = days.length > 24 ? `${width}px` : '100%';
  svg.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  for (const tick of axisTicks(max)) {
    const y = pad.t + innerH - (tick / max) * innerH;
    svg.append(svgEl('line', {
      x1: pad.l,
      x2: width - pad.r,
      y1: y,
      y2: y,
      stroke: 'rgba(214, 224, 206, 0.12)',
    }));
    const label = svgEl('text', {
      x: pad.l - 8,
      y,
      'text-anchor': 'end',
      'dominant-baseline': 'middle',
      fill: 'var(--text-faint)',
      'font-size': '11',
    });
    label.textContent = compactNum(tick);
    svg.append(label);
  }

  if (showLikes) {
    const label = svgEl('text', {
      x: width - pad.r + 8,
      y: pad.t + 4,
      'text-anchor': 'start',
      'dominant-baseline': 'middle',
      fill: 'var(--amber)',
      'font-size': '11',
    });
    label.textContent = compactNum(likesMax);
    svg.append(label);
  }

  days.forEach((day, index) => {
    const x = pad.l + index * slot;
    const parts = chartMode === 'impressions'
      ? [{ value: day.impressions, fill: 'var(--teal)' }]
      : [
          { value: day.originals, fill: 'var(--accent)' },
          { value: day.replies, fill: 'var(--teal)' },
        ];
    let cursor = pad.t + innerH;
    for (const part of parts) {
      if (part.value <= 0) continue;
      const barH = (part.value / max) * innerH;
      cursor -= barH;
      svg.append(svgEl('rect', {
        x: (x + slot * 0.2).toFixed(2),
        y: cursor.toFixed(2),
        width: (slot * 0.6).toFixed(2),
        height: barH.toFixed(2),
        rx: barH > 4 ? 2 : 0,
        fill: part.fill,
      }));
    }
  });

  if (showLikes) {
    const points = days.map((day, index) => {
      const x = pad.l + index * slot + slot / 2;
      const y = pad.t + innerH - (day.likes / likesMax) * innerH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    svg.append(svgEl('polyline', {
      points,
      fill: 'none',
      stroke: 'var(--amber)',
      'stroke-width': '1.7',
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
    }));
    days.forEach((day, index) => {
      if (!day.likes) return;
      svg.append(svgEl('circle', {
        cx: (pad.l + index * slot + slot / 2).toFixed(1),
        cy: (pad.t + innerH - (day.likes / likesMax) * innerH).toFixed(1),
        r: '2.5',
        fill: 'var(--amber)',
      }));
    });
  }

  const step = days.length > 48 ? 5 : days.length > 32 ? 3 : days.length > 18 ? 2 : 1;
  days.forEach((day, index) => {
    if (index % step !== 0 && index !== days.length - 1) return;
    const label = svgEl('text', {
      x: (pad.l + index * slot + slot / 2).toFixed(1),
      y: height - 10,
      'text-anchor': 'middle',
      fill: 'var(--text-faint)',
      'font-size': '10',
    });
    label.textContent = day.axis;
    svg.append(label);
  });

  const hits = svgEl('g', { 'aria-hidden': 'true' });
  days.forEach((day, index) => {
    const hit = svgEl('rect', {
      x: pad.l + index * slot,
      y: pad.t,
      width: slot,
      height: innerH,
      fill: 'transparent',
    });
    hit.addEventListener('mouseenter', (event) => showTip(tip, scroll, day, event.clientX));
    hits.append(hit);
  });
  svg.append(hits);
  return svg;
}

function showTip(tip, scroll, day, clientX) {
  tip.hidden = false;
  tip.replaceChildren(
    el('strong', '', longDay(day.key)),
    el('span', '', `${formatNum(day.originals)} original · ${formatNum(day.replies)} replies`),
    el('span', '', `${formatNum(day.likes)} likes · ${formatNum(day.impressions)} impressions`),
  );
  const host = scroll.getBoundingClientRect();
  const x = clientX - host.left + scroll.scrollLeft;
  const left = Math.max(8, Math.min(x + 12, scroll.scrollWidth - 210));
  tip.style.left = `${left}px`;
  tip.style.top = '8px';
}

function axisTicks(max) {
  if (max <= 1) return [0, max];
  const mid = Math.round(max / 2);
  return [...new Set([0, mid, max])];
}

function chartLabel(days) {
  const busiest = days.reduce((best, day) => {
    const score = day.originals + day.replies;
    const bestScore = best.originals + best.replies;
    return score > bestScore ? day : best;
  }, days[0]);
  const range = `${longDay(days[0].key)} to ${longDay(days[days.length - 1].key)}`;
  if (chartMode === 'impressions') {
    const peak = days.reduce((best, day) => (day.impressions > best.impressions ? day : best), days[0]);
    return `Impressions per day from ${range}. Peak is ${longDay(peak.key)} with ${formatNum(peak.impressions)} impressions.`;
  }
  return `Daily activity from ${range}. Busiest day is ${longDay(busiest.key)} with ${busiest.originals + busiest.replies} posts.`;
}

function daysTable(days) {
  const active = days.filter((day) => day.originals + day.replies > 0);
  const year = (dayKey(snapshot.generated_at) || '').slice(0, 4);
  const table = el('table', 'days');
  const caption = el('caption', '', 'Days with posts');
  table.append(caption);
  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const [label, numeric] of [
    ['Day', false],
    ['Original', true],
    ['Replies', true],
    ['Likes', true],
    ['Impressions', true],
  ]) {
    const cell = el('th', numeric ? 'num' : '', label);
    cell.scope = 'col';
    headRow.append(cell);
  }
  head.append(headRow);
  table.append(head);
  const body = document.createElement('tbody');
  for (const day of active) {
    const row = document.createElement('tr');
    row.append(el('td', '', tableDay(day.key, year)));
    row.append(el('td', 'num', formatNum(day.originals)));
    row.append(el('td', 'num', formatNum(day.replies)));
    row.append(el('td', 'num', formatNum(day.likes)));
    row.append(el('td', 'num', formatNum(day.impressions)));
    body.append(row);
  }
  table.append(body);
  const wrap = el('div', 'table-scroll');
  wrap.append(table);
  return wrap;
}

function tableDay(key, year) {
  const [y, month, day] = key.split('-').map(Number);
  const date = new Date(Date.UTC(y, month - 1, day));
  const formatted = date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
  return String(y) === String(year) ? formatted : `${formatted} ${y}`;
}

function buildDays() {
  const counts = new Map();
  for (const post of snapshot.posts) {
    const key = dayKey(post.created_at);
    if (!key) continue;
    const row = counts.get(key) || { originals: 0, replies: 0, likes: 0, impressions: 0 };
    const metrics = metricsOf(post);
    if (post.type === 'reply') row.replies += 1;
    else row.originals += 1;
    row.likes += metrics.like_count;
    row.impressions += metrics.impression_count;
    counts.set(key, row);
  }
  if (!counts.size) return [];
  const keys = [...counts.keys()].sort();
  const endKey = [keys[keys.length - 1], dayKey(snapshot.generated_at)].filter(Boolean).sort().at(-1);
  const all = enumerateDays(keys[0], endKey);
  return all.map((key, index) => {
    const row = counts.get(key) || { originals: 0, replies: 0, likes: 0, impressions: 0 };
    return {
      key,
      ...row,
      axis: axisLabel(key, index > 0 ? all[index - 1] : null),
    };
  });
}

function renderNeeds() {
  const waiting = snapshot.comments
    .filter((comment) => comment.replied_by_me === false)
    .slice()
    .sort(compare('newest'));
  const heading = document.getElementById('needs-heading');
  heading.textContent = waiting.length
    ? `Needs a reply (${formatNum(waiting.length)})`
    : 'Needs a reply';
  const list = document.getElementById('needs-list');
  if (!waiting.length) {
    list.replaceChildren(el('p', 'empty', 'Nothing is waiting. Every comment in this snapshot already has a reply.'));
    return;
  }
  const byId = postsById();
  const wrap = el('div', 'need-list');
  for (const comment of waiting) wrap.append(needCard(comment, byId));
  list.replaceChildren(wrap);
}

function needCard(comment, byId) {
  const card = el('article', 'need');
  const top = el('div', 'need-top');
  top.append(authorLine(comment), el('span', 'when', formatIst(comment.created_at)));
  const href = safeHttp(comment.url);
  const text = el('a', 'need-text', snippet(comment.text, 220));
  if (href) decorateExternal(text, href);
  card.append(top, text);
  const parent = byId.get(comment.on_post_id);
  if (parent) card.append(parentContext(parent));
  return card;
}

function renderTops() {
  renderTopList(
    document.getElementById('top-impressions'),
    'Top posts by impressions',
    'impression_count',
  );
  renderTopList(
    document.getElementById('top-likes'),
    'Top posts by likes',
    'like_count',
  );
}

function renderTopList(host, title, key) {
  host.replaceChildren(el('h2', 'panel-title', title));
  const ranked = snapshot.posts.slice().sort(byMetric(key)).slice(0, 5);
  if (!ranked.length) {
    host.append(el('p', 'empty', 'No posts in this snapshot.'));
    return;
  }
  const max = metricsOf(ranked[0])[key];
  const list = el('div', 'rank-list');
  ranked.forEach((post, index) => {
    const metrics = metricsOf(post);
    const row = el('article', 'rank');
    row.append(el('span', 'rank-n num', String(index + 1)));
    const body = el('div', 'rank-body');
    const link = el('a', 'rank-title', snippet(post.text, 150));
    const href = safeHttp(post.url);
    if (href) decorateExternal(link, href);
    const other = key === 'like_count'
      ? `${formatNum(metrics.impression_count)} impressions`
      : `${formatNum(metrics.like_count)} ${metrics.like_count === 1 ? 'like' : 'likes'}`;
    body.append(
      link,
      el('p', 'rank-sub', `${typeLabel(post.type)} · ${other} · ${formatIst(post.created_at)}`),
    );
    const meter = el('div', 'meter');
    meter.setAttribute('aria-hidden', 'true');
    const bar = el('span');
    bar.style.width = `${max > 0 ? (metrics[key] / max) * 100 : 0}%`;
    if (key === 'like_count') bar.style.background = 'var(--amber)';
    meter.append(bar);
    body.append(meter);
    row.append(body, el('span', 'rank-score num', formatNum(metrics[key])));
    list.append(row);
  });
  host.append(list);
}

function ensureTabs() {
  if (tabsReady) return;
  tabsReady = true;
  for (const tab of TABS) {
    const button = el('button', 'tab');
    button.type = 'button';
    button.id = `tab-${tab.id}`;
    button.dataset.tab = tab.id;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', 'feed-list');
    button.addEventListener('click', () => selectTab(tab.id));
    tabsEl.append(button);
  }
  tabsEl.addEventListener('keydown', onTabKey);
}

function onTabKey(event) {
  const buttons = [...tabsEl.querySelectorAll('[role="tab"]')];
  const index = buttons.indexOf(document.activeElement);
  if (index < 0) return;
  let next = null;
  if (event.key === 'ArrowRight') next = buttons[(index + 1) % buttons.length];
  else if (event.key === 'ArrowLeft') next = buttons[(index - 1 + buttons.length) % buttons.length];
  else if (event.key === 'Home') next = buttons[0];
  else if (event.key === 'End') next = buttons[buttons.length - 1];
  if (!next) return;
  event.preventDefault();
  next.focus();
  selectTab(next.dataset.tab);
}

function selectTab(id) {
  if (!TABS.some((tab) => tab.id === id)) return;
  state.tab = id;
  writeUrl();
  renderFeed();
}

function renderFeed() {
  ensureTabs();
  const inbound = state.tab === 'comments' || state.tab === 'mentions';
  waitingLabel.hidden = !inbound;
  const totalItems = sourceFor(state.tab);
  for (const tab of TABS) {
    const button = document.getElementById(`tab-${tab.id}`);
    const selected = tab.id === state.tab;
    button.setAttribute('aria-selected', selected ? 'true' : 'false');
    button.tabIndex = selected ? 0 : -1;
    button.replaceChildren(document.createTextNode(`${tab.label} `), el('span', 'num', formatNum(sourceFor(tab.id).length)));
  }
  feedList.setAttribute('aria-labelledby', `tab-${state.tab}`);

  const items = visibleItems();
  const [singular, plural] = NOUNS[state.tab];
  const noun = totalItems.length === 1 ? singular : plural;
  let message = `Showing ${formatNum(items.length)} of ${formatNum(totalItems.length)} ${noun}`;
  if (state.q.trim()) message += ` for “${state.q.trim()}”`;
  if (state.waitingOnly && inbound) message += ' that need a reply';
  feedMeta.textContent = message;

  if (!items.length) {
    const empty = el('p', 'empty');
    if (state.q.trim()) empty.textContent = `No ${plural} match “${state.q.trim()}”.`;
    else if (state.waitingOnly && inbound) empty.textContent = 'Nothing in this tab is waiting for a reply.';
    else empty.textContent = `No ${plural} in this snapshot.`;
    feedList.replaceChildren(empty);
    return;
  }

  const byId = postsById();
  const fragment = document.createDocumentFragment();
  for (const item of items) {
    fragment.append(inbound ? renderInbound(item, byId) : renderOwn(item));
  }
  feedList.replaceChildren(fragment);
}

function visibleItems() {
  let items = sourceFor(state.tab);
  if (state.waitingOnly && (state.tab === 'comments' || state.tab === 'mentions')) {
    items = items.filter((item) => item.replied_by_me === false);
  }
  const terms = state.q.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length) {
    items = items.filter((item) => {
      const haystack = blob(item);
      return terms.every((term) => haystack.includes(term));
    });
  }
  return items.slice().sort(compare(state.sort));
}

function sourceFor(tab) {
  if (tab === 'replies') return snapshot.posts.filter((post) => post.type === 'reply');
  if (tab === 'posts') return snapshot.posts.filter((post) => post.type !== 'reply');
  if (tab === 'comments') return snapshot.comments;
  if (tab === 'mentions') return snapshot.mentions;
  return [];
}

function renderOwn(post) {
  const item = el('article', 'item');
  const top = el('div', 'item-top');
  const meta = el('p', 'item-meta');
  meta.append(el('span', 'badge', typeLabel(post.type)));
  if (post.type === 'reply' && post.in_reply_to_username) {
    const target = externalLink(`@${post.in_reply_to_username}`, replyTargetUrl(post), 'handle');
    const to = el('span');
    to.append('to ', target);
    meta.append(to);
  }
  meta.append(el('span', 'when', formatIst(post.created_at)));
  const relative = relativeShort(post.created_at);
  if (relative) meta.append(el('span', 'when', relative));
  top.append(meta, openLink(post.url));
  const text = el('p', 'item-text');
  appendRichText(text, post.text);
  item.append(top, text, metricItems(metricsOf(post)));
  return item;
}

function renderInbound(comment, byId) {
  const item = el('article', 'item');
  const top = el('div', 'item-top');
  const meta = el('p', 'item-meta');
  const waited = comment.replied_by_me === false;
  meta.append(el('span', waited ? 'badge badge-wait' : 'badge badge-done', waited ? 'Needs a reply' : 'Replied'));
  meta.append(authorLine(comment));
  meta.append(el('span', 'when', formatIst(comment.created_at)));
  const relative = relativeShort(comment.created_at);
  if (relative) meta.append(el('span', 'when', relative));
  top.append(meta, openLink(comment.url));
  const text = el('p', 'item-text');
  appendRichText(text, comment.text);
  item.append(top, text);
  const parent = byId.get(comment.on_post_id);
  if (parent) item.append(parentContext(parent));
  item.append(metricItems(metricsOf(comment)));
  return item;
}

function authorLine(comment) {
  const line = el('span');
  const handle = externalLink(`@${comment.author_username || 'unknown'}`, profileUrl(comment.author_username), 'handle');
  const name = comment.author_name || '';
  if (name && name.toLowerCase() !== String(comment.author_username || '').toLowerCase()) {
    line.append(document.createTextNode(name), ' ', handle);
  } else {
    line.append(handle);
  }
  return line;
}

function parentContext(parent) {
  const line = el('p', 'context');
  line.append('On your post: ');
  const link = el('a', '', snippet(parent.text, 90));
  const href = safeHttp(parent.url);
  if (href) decorateExternal(link, href);
  line.append(link);
  return line;
}

function metricItems(metrics) {
  const ul = el('ul', 'metrics');
  const rows = [
    [metrics.impression_count, 'impression', 'impressions'],
    [metrics.like_count, 'like', 'likes'],
    [metrics.reply_count, 'reply', 'replies'],
    [metrics.retweet_count, 'repost', 'reposts'],
  ];
  if (metrics.quote_count) rows.push([metrics.quote_count, 'quote', 'quotes']);
  if (metrics.bookmark_count) rows.push([metrics.bookmark_count, 'bookmark', 'bookmarks']);
  for (const [value, singular, plural] of rows) {
    ul.append(el('li', '', `${formatNum(value)} ${value === 1 ? singular : plural}`));
  }
  return ul;
}

function renderNotes() {
  const details = document.getElementById('notes');
  const list = document.getElementById('notes-list');
  const notes = Array.isArray(snapshot.notes)
    ? snapshot.notes.filter((note) => typeof note === 'string' && note.trim())
    : [];
  if (!notes.length) {
    details.hidden = true;
    list.replaceChildren();
    return;
  }
  details.hidden = false;
  details.querySelector('summary').textContent = `Snapshot notes (${notes.length})`;
  list.replaceChildren(...notes.map((note) => el('li', '', note)));
}

function renderFooter() {
  const paragraph = el('p');
  const dataLink = el('a', '', 'data/data.json');
  dataLink.href = 'data/data.json';
  paragraph.append(
    'Static snapshot for ',
    externalLink(`@${snapshot.profile.username}`, profileUrl(snapshot.profile.username)),
    '. This tab fetches ',
    dataLink,
    ' every 5 minutes without reloading the page. It does not call the X API.',
  );
  footerEl.replaceChildren(paragraph);
}

function appendRichText(node, text) {
  const source = String(text || '');
  const pattern = /https?:\/\/[^\s<]+|@[A-Za-z0-9_]+/g;
  let last = 0;
  for (const match of source.matchAll(pattern)) {
    if (match.index > last) node.append(document.createTextNode(source.slice(last, match.index)));
    const token = match[0];
    if (token.startsWith('@')) {
      node.append(externalLink(token, profileUrl(token.slice(1))));
    } else {
      let raw = token;
      let trail = '';
      while (/[),.;!?]$/.test(raw)) {
        trail = raw.slice(-1) + trail;
        raw = raw.slice(0, -1);
      }
      const href = safeHttp(raw);
      if (!href) node.append(document.createTextNode(token));
      else {
        node.append(externalLink(raw.replace(/^https?:\/\//, ''), href));
        if (trail) node.append(document.createTextNode(trail));
      }
    }
    last = match.index + token.length;
  }
  if (last < source.length) node.append(document.createTextNode(source.slice(last)));
}

function openLink(url) {
  const link = el('a', 'open', 'Open');
  const href = safeHttp(url);
  if (href) decorateExternal(link, href);
  link.setAttribute('aria-label', 'Open this post on X');
  return link;
}

function externalLink(text, href, className) {
  const link = el('a', className || '', text);
  if (href) decorateExternal(link, href);
  return link;
}

function decorateExternal(link, href) {
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
}

function blob(item) {
  return [
    item.text,
    item.author_username,
    item.author_name,
    item.in_reply_to_username,
    item.type,
  ].filter(Boolean).join(' ').toLowerCase();
}

function compare(sort) {
  return (a, b) => {
    if (sort === 'likes' || sort === 'impressions' || sort === 'replies') {
      const key = sort === 'likes' ? 'like_count' : sort === 'impressions' ? 'impression_count' : 'reply_count';
      const delta = metricsOf(b)[key] - metricsOf(a)[key];
      if (delta) return delta;
      return timeOf(b) - timeOf(a);
    }
    if (sort === 'oldest') return timeOf(a) - timeOf(b);
    return timeOf(b) - timeOf(a);
  };
}

function byMetric(primary) {
  const secondary = primary === 'like_count' ? 'impression_count' : 'like_count';
  return (a, b) => {
    const left = metricsOf(a);
    const right = metricsOf(b);
    return (right[primary] - left[primary])
      || (right[secondary] - left[secondary])
      || (timeOf(b) - timeOf(a));
  };
}

function postsById() {
  return new Map(snapshot.posts.map((post) => [post.id, post]));
}

function metricsOf(item) {
  const metrics = item.public_metrics || {};
  return {
    like_count: num0(metrics.like_count),
    reply_count: num0(metrics.reply_count),
    retweet_count: num0(metrics.retweet_count),
    quote_count: num0(metrics.quote_count),
    impression_count: num0(metrics.impression_count),
    bookmark_count: num0(metrics.bookmark_count),
  };
}

function sumMetrics(items, key) {
  return items.reduce((total, item) => total + metricsOf(item)[key], 0);
}

function timeOf(item) {
  const value = new Date(item.created_at).getTime();
  return Number.isFinite(value) ? value : 0;
}

function num0(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function formatNum(value) {
  return numberFormat.format(num0(value));
}

function compactNum(value) {
  const number = num0(value);
  if (number < 1000) return String(number);
  return new Intl.NumberFormat('en', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(number);
}

function formatIst(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return 'Unknown time';
  return `${istDate.format(date)}, ${istTime.format(date)} IST`;
}

function dayKey(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return null;
  const formatted = istDay.format(date);
  const match = formatted.match(/(\d{4})\D(\d{2})\D(\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

function enumerateDays(start, end) {
  const days = [];
  let cursor = start;
  while (cursor && cursor <= end && days.length < 2000) {
    days.push(cursor);
    if (cursor === end) break;
    cursor = addDay(cursor);
  }
  return days;
}

function addDay(key) {
  const [year, month, day] = key.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + 1));
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function axisLabel(key, prev) {
  const [, month, day] = key.split('-');
  if (!prev || prev.slice(5, 7) !== month) return `${Number(day)}/${Number(month)}`;
  return String(Number(day));
}

function longDay(key) {
  const [year, month, day] = key.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function relativeShort(iso) {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const elapsed = Math.max(0, Date.now() - then);
  const minutes = Math.floor(elapsed / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 36) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d ago`;
  return '';
}

function typeLabel(type) {
  if (type === 'reply') return 'Reply';
  if (type === 'quote') return 'Quote';
  if (type === 'post') return 'Post';
  return type ? String(type) : 'Post';
}

function snippet(text, max) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1).trimEnd()}…`;
}

function replyTargetUrl(post) {
  const username = post.in_reply_to_username;
  const id = post.in_reply_to_id;
  if (/^[A-Za-z0-9_]{1,15}$/.test(username || '') && /^\d+$/.test(String(id || ''))) {
    return `https://x.com/${username}/status/${id}`;
  }
  return statusUrl(id);
}

function statusUrl(id) {
  if (!/^\d+$/.test(String(id || ''))) return null;
  return `https://x.com/i/status/${id}`;
}

function profileUrl(username) {
  if (!/^[A-Za-z0-9_]{1,15}$/.test(username || '')) return 'https://x.com/';
  return `https://x.com/${username}`;
}

function safeHttp(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
  } catch {
    return null;
  }
  return null;
}

function buildAvatar(profile) {
  const fallback = () => {
    const node = el('div', 'avatar-fallback', initials(profile.name || profile.username));
    node.setAttribute('aria-hidden', 'true');
    return node;
  };
  const src = safeHttp(profile.profile_image_url);
  if (!src) return fallback();
  const image = document.createElement('img');
  image.className = 'avatar';
  image.alt = '';
  image.referrerPolicy = 'no-referrer';
  image.decoding = 'async';
  const larger = src.replace(/_normal(\.[a-zA-Z0-9]+)$/, '_400x400$1');
  image.src = larger;
  image.addEventListener('error', () => {
    if (image.dataset.tried === '1') {
      image.replaceWith(fallback());
      return;
    }
    image.dataset.tried = '1';
    image.src = src;
  });
  return image;
}

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/).slice(0, 2);
  const letters = parts.map((part) => part[0] || '').join('');
  return (letters || '?').toUpperCase();
}

function verifiedBadge() {
  const badge = el('span', 'verified');
  badge.title = 'Verified';
  badge.setAttribute('aria-label', 'Verified');
  const svg = svgEl('svg', { viewBox: '0 0 16 16', width: '16', height: '16', 'aria-hidden': 'true' });
  svg.append(svgEl('circle', { cx: '8', cy: '8', r: '7', fill: 'currentColor' }));
  svg.append(svgEl('path', {
    d: 'M4.5 8.2 6.7 10.4 11.5 5.6',
    fill: 'none',
    stroke: '#101311',
    'stroke-width': '1.6',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }));
  badge.append(svg);
  return badge;
}

function radarMark() {
  const mark = el('div', 'radar');
  mark.setAttribute('aria-hidden', 'true');
  mark.append(el('span'));
  return mark;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function svgEl(name, attrs) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

if (typeof document !== 'undefined') init();
