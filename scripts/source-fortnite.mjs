import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { addDays, isDate, validateDay } from './validate-ranks.mjs';

const root = 'https://api.fortnite.com/ecosystem/v1';
const docsUrl = root + '/docs';
const archiveFile = new URL('../data/raw/fortnite-islands.json', import.meta.url);
const rankCutoff = 20;
const snapshotHour = '23:00:00.000Z';
const fullDay = '00:00:00.000Z';
const islandCodePattern = /^\d{4}-\d{4}-\d{4}$/;
const requestIntervalMs = 1_250;
const retryDelaysMs = [8_000, 24_000];

const genres = [
  { slug: 'party-mini-games', label: '派对与小游戏' },
  { slug: 'simulation-tycoon', label: '模拟经营' },
  { slug: 'horror', label: '恐怖' },
];

export const FORTNITE_BOARDS = genres.map(({ slug, label }) => ({
  id: 'fortnite-' + slug,
  name: 'Fortnite ' + label + '榜',
  category: '类型热榜',
  channel: 'Fortnite',
  region: 'international',
  dimension: label,
  metricName: '游玩次数',
  metricUnit: '次',
  metricDefinition: 'Epic 统计 UTC 自然日内开始游玩的会话次数，同一玩家多次开始会分别计数。',
  rankCutoff,
  sourceLabel: 'Epic 官方榜单',
  rankMethod: 'Epic 对应类型榜 23:00 UTC 官方排名，归档前 20 名。',
}));

function rankingUrl(slug, date) {
  return `${root}/genres/${slug}/rankings?at=${date}T${snapshotHour}&size=${rankCutoff}`;
}

function metricsUrl(code, firstDate, lastDate) {
  return `${root}/islands/${code}/metrics/day?from=${firstDate}T${fullDay}&to=${addDays(lastDate, 1)}T${fullDay}`;
}

async function readJson(url) {
  await delay(requestIntervalMs);
  for (const backoff of [...retryDelaysMs, null]) {
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) return response.json();
    const retry = response.headers.get('retry-after');
    const retryAfterMs = !retry ? 0 : /^\d+$/.test(retry)
      ? Number(retry) * 1_000
      : Math.max(0, Date.parse(retry) - Date.now());
    const waitMs = Math.max(backoff ?? 0, retryAfterMs || 0);
    if (![429, 502, 503, 504].includes(response.status) || backoff === null || waitMs > 60_000) {
      const message = `Fortnite Data API HTTP ${response.status}${retry ? `，Retry-After ${retry}` : ''}｜${url}`;
      throw Object.assign(new Error(message), { status: response.status });
    }
    await response.body?.cancel();
    await delay(waitMs);
  }
}

function checkRanking(snapshot) {
  const { slug, rankDate, sourceUrl, response } = snapshot;
  if (!isDate(rankDate) || sourceUrl !== rankingUrl(slug, rankDate) ||
      response?.meta?.snapshot !== `${rankDate}T${snapshotHour}` ||
      response.meta.snapshotAvailable !== true || response.meta.count !== rankCutoff ||
      !Array.isArray(response.data) || response.data.length !== rankCutoff ||
      response.data.some((row, index) => row.rank !== index + 1 || !islandCodePattern.test(row.islandCode)) ||
      new Set(response.data.map(row => row.islandCode)).size !== rankCutoff) {
    throw new Error(`Fortnite ${slug} ${rankDate} 缺少可核验的官方前 ${rankCutoff} 名快照`);
  }
}

async function readRanking({ slug, rankDate }) {
  const sourceUrl = rankingUrl(slug, rankDate);
  const snapshot = { slug, rankDate, sourceUrl, response: await readJson(sourceUrl) };
  checkRanking(snapshot);
  return snapshot;
}

function hasIslandTitle(details, code) {
  return details?.code === code && typeof details.title === 'string' && Boolean(details.title.trim());
}

async function collectArchive(boards, dates, knownDetails = new Map(), { allowMissingMetrics = false } = {}) {
  const sortedDates = [...new Set(dates)].sort();
  if (!sortedDates.length || sortedDates.some(date => !isDate(date))) throw new Error('Fortnite 数据日期无效');
  const requests = boards.flatMap(board => sortedDates.map(rankDate => ({
    slug: board.id.slice('fortnite-'.length),
    rankDate,
  })));
  const snapshots = [];
  for (const request of requests) snapshots.push(await readRanking(request));
  const codes = [...new Set(snapshots.flatMap(snapshot => snapshot.response.data.map(row => row.islandCode)))].sort();
  const islands = {};
  for (const code of codes) {
    const detailsUrl = `${root}/islands/${code}`;
    const details = knownDetails.get(code) ?? await readJson(detailsUrl);
    if (!hasIslandTitle(details, code)) throw new Error(`Fortnite 岛屿 ${code} 缺少有效的官方名称`);
    const playsUrl = metricsUrl(code, sortedDates[0], sortedDates.at(-1));
    islands[code] = { detailsUrl, details, playsUrl };
  }

  for (const island of Object.values(islands)) {
    try {
      const metrics = await readJson(island.playsUrl);
      if (!Array.isArray(metrics?.plays)) throw new Error('Epic 未提供游玩次数序列');
      island.metrics = metrics;
    } catch (error) {
      if (!allowMissingMetrics) throw error;
      console.warn(`Fortnite 游玩次数缺口｜${island.details.code}｜${error.message}`);
      if (error.status === 429) {
        console.warn('Fortnite 游玩次数请求仍受限，本次发布已核验的排名和可用指标。');
        break;
      }
    }
  }
  return { collectedAt: new Date().toISOString(), docsUrl, snapshots, islands };
}

function playsOn(island, code, rankDate, allowMissingMetrics) {
  const expectedDetailsUrl = `${root}/islands/${code}`;
  if (island?.detailsUrl !== expectedDetailsUrl || !hasIslandTitle(island.details, code)) {
    throw new Error(`Fortnite 岛屿 ${code} 缺少有效的官方名称`);
  }
  const requestUrl = new URL(island.playsUrl);
  const from = requestUrl.searchParams.get('from')?.slice(0, 10);
  const until = requestUrl.searchParams.get('to')?.slice(0, 10);
  if (!isDate(from) || !isDate(until) || rankDate < from || rankDate >= until ||
      island.playsUrl !== metricsUrl(code, from, addDays(until, -1))) {
    throw new Error(`Fortnite 岛屿 ${code} 的游玩次数链接未覆盖 ${rankDate}`);
  }
  if (!island.metrics && allowMissingMetrics) return null;
  if (!Array.isArray(island.metrics?.plays)) throw new Error(`Fortnite 岛屿 ${code} 缺少游玩次数序列`);
  const points = island.metrics.plays.filter(entry => entry.timestamp === `${rankDate}T${fullDay}`);
  if (points.length > 1) throw new Error(`Fortnite 岛屿 ${code} ${rankDate} 的游玩次数重复`);
  const [day] = points;
  if (!day || day.value === null) return null;
  if (!Number.isSafeInteger(day.value) || day.value < 0) throw new Error(`Fortnite 岛屿 ${code} ${rankDate} 的游玩次数无效`);
  return day.value;
}

export function buildFortniteBoards(archive, boards = FORTNITE_BOARDS, { allowMissingMetrics = false } = {}) {
  return boards.map(board => {
    const slug = board.id.slice('fortnite-'.length);
    const snapshots = archive.snapshots.filter(snapshot => snapshot.slug === slug)
      .sort((left, right) => left.rankDate.localeCompare(right.rankDate));
    const days = snapshots.map(snapshot => {
      checkRanking(snapshot);
      const { rankDate, sourceUrl, response } = snapshot;
      const day = {
        rankDate,
        sourceUrl,
        sourceMethod: '直接转录 Epic 类型榜 23:00 UTC 官方快照前 20 名。游玩次数读取各岛屿的 UTC 自然日会话开始量。',
        snapshotAt: response.meta.snapshot,
        snapshotSize: response.meta.total,
        ranks: response.data.map(({ islandCode, rank }) => {
          const island = archive.islands[islandCode];
          const metricValue = playsOn(island, islandCode, rankDate, allowMissingMetrics);
          return {
            rank,
            gameId: islandCode,
            name: island.details.title.trim(),
            metricValue,
            metricSourceUrl: island.playsUrl,
          };
        }),
      };
      const errors = [];
      validateDay(day, `${board.name} ${rankDate}`, errors);
      if (errors.length) throw new Error(errors.join('\n'));
      return day;
    });
    return { ...board, days };
  });
}

export async function collectFortniteDays(boards, dates) {
  if (!dates.length) return new Map();
  const requested = FORTNITE_BOARDS.filter(board => boards.some(candidate => candidate.id === board.id));
  if (!requested.length) return new Map();
  const originalArchive = JSON.parse(await readFile(archiveFile, 'utf8'));
  const knownDetails = new Map(Object.entries(originalArchive.islands)
    .filter(([code, island]) => hasIslandTitle(island.details, code))
    .map(([code, island]) => [code, island.details]));
  for (const board of boards) {
    for (const day of board.days ?? []) {
      for (const row of day.ranks) {
        if (islandCodePattern.test(row.gameId) && row.name?.trim()) {
          knownDetails.set(row.gameId, { code: row.gameId, title: row.name });
        }
      }
    }
  }
  const options = { allowMissingMetrics: true };
  const archive = await collectArchive(requested, dates, knownDetails, options);
  return new Map(buildFortniteBoards(archive, requested, options).map(board => [
    board.id, new Map(board.days.map(day => [day.rankDate, day])),
  ]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [command, argument, archiveOutput] = process.argv.slice(2);
    if (command === '--capture') {
      if (!isDate(argument) || !archiveOutput) throw new Error('用法：--capture YYYY-MM-DD <新归档文件>');
      const dates = Array.from({ length: 7 }, (_, index) => addDays(argument, index - 6));
      const archive = await collectArchive(FORTNITE_BOARDS, dates);
      buildFortniteBoards(archive);
      await writeFile(archiveOutput, JSON.stringify(archive) + '\n', { flag: 'wx' });
      console.log(`已归档 Fortnite ${archive.snapshots.length} 个榜单快照和 ${Object.keys(archive.islands).length} 张岛屿记录`);
    } else {
      const archive = JSON.parse(await readFile(archiveFile, 'utf8'));
      const boards = buildFortniteBoards(archive);
      const rendered = JSON.stringify(boards, null, 2) + '\n';
      if (command) await writeFile(command, rendered);
      else process.stdout.write(rendered);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
