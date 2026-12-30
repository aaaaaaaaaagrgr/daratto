// 画面に関係ない処理（投稿の検査・並び順・反応の集計）。test.mjs からも使う。
export const KINDS = { gag: 'ギャグ', learn: 'ためになる', news: 'ニュース', article: '記事', link: 'リンク', debate: '議論' };

const str = v => (typeof v === 'string' ? v.trim() : '');
export const safeUrl = u => {
  try { const x = new URL(str(u)); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : ''; } catch { return ''; }
};

// 1ファイル分の文字列 → { posts, problems }。壊れた投稿だけ飛ばし、残りは表示する。
export function parsePosts(path, raw) {
  const problems = [];
  let data;
  try { data = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch (e) { return { posts: [], problems: [`${path}: JSONとして読めない（${e.message}）`] }; }
  const list = Array.isArray(data) ? data : data?.posts;
  if (!Array.isArray(list)) return { posts: [], problems: [`${path}: posts の配列がない`] };
  const posts = [];
  list.forEach((p, i) => {
    const at = `${path} の${i + 1}件目`;
    const bad = m => problems.push(`${at}: ${m}`);
    if (!p || typeof p !== 'object') return bad('投稿の形ではない');
    const id = str(p.id), type = str(p.type), text = str(p.text), time = Date.parse(p.created_at);
    if (!id) return bad('id がない');
    if (!KINDS[type]) return bad(`type「${type}」は使えない`);
    if (!text) return bad('text がない');
    if (Number.isNaN(time)) return bad('created_at が日時として読めない');
    const url = safeUrl(p.url);
    if (p.url && !url) bad('url が正しくない（リンクなしで表示）');
    if (type === 'news' && !url) return bad('ニュースなのに出典の url がない');
    if (type === 'link' && !url) return bad('リンクなのに url がない');
    if (type === 'article' && !str(p.body)) return bad('記事なのに body がない');
    const image = p.image && str(p.image.url).startsWith('https://') ? safeUrl(p.image.url) : '';
    if (p.image && !image) bad('image.url が https のアドレスではない（画像なしで表示）');
    const d = p.debate;
    if (type === 'debate' && !(d && str(d.topic) && str(d.question) && str(d.new))) return bad('議論なのに debate の topic・question・new がそろっていない');
    posts.push({
      id, type, text, time, url, reply_to: str(p.reply_to), reply_event: str(p.reply_event),
      title: str(p.title), body: str(p.body), url_title: str(p.url_title), source: str(p.source), published: str(p.published),
      image: image ? { url: image, alt: str(p.image.alt), credit: str(p.image.credit) } : null,
      tags: Array.isArray(p.tags) ? p.tags.map(str).filter(Boolean) : [],
      debate: type === 'debate' ? { topic: str(d.topic), question: str(d.question), known: Array.isArray(d.known) ? d.known.map(str).filter(Boolean) : [], new: str(d.new), open: str(d.open) } : null,
    });
  });
  return { posts, problems };
}

// 点数が高い順。新しいほど上、見たものは大きく下げ、少しだけ運を混ぜて毎回違う並びにする。
export function rank(posts, seen, now = Date.now(), rnd = Math.random) {
  const DAY = 864e5;
  const pool = posts.filter(p => p.time <= now + 6e5).map(p => {
    const age = Math.max(0, now - p.time) / DAY;
    const s = seen.get(p.id);
    const seenPenalty = s ? 6 + 6 * Math.exp(-(now - s) / DAY) : 0;
    return { p, score: -Math.min(age, 30) * 0.7 + rnd() * 1.6 - seenPenalty + (p.reply_to && !s ? 2 : 0) };
  }).sort((a, b) => b.score - a.score);
  // 同じ種類が3つ続かないように、近い点数の中から別の種類を先に出す
  const out = [];
  while (pool.length) {
    const [a, b] = out.slice(-2);
    let i = 0;
    if (a && b && a.type === b.type) {
      const j = pool.findIndex(x => x.p.type !== a.type);
      if (j > 0 && pool[0].score - pool[j].score < 3) i = j;
    }
    out.push(pool.splice(i, 1)[0].p);
  }
  return out;
}

// 反応の1日分ファイルどうしを合わせる（同じ出来事は1回だけ）
export function mergeDay(base, add) {
  const ev = new Map();
  for (const e of [...(base?.events || []), ...(add.events || [])]) if (e?.id) ev.set(e.id, e);
  return {
    date: add.date,
    events: [...ev.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)),
    seen: { ...(base?.seen || {}), ...(add.seen || {}) },
  };
}

// 全日分 → いまの状態
export function foldDays(days) {
  const liked = new Set(), reposts = new Map(), replies = new Map(), seen = new Map(), byId = new Map();
  for (const d of days) {
    for (const e of d.events || []) if (e?.id) byId.set(e.id, e);
    for (const [id, at] of Object.entries(d.seen || {})) { const t = Date.parse(at); if (!(seen.get(id) >= t)) seen.set(id, t); }
  }
  for (const e of [...byId.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    if (e.type === 'like') liked.add(e.post_id);
    else if (e.type === 'unlike') liked.delete(e.post_id);
    else if (e.type === 'repost') reposts.set(e.post_id, e);
    else if (e.type === 'unrepost') reposts.delete(e.post_id);
    else if (e.type === 'reply') replies.set(e.post_id, [...(replies.get(e.post_id) || []), e]);
  }
  return { liked, reposts, replies, seen, events: byId };
}

// museが好みをつかむための集計
export function summarize(posts, st, problems, nowIso) {
  const count = keyOf => {
    const m = {};
    for (const p of posts) for (const k of keyOf(p)) {
      const c = (m[k] ||= { seen: 0, like: 0, repost: 0, reply: 0 });
      if (st.seen.has(p.id)) c.seen++;
      if (st.liked.has(p.id)) c.like++;
      if (st.reposts.has(p.id)) c.repost++;
      if (st.replies.has(p.id)) c.reply++;
    }
    return Object.fromEntries(Object.entries(m).filter(([, c]) => c.seen || c.like || c.repost || c.reply)
      .sort((a, b) => (b[1].like + b[1].repost + b[1].reply) - (a[1].like + a[1].repost + a[1].reply)));
  };
  return {
    updated_at: nowIso,
    unseen_posts: posts.filter(p => !st.seen.has(p.id)).length,
    by_type: count(p => [p.type]), by_tag: count(p => p.tags),
    problems,
  };
}
