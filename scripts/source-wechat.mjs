import { isDate, validateDay } from './validate-ranks.mjs';

const origin = 'https://ai.xianjianwendao.com';

export const WECHAT_BOARDS = [
  { id: 'wechat-popularity', name: '微信小游戏人气榜', category: '人气榜', channel: '微信', dimension: '人气' },
  { id: 'wechat-bestseller', name: '微信小游戏畅销榜', category: '畅销榜', channel: '微信', dimension: '畅销' },
];

const sourceTypes = new Map([
  ['wechat-popularity', ['popularity', '微信人气榜']],
  ['wechat-bestseller', ['bestseller', '微信畅销榜']],
]);

export function wechatSourceUrl(board, rankDate) {
  const [type] = sourceTypes.get(board.id) ?? [];
  if (!type || !isDate(rankDate)) throw new Error('微信榜单类型或日期无效');
  return `${origin}/kb/rank?platform=wx_minigame&rank_type=${type}&period=day&date=${rankDate}`;
}

function htmlText(value) {
  const entities = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"', nbsp: ' ' };
  return (value ?? '').replace(/<[^>]*>/g, '').replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (original, entity) => {
    if (entity.startsWith('#x')) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith('#')) return String.fromCodePoint(Number(entity.slice(1)));
    return entities[entity] ?? original;
  }).trim();
}

function previousRank(rank, change) {
  if (change === '持平') return rank;
  const delta = /^([▲▼])(\d+)$/.exec(change);
  if (delta) return rank + Number(delta[2]) * (delta[1] === '▲' ? 1 : -1);
  return null;
}

export function readWechatSnapshot(html, board, rankDate) {
  const sourceUrl = wechatSourceUrl(board, rankDate);
  const [type, sourceBoardName] = sourceTypes.get(board.id);
  const pageTitle = htmlText(/<title[^>]*>(.*?)<\/title>/s.exec(html)?.[1]);
  const expectedTitle = `${sourceBoardName} · ${rankDate}`;
  if (!pageTitle.includes(expectedTitle)) throw new Error(`榜单页标题缺少「${expectedTitle}」`);

  const ranks = [];
  const gameLinks = /<a\b[^>]*href="(\/kb\/rank\/app\/\d+\?[^"]+)"[^>]*class="kb-rankg-row[^"]*"[^>]*>(.*?)<\/a>/gs;
  for (const [, href, markup] of html.matchAll(gameLinks)) {
    const url = new URL(htmlText(href), origin);
    const rank = Number(/<strong class="kb-rankg-rank[^"]*">\s*(\d+)\s*<\/strong>/.exec(markup)?.[1]);
    const name = htmlText(/<span class="kb-rankg-title">(.*?)<\/span>/s.exec(markup)?.[1]);
    const tag = htmlText(/\bdata-genre="([^"]*)"/.exec(markup)?.[1]);
    const change = htmlText(/<span class="kb-rankg-change">\s*<span[^>]*>(.*?)<\/span>/s.exec(markup)?.[1]);
    if (url.searchParams.get('dt') !== rankDate || url.searchParams.get('rt') !== type ||
        url.searchParams.get('pd') !== 'day' || url.searchParams.get('platform') !== 'wx_minigame' ||
        Number(url.searchParams.get('rk')) !== rank) {
      throw new Error(`第 ${rank} 名的链接与所选平台、榜单、日期或排名不一致`);
    }
    ranks.push({
      rank,
      gameId: url.pathname.split('/').at(-1),
      name,
      prevRank: previousRank(rank, change),
      ...(change.endsWith('新进') ? { isNew: true } : {}),
      ...(tag ? { tag } : {}),
    });
  }

  const day = {
    rankDate,
    sourceUrl,
    sourceMethod: '解析游戏研究所 Pro 公共日榜页面的排名、游戏条目与较昨日变动标签。',
    ranks: ranks.sort((left, right) => left.rank - right.rank),
  };
  const errors = [];
  validateDay(day, `${board.name} ${rankDate}`, errors);
  if (errors.length) throw new Error(errors.join('\n'));
  return day;
}

export async function fetchWechatSnapshot(board, rankDate) {
  const url = wechatSourceUrl(board, rankDate);
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) {
    const retry = response.headers.get('retry-after');
    throw new Error(`公开榜单返回 HTTP ${response.status}${retry ? `，Retry-After ${retry}` : ''}`);
  }
  return readWechatSnapshot(await response.text(), board, rankDate);
}
