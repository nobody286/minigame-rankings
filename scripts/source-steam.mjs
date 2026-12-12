import { readFile } from 'node:fs/promises';
import { isDate } from './validate-ranks.mjs';

export const STEAM_ARCHIVE_FILE = new URL('../data/raw/steam-hourly.json', import.meta.url);
export const HOURS_PER_DAY = 24;
export const STEAM_BOARDS = [
  { id: 'steam-peak', name: 'Steam 日峰值榜', category: '峰值在线', channel: 'Steam', region: 'international', dimension: '峰值', metricName: '日峰值同时在线', metricUnit: '人' },
  { id: 'steam-average', name: 'Steam 日均榜', category: '平均在线', channel: 'Steam', region: 'international', dimension: '日均', metricName: '日均同时在线', metricUnit: '人' },
];

const origin = 'https://steamcharts.com';
const HOUR_MS = 3_600_000;
const REQUEST_CONCURRENCY = 3;

function parseObservations(game, dates) {
  if (!/^\d+$/.test(game.id) || !game.name?.trim() ||
      game.sourceUrl !== `${origin}/app/${game.id}/chart-data.json` || !Array.isArray(game.observations)) {
    throw new Error('Steam 样本的应用信息、观测格式或接口地址无效');
  }
  const countsByDate = new Map(dates.map(date => [date, new Map()]));
  for (const [timestamp, count] of game.observations) {
    if (!Number.isSafeInteger(timestamp) || !Number.isSafeInteger(count) || count < 0) {
      throw new Error(`${game.name} 的小时观测无效`);
    }
    const date = new Date(timestamp).toISOString().slice(0, 10);
    const hourly = countsByDate.get(date);
    if (!hourly) continue;
    const hour = Math.floor(timestamp / HOUR_MS);
    hourly.set(hour, hourly.has(hour) ? null : count);
  }

  const metrics = new Map();
  for (const [date, hourly] of countsByDate) {
    const counts = [...hourly.values()];
    if (counts.length === HOURS_PER_DAY && !counts.includes(null)) {
      metrics.set(date, { peak: Math.max(...counts), sum: counts.reduce((total, count) => total + count, 0) });
    }
  }
  return metrics;
}

export function rankSteamDays(games, sourceUrl, boards, dates) {
  if (dates.some(date => !isDate(date)) || games.length < 10 || new Set(games.map(game => game.id)).size !== games.length) {
    throw new Error('观测缺少有效的日期或独立游戏样本');
  }
  const gameMetrics = games.map(game => ({ game, metrics: parseObservations(game, dates) }));
  const availableDates = dates.filter(date => gameMetrics.every(({ metrics }) => metrics.has(date)));

  const results = new Map();
  for (const board of boards) {
    if (!STEAM_BOARDS.some(candidate => candidate.id === board.id)) continue;
    const byPeak = board.id === 'steam-peak';
    const days = new Map();
    for (const rankDate of availableDates) {
      const sorted = gameMetrics.map(({ game, metrics }) => {
        const { peak, sum } = metrics.get(rankDate);
        return { game, score: byPeak ? peak : sum };
      }).sort((left, right) => right.score - left.score || Number(left.game.id) - Number(right.game.id));
      const ranks = sorted.map(({ game, score }, index) => ({
        rank: index + 1,
        name: game.name,
        gameId: game.id,
        playersOnline: byPeak ? score : Math.round(score * 10 / HOURS_PER_DAY) / 10,
        observationCount: HOURS_PER_DAY,
        sourceUrl: game.sourceUrl,
      }));
      days.set(rankDate, {
        rankDate,
        sourceUrl,
        sourceMethod: byPeak
          ? '读取各游戏 Steam Charts 图表 JSON，取 UTC 当日 24 次观测的最大值，在固定样本内排序。'
          : '读取各游戏 Steam Charts 图表 JSON，计算 UTC 当日 24 次观测的算术平均值，在固定样本内排序。',
        ranks,
      });
    }
    results.set(board.id, days);
  }
  return results;
}

async function fetchGameObservations(game) {
  const { id, name, sourceUrl } = game;
  if (!/^\d+$/.test(id) || sourceUrl !== `${origin}/app/${id}/chart-data.json`) {
    throw new Error('Steam 样本接口地址无效');
  }
  const response = await fetch(sourceUrl, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) {
    const retry = response.headers.get('retry-after');
    throw new Error(`${name} 的 Steam Charts 数据返回 HTTP ${response.status}${retry ? `，Retry-After ${retry}` : ''}`);
  }
  return { id, name, sourceUrl, observations: await response.json() };
}

export async function collectSteamDays(boards, dates) {
  const { games, sourceUrl } = JSON.parse(await readFile(STEAM_ARCHIVE_FILE, 'utf8'));
  const sampledGames = [];
  for (let index = 0; index < games.length; index += REQUEST_CONCURRENCY) {
    const batch = games.slice(index, index + REQUEST_CONCURRENCY);
    sampledGames.push(...await Promise.all(batch.map(fetchGameObservations)));
  }
  return rankSteamDays(sampledGames, sourceUrl, boards, dates);
}
