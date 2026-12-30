// GitHubとの読み書き。投稿も反応も「1つの非公開リポジトリ」に入っている。
import { parsePosts, mergeDay } from './core.js';

const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);
export function getConfig() {
  const repo = localStorage.getItem('repo'), token = localStorage.getItem('token');
  if (repo && token) return { base: 'https://api.github.com', repo, token };
  return isLocal ? { base: '/api', repo: 'local/data', token: '' } : null; // PCで試すときは serve.mjs がGitHubのまねをする
}
export function saveConfig(repo, token) { localStorage.setItem('repo', repo); localStorage.setItem('token', token); }

async function call(cfg, path, opt = {}) {
  const res = await fetch(`${cfg.base}/repos/${cfg.repo}/${path}`, {
    cache: 'no-store', ...opt,
    headers: { Accept: opt.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}) },
  });
  if (!res.ok) { const e = new Error(`GitHub ${res.status}`); e.status = res.status; throw e; }
  return opt.raw ? res.text() : res.json();
}
export function explain(e) {
  if (e.status === 401) return '鍵が正しくないか、期限切れです';
  if (e.status === 403) return '鍵の権限が足りないか、読み込みすぎです';
  if (e.status === 404) return '投稿の置き場が見つかりません（名前か鍵の権限を確認）';
  if (e.status) return `GitHubのエラー（${e.status}）`;
  return 'つながりません（電波を確認）';
}

// 一度読んだファイルは中身が変わるまで端末から読む
const db = new Promise((ok, ng) => {
  const r = indexedDB.open('daratto', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('blob');
  r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error);
});
const idb = async (mode, fn) => {
  const s = (await db).transaction('blob', mode).objectStore('blob');
  return new Promise((ok, ng) => { const r = fn(s); r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); });
};
async function blob(cfg, sha) {
  const hit = await idb('readonly', s => s.get(sha)).catch(() => null);
  if (typeof hit === 'string') return hit;
  const text = await call(cfg, `git/blobs/${sha}`, { raw: true });
  await idb('readwrite', s => s.put(text, sha)).catch(() => {});
  return text;
}
async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

export async function loadAll(cfg) {
  const tree = await call(cfg, 'git/trees/HEAD?recursive=1');
  const newest = (dir, n) => tree.tree.filter(f => f.type === 'blob' && f.path.startsWith(dir) && f.path.endsWith('.json'))
    .sort((a, b) => (a.path < b.path ? 1 : -1)).slice(0, n);
  const postFiles = newest('posts/', 150);
  const dayFiles = newest('reactions/2', 90);
  const [postTexts, dayTexts] = await Promise.all([pool(postFiles, 6, f => blob(cfg, f.sha)), pool(dayFiles, 6, f => blob(cfg, f.sha))]);
  const posts = new Map(), problems = [];
  postTexts.forEach((t, i) => {
    const r = parsePosts(postFiles[i].path, t);
    problems.push(...r.problems);
    for (const p of r.posts) {
      if (posts.has(p.id)) problems.push(`${postFiles[i].path}: id「${p.id}」がほかの投稿と重なっている`);
      else posts.set(p.id, p);
    }
  });
  const days = dayTexts.flatMap(t => { try { return [JSON.parse(t)]; } catch { return []; } });
  localStorage.setItem('last', JSON.stringify({ repo: cfg.repo, posts: postFiles, days: dayFiles }));
  return { posts: [...posts.values()], days, problems };
}

const b64 = s => { let b = ''; for (const c of new TextEncoder().encode(s)) b += String.fromCharCode(c); return btoa(b); };
const unb64 = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0)));

async function putJson(cfg, path, make, message) {
  for (let i = 0; ; i++) {
    let old = null, sha;
    try { const f = await call(cfg, `contents/${path}`); sha = f.sha; old = JSON.parse(unb64(f.content)); }
    catch (e) { if (e.status !== 404 && !(e instanceof SyntaxError)) throw e; }
    const value = make(old);
    try {
      await call(cfg, `contents/${path}`, { method: 'PUT', body: JSON.stringify({ message, content: b64(JSON.stringify(value, null, 1) + '\n'), ...(sha ? { sha } : {}) }) });
      return value;
    } catch (e) { if (i >= 3 || ![409, 422].includes(e.status)) throw e; } // 同時に書かれたら読み直してやり直す
  }
}
export const putDay = (cfg, day) => putJson(cfg, `reactions/${day.date}.json`, old => mergeDay(old, day), `反応 ${day.date}`);
export const putSummary = (cfg, s) => putJson(cfg, 'reactions/summary.json', () => s, '反応の集計');
