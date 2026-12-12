import { readFile } from 'node:fs/promises';
import { addDays, isDate } from './validate-ranks.mjs';

export const ROBLOX_ARCHIVE_FILE = new URL('../data/raw/roblox-rolimons.json', import.meta.url);
export const ROBLOX_CATALOG_URL = 'https://www.rolimons.com/games';
export const ROBLOX_BOARDS = [
  {
    id: 'roblox-visits',
    name: 'Roblox 新增访问榜',
    category: '游玩与访问',
    channel: 'Roblox',
    region: 'international',
    dimension: '新增访问',
    metricName: '日新增访问',
    metricUnit: '次',
    metricDefinition: '固定样本内，以相邻 UTC 00:00 的累计访问计数差排序。访问包含重复游玩。',
  },
  {
    id: 'roblox-peak',
    name: 'Roblox 在线峰值榜',
    category: '峰值在线',
    channel: 'Roblox',
    region: 'international',
    dimension: '在线峰值',
    metricName: '小时采样峰值在线',
    metricUnit: '人',
    metricDefinition: '固定样本内，取 UTC 自然日 24 个整点的同时在线人数最大值。',
  },
];

const HOUR_SECONDS = 3_600;
const DAY_HOURS = 24;
const MINIMUM_GAMES = 10;
const REQUEST_CONCURRENCY = 2;
const gameUrl = id => `https://www.rolimons.com/game/${id}`;
const dateStart = date => Date.parse(date + 'T00:00:00Z') / 1_000;
const isCount = value => Number.isSafeInteger(value) && value >= 0;

function gameHours(candidate) {
  const observations = new Map();
  if (!/^\d+$/.test(candidate.id) || !candidate.name.trim() || candidate.sourceUrl !== gameUrl(candidate.id)) {
    throw new Error('Roblox 游戏样本信息无效');
  }
  for (const [timestamp, players, visits] of candidate.observations ?? []) {
    if (!isCount(timestamp) || timestamp % HOUR_SECONDS !== 0 || !isCount(players) || !isCount(visits)) continue;
    observations.set(timestamp, observations.has(timestamp) ? null : { players, visits });
  }
  return observations;
}

function measureDay(hours, date) {
  const start = dateStart(date);
  const day = Array.from({ length: DAY_HOURS + 1 }, (_, index) => hours.get(start + index * HOUR_SECONDS));
  if (day.some(point => !point) || day.some((point, index) => index > 0 && point.visits < day[index - 1].visits)) {
    return null;
  }
  return {
    visits: day.at(-1).visits - day[0].visits,
    peak: Math.max(...day.slice(0, DAY_HOURS).map(point => point.players)),
  };
}

function archiveCohort(archive) {
  const { candidates, dates, sourceUrl, cohortIds } = archive;
  if (sourceUrl !== ROBLOX_CATALOG_URL || !Array.isArray(candidates) || !Array.isArray(dates) ||
      dates.length !== 7 || dates.some((date, index) => !isDate(date) || (index && date !== addDays(dates[index - 1], 1))) ||
      (cohortIds !== undefined && !Array.isArray(cohortIds)) ||
      new Set(candidates.map(game => game.id)).size !== candidates.length) {
    throw new Error('Roblox 原始归档的目录、样本或七天窗口无效');
  }
  const eligible = candidates.filter(game => {
    const hours = gameHours(game);
    return dates.every(date => measureDay(hours, date));
  });
  const cohort = cohortIds === undefined ? eligible : eligible.filter(game => cohortIds.includes(game.id));
  if (cohortIds !== undefined && cohort.length !== cohortIds.length) {
    throw new Error('Roblox 固定样本成员有重复或缺少完整观测');
  }
  if (cohort.length < MINIMUM_GAMES) throw new Error('Roblox 归档缺少至少十个完整样本');
  return cohort;
}

function rankRobloxDays(sample, boards, dates) {
  const gameMetrics = sample.map(game => ({ game, hours: gameHours(game) }));
  const results = new Map(boards.filter(board => ROBLOX_BOARDS.some(candidate => candidate.id === board.id))
    .map(board => [board.id, new Map()]));
  for (const date of dates) {
    if (!isDate(date)) throw new Error('Roblox 日期必须为 YYYY-MM-DD');
    const measurements = gameMetrics.map(({ game, hours }) => ({ game, metrics: measureDay(hours, date) }));
    if (measurements.some(({ metrics }) => !metrics)) continue;
    for (const [id, days] of results) {
      const byVisits = id === 'roblox-visits';
      const scoreKey = byVisits ? 'visits' : 'peak';
      const ordered = [...measurements].sort((left, right) =>
        right.metrics[scoreKey] - left.metrics[scoreKey] || Number(left.game.id) - Number(right.game.id));
      days.set(date, {
        rankDate: date,
        sourceUrl: ROBLOX_CATALOG_URL,
        sourceMethod: byVisits
          ? '从 Rolimon’s 公开游戏历史取相邻 UTC 00:00 的 Roblox 累计访问量，两者作差后在固定样本内排序。'
          : '从 Rolimon’s 公开游戏历史取 UTC 当日 24 个整点的 Roblox 同时在线人数，取最大值后在固定样本内排序。',
        ranks: ordered.map(({ game, metrics }, index) => ({
          rank: index + 1,
          name: game.name,
          gameId: game.id,
          metricValue: metrics[scoreKey],
          observationCount: byVisits ? 2 : DAY_HOURS,
          sourceUrl: game.sourceUrl,
        })),
      });
    }
  }
  return results;
}

export async function readArchivedRobloxBoards() {
  const archive = JSON.parse(await readFile(ROBLOX_ARCHIVE_FILE, 'utf8'));
  const sample = archiveCohort(archive);
  const ranked = rankRobloxDays(sample, ROBLOX_BOARDS, archive.dates);
  return ROBLOX_BOARDS.map(board => ({ ...board, days: [...ranked.get(board.id).values()] }));
}

function parseHistory(html, name) {
  const json = /<script\b[^>]*\bid="game_history_json"[^>]*>([^<]+)<\/script>/i.exec(html)?.[1];
  if (!json) throw new Error(`${name} 的 Rolimon’s 历史数据缺失`);
  const history = JSON.parse(json);
  const { timestamps, players, visits } = history;
  if (![timestamps, players, visits].every(series => Array.isArray(series) && series.length === history.num_points)) {
    throw new Error(`${name} 的 Rolimon’s 历史数据结构变更`);
  }
  return timestamps.map((timestamp, index) => [timestamp, players[index], visits[index]]);
}

async function fetchGameHistory(game) {
  const response = await fetch(game.sourceUrl, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) {
    const retry = response.headers.get('retry-after');
    throw new Error(`${game.name} 的 Rolimon’s 公共游戏历史返回 HTTP ${response.status}${retry ? `，Retry-After ${retry}` : ''}`);
  }
  return { ...game, observations: parseHistory(await response.text(), game.name) };
}

export async function collectRobloxDays(boards, dates) {
  const archive = JSON.parse(await readFile(ROBLOX_ARCHIVE_FILE, 'utf8'));
  const sample = archiveCohort(archive);
  const games = [];
  for (let index = 0; index < sample.length; index += REQUEST_CONCURRENCY) {
    games.push(...await Promise.all(sample.slice(index, index + REQUEST_CONCURRENCY).map(fetchGameHistory)));
  }
  return rankRobloxDays(games, boards, dates);
}
