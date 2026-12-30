import { KINDS, rank, foldDays, summarize, mergeDay } from './core.js';
import { getConfig, saveConfig, loadAll, putDay, putSummary, explain } from './store.js';

const $ = id => document.getElementById(id);
const el = (tag, cls, ...kids) => { const n = document.createElement(tag); if (cls) n.className = cls; n.append(...kids.filter(k => k != null && k !== '')); return n; };
const status = t => { $('status').textContent = t; };

let posts = [], days = [], problems = [], st = foldDays([]);
let order = [], shown = 0, pendingPosts = null, lastLoad = 0;

// ---- まだGitHubへ送っていない反応（電波がなくても消えない） ----
let outbox = JSON.parse(localStorage.getItem('outbox') || '{}'); // { 日付: {date, events, seen} }
const saveOutbox = () => localStorage.setItem('outbox', JSON.stringify(outbox));
const localIso = (d = new Date()) => {
  const o = -d.getTimezoneOffset(), p = n => String(Math.abs(n)).padStart(2, '0');
  return new Date(d.getTime() + o * 6e4).toISOString().slice(0, 19) + (o < 0 ? '-' : '+') + p(Math.trunc(o / 60)) + ':' + p(o % 60);
};
const newId = () => Date.now().toString(36) + Array.from(crypto.getRandomValues(new Uint8Array(4)), b => b.toString(16).padStart(2, '0')).join('');
const refold = () => { st = foldDays([...days, ...Object.values(outbox)]); };
function record(part) {
  const date = localIso().slice(0, 10);
  outbox[date] = mergeDay(outbox[date], { date, ...part });
  saveOutbox(); refold();
}
function react(type, post, text) {
  record({ events: [{ id: newId(), at: localIso(), type, post_id: post.id, ...(text ? { text } : {}), post: { type: post.type, text: (post.title || post.text).slice(0, 120), tags: post.tags } }] });
  scheduleSync(8000);
}

let syncTimer = 0, syncDue = 0, syncing = false;
function scheduleSync(ms) {
  const due = Date.now() + ms;
  if (syncTimer && syncDue <= due) return;
  clearTimeout(syncTimer); syncDue = due;
  syncTimer = setTimeout(() => { syncTimer = 0; sync(); }, ms);
}
async function sync() {
  const cfg = getConfig();
  if (!cfg || syncing || !Object.keys(outbox).length) return;
  syncing = true;
  try {
    for (const date of Object.keys(outbox)) {
      const sent = outbox[date];
      const saved = await putDay(cfg, sent);
      days = [saved, ...days.filter(d => d.date !== date)];
      // 送っている間に増えた分だけ残す
      const now = outbox[date], ids = new Set(sent.events.map(e => e.id));
      const rest = { date, events: now.events.filter(e => !ids.has(e.id)), seen: Object.fromEntries(Object.entries(now.seen).filter(([k, v]) => sent.seen[k] !== v)) };
      if (rest.events.length || Object.keys(rest.seen).length) outbox[date] = rest; else delete outbox[date];
      saveOutbox(); refold();
    }
    await putSummary(cfg, summarize(posts, st, problems, localIso()));
    status('');
  } catch (e) {
    status(`反応をまだ送れていません：${explain(e)}`);
    scheduleSync(60000);
  } finally { syncing = false; }
  if (Object.keys(outbox).length) scheduleSync(60000);
}

// ---- 表示 ----
const ago = t => {
  const m = Math.max(0, (Date.now() - t) / 6e4);
  if (m < 1) return 'いま'; if (m < 60) return `${Math.floor(m)}分前`; if (m < 1440) return `${Math.floor(m / 60)}時間前`;
  if (m < 10080) return `${Math.floor(m / 1440)}日前`;
  const d = new Date(t); return `${d.getMonth() + 1}月${d.getDate()}日`;
};
const PATHS = {
  reply: 'M4 5h16v11H11l-5 4v-4H4z', repost: 'M4 11V8h13M14 5l3 3-3 3M20 13v3H7M10 19l-3-3 3-3',
  like: 'M12 20S4 15 4 9.3A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 8 2.3C20 15 12 20 12 20z',
};
function action(name, label, onClick) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', PATHS[name]); svg.append(path);
  const b = el('button', name, svg, el('span', '', label)); b.type = 'button'; b.onclick = onClick; return b;
}
function linkCard(p) {
  const a = el('a', 'card', el('b', '', p.url_title || p.url), el('span', '', [p.source || new URL(p.url).hostname, p.published].filter(Boolean).join('・')));
  a.href = p.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a;
}
function figure(p) {
  if (!p.image) return null;
  const img = el('img'); img.alt = p.image.alt; img.loading = 'lazy'; img.decoding = 'async'; img.referrerPolicy = 'no-referrer';
  const f = el('figure', '', img, p.image.credit ? el('figcaption', '', p.image.credit) : null);
  img.onerror = () => f.remove(); // 直リンク禁止や画像切れのときは、文字だけのポストとして見せる
  img.src = p.image.url; return f;
}
function card(p) {
  const n = el('article', `post ${p.type}`); n.dataset.id = p.id;
  n.append(el('div', 'meta', el('span', 'kind', KINDS[p.type]), el('span', '', ago(p.time)), el('span', '', p.tags.slice(0, 3).map(t => `#${t}`).join(' '))));
  if (p.reply_to) {
    const mine = st.events.get(p.reply_event), src = posts.find(x => x.id === p.reply_to);
    const q = mine?.text ? `あなた：${mine.text}` : src ? (src.title || src.text).slice(0, 80) : '';
    if (q) n.append(el('p', 'quote', q));
  }
  if (p.title) n.append(el('h2', '', p.title));
  if (p.debate) n.append(el('h2', '', p.debate.question));
  n.append(el('p', 'text', p.text));
  if (p.debate) {
    const dl = el('dl'), item = (cls, t, v) => dl.append(el('div', cls, el('dt', '', t), el('dd', '', v)));
    if (p.debate.known.length) item('', 'もう出ている意見', el('ul', '', ...p.debate.known.map(x => el('li', '', x))));
    item('fresh', '新しい見方', p.debate.new);
    if (p.debate.open) item('', 'まだわからないこと', p.debate.open);
    n.append(dl);
  }
  const f = figure(p); if (f) n.append(f);
  if (p.body) { const b = el('button', 'readmore', '続きを読む'); b.type = 'button'; b.onclick = () => openArticle(p); n.append(b); }
  if (p.url) n.append(linkCard(p));
  n.append(el('div', 'thread'));
  n.append(el('div', 'actions',
    action('reply', '返信', () => openWrite('reply', p)),
    action('repost', 'リポスト', () => openWrite('repost', p)),
    action('like', 'いいね', () => { react(st.liked.has(p.id) ? 'unlike' : 'like', p); refreshCard(p.id); })));
  updateCard(n, p); return n;
}
function updateCard(n, p) {
  n.querySelector('.like').setAttribute('aria-pressed', st.liked.has(p.id));
  n.querySelector('.repost').setAttribute('aria-pressed', st.reposts.has(p.id));
  const lines = [];
  const rp = st.reposts.get(p.id);
  if (rp?.text) lines.push({ who: 'あなたのリポスト', text: rp.text, t: Date.parse(rp.at) });
  for (const e of st.replies.get(p.id) || []) lines.push({ who: 'あなた', text: e.text, t: Date.parse(e.at) });
  for (const x of posts) if (x.reply_to === p.id) lines.push({ who: 'muse', text: x.text, t: x.time });
  const th = n.querySelector('.thread');
  th.hidden = !lines.length;
  th.replaceChildren(...lines.sort((a, b) => a.t - b.t).map(l => el('div', 'said', el('b', '', l.who), l.text)));
}
function refreshCard(id) {
  const n = [...$('feed').children].find(x => x.dataset.id === id), p = posts.find(x => x.id === id);
  if (n && p) updateCard(n, p);
}
function more() {
  for (const p of order.slice(shown, shown + 12)) { const n = card(p); $('feed').append(n); seenWatch.observe(n); }
  shown = Math.min(order.length, shown + 12);
  $('end').hidden = shown < order.length || !order.length;
  $('end').textContent = 'いまはここまで。museが次を足すのを待っています。';
}
function rebuild() {
  order = rank(posts, st.seen); shown = 0;
  $('feed').replaceChildren(); $('newPill').hidden = true; pendingPosts = null;
  if (!order.length) $('feed').append(el('p', 'empty', 'まだポストがありません。'));
  more(); scrollTo(0, 0);
}
new IntersectionObserver(es => { if (es[0].isIntersecting && shown < order.length) more(); }, { rootMargin: '1200px' }).observe($('sentinel'));

// 1秒以上ちゃんと画面に出ていたら「見た」
const timers = new Map();
const seenWatch = new IntersectionObserver(es => {
  for (const e of es) {
    const id = e.target.dataset.id;
    const big = e.intersectionRatio >= 0.6 || e.intersectionRect.height >= innerHeight * 0.5;
    if (big && !timers.has(id)) timers.set(id, setTimeout(() => {
      timers.delete(id);
      if (document.visibilityState !== 'visible') return;
      record({ seen: { [id]: localIso() } }); scheduleSync(180000); seenWatch.unobserve(e.target);
    }, 1000));
    else if (!big && timers.has(id)) { clearTimeout(timers.get(id)); timers.delete(id); }
  }
}, { threshold: [0, .2, .4, .6, .8, 1] });

// ---- 書く・読む・設定 ----
let writing = null;
function openWrite(kind, p) {
  writing = { kind, p };
  $('writeTitle').textContent = kind === 'reply' ? '返信' : 'リポスト';
  $('writeQuote').textContent = (p.title || p.text).slice(0, 90);
  $('writeText').value = '';
  $('writeText').placeholder = kind === 'reply' ? '感想でも、museへのお願いでも' : 'ひとこと（なくてもOK）';
  $('writeSend').textContent = kind === 'reply' ? '返信する' : 'リポストする';
  $('writeUndo').hidden = !(kind === 'repost' && st.reposts.has(p.id));
  checkSend(); $('writeDialog').showModal();
}
const checkSend = () => { $('writeSend').disabled = writing?.kind === 'reply' && !$('writeText').value.trim(); };
$('writeText').oninput = checkSend;
function finishWrite(type) { react(type, writing.p, type === 'unrepost' ? '' : $('writeText').value.trim()); refreshCard(writing.p.id); $('writeDialog').close(); }
$('writeSend').onclick = () => finishWrite(writing.kind);
$('writeUndo').onclick = () => finishWrite('unrepost');
function openArticle(p) {
  const a = $('articleBody'); a.replaceChildren(el('h2', '', p.title || p.text));
  for (const b of p.body.split(/\n\s*\n/)) {
    const h = b.match(/^#{1,4}\s+(.+)(?:\n([\s\S]*))?$/);
    if (h) { a.append(el('h3', '', h[1])); if (h[2]) a.append(el('p', '', h[2])); } else a.append(el('p', '', b));
  }
  if (p.url) a.append(linkCard(p));
  $('articleDialog').showModal(); $('articleDialog').scrollTop = 0;
}
for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => b.closest('dialog').close();

$('openSettings').onclick = () => { $('setRepo').value = localStorage.getItem('repo') || ''; $('setToken').value = localStorage.getItem('token') || ''; $('setError').textContent = ''; $('settingsDialog').showModal(); };
$('setSave').onclick = async () => {
  const repo = $('setRepo').value.trim().replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, ''), token = $('setToken').value.trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { $('setError').textContent = '「持ち主/リポジトリ名」の形で入れてください'; return; }
  if (!token) { $('setError').textContent = '鍵を入れてください'; return; }
  $('setSave').disabled = true; $('setError').textContent = '確かめています…';
  try { await loadAll({ base: 'https://api.github.com', repo, token }); saveConfig(repo, token); $('settingsDialog').close(); await load(true); }
  catch (e) { $('setError').textContent = explain(e); }
  finally { $('setSave').disabled = false; }
};

// ---- 読み込み ----
async function load(first) {
  const cfg = getConfig();
  if (!cfg) { $('feed').replaceChildren(el('p', 'empty', 'はじめに、右上の「設定」で投稿の置き場をつないでください。')); return; }
  if (first) status('読み込み中…');
  try {
    const r = await loadAll(cfg); lastLoad = Date.now();
    days = r.days; problems = r.problems; refold(); status('');
    if (first) { posts = r.posts; rebuild(); }
    else {
      const have = new Set(posts.map(p => p.id)), fresh = r.posts.filter(p => !have.has(p.id));
      if (fresh.length) { pendingPosts = r.posts; $('newPill').textContent = `新しいポスト ${fresh.length}件`; $('newPill').hidden = false; }
    }
    if (Object.keys(outbox).length) scheduleSync(3000);
  } catch (e) {
    status(explain(e));
    if (first && !order.length) { const b = el('button', 'primary', 'もう一度読み込む'); b.type = 'button'; b.onclick = () => load(true); $('feed').replaceChildren(el('p', 'empty', b)); }
  }
}
$('newPill').onclick = () => { if (pendingPosts) posts = pendingPosts; rebuild(); };
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') sync();
  else if (Date.now() - lastLoad > 3e5) load(!order.length);
});
load(true);
