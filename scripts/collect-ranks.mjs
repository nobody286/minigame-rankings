import { closeSync, existsSync, openSync, readFileSync, rmSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { addDays, DATA_FILE, isDate, isSourceUrl, validate, validateDay, WINDOW_DAYS } from './validate-ranks.mjs';
import { BROWSER_FILE, renderBrowserData, replaceFile } from './write-browser-data.mjs';
import { fetchWechatSnapshot, WECHAT_BOARDS } from './source-wechat.mjs';
import { collectSteamDays, STEAM_BOARDS } from './source-steam.mjs';
import { collectRobloxDays, ROBLOX_BOARDS } from './source-roblox.mjs';
import { collectFortniteDays, FORTNITE_BOARDS } from './source-fortnite.mjs';

const LOCK_FILE = new URL('../data/.ranks-update.lock', import.meta.url);
const TAPTAP_DAILY_ID = 'taptap-forum-daily';

function yesterdayAt(now, timeZone) {
  const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short' });
  return addDays(formatter.format(now), -1);
}

function windowDates(lastDate) {
  const firstDate = addDays(lastDate, 1 - WINDOW_DAYS);
  return Array.from({ length: WINDOW_DAYS }, (_, index) => addDays(firstDate, index));
}

function manualSnapshotFile(boardId, rankDate) {
  return new URL(`../data/manual/${boardId}/${rankDate}.json`, import.meta.url);
}

function readApiUrls() {
  const urls = JSON.parse(process.env.RANK_API_URLS || '{}');
  if (!urls || typeof urls !== 'object' || Array.isArray(urls)) {
    throw new Error('RANK_API_URLS 必须是由榜单 id 映射到 API 地址的 JSON 对象');
  }
  return urls;
}

async function readApiSnapshot(template, rankDate, boardId) {
  const url = typeof template === 'string' ? template.replaceAll('{date}', rankDate) : null;
  if (!isSourceUrl(url)) throw new Error('API 地址无效');
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  // 接入真实开放 API 时，在这里把响应转换为日期快照对象。
  // 响应须保留榜单日期、原始来源与公开指标。
  const day = await response.json();
  if (!day || day.rankDate !== rankDate) throw new Error('响应未确认请求日期');
  if (boardId === TAPTAP_DAILY_ID) return day;
  return {
    ...day,
    sourceUrl: day.sourceUrl ?? response.url,
    sourceMethod: day.sourceMethod ?? '公开 JSON 接口，按榜单日期采集',
  };
}

function validateSnapshot(day, id, rankDate) {
  if (!day || day.rankDate !== rankDate) throw new Error('快照日期与请求日期不匹配');
  const errors = [];
  validateDay(day, `${id} ${rankDate}`, errors);
  if (id === TAPTAP_DAILY_ID && Array.isArray(day.ranks) &&
      day.ranks.some(row => !Number.isSafeInteger(row?.metricValue) || row.metricValue < 1)) {
    errors.push('TapTap 社区讨论日榜的 metricValue 须为正整数入选帖数');
  }
  if (errors.length) throw new Error(errors.join('；'));
  return { ...day, ranks: [...day.ranks].sort((a, b) => a.rank - b.rank) };
}

function isCompleteDay(day) {
  if (!day) return false;
  const errors = [];
  validateDay(day, day.rankDate, errors);
  return errors.length === 0;
}

async function collectDay(board, rankDate, apiUrls, existing, loadSourceDays) {
  if (Object.hasOwn(apiUrls, board.id)) {
    try {
      const response = await readApiSnapshot(apiUrls[board.id], rankDate, board.id);
      return validateSnapshot(response, board.id, rankDate);
    } catch (error) {
      console.warn(`${board.id} ${rankDate} API｜${error.message}`);
    }
  }
  if (loadSourceDays && !isCompleteDay(existing)) {
    try {
      const snapshot = (await loadSourceDays()).get(board.id)?.get(rankDate);
      if (!snapshot) throw new Error('公开来源未提供完整快照');
      return validateSnapshot(snapshot, board.id, rankDate);
    } catch (error) {
      console.warn(`${board.id} ${rankDate} ${board.channel}｜${error.message}`);
    }
  }
  if (WECHAT_BOARDS.some(wechat => wechat.id === board.id)) {
    try {
      const snapshot = await fetchWechatSnapshot(board, rankDate);
      return validateSnapshot(snapshot, board.id, rankDate);
    } catch (error) {
      console.warn(`${board.id} ${rankDate} 公开榜单｜${error.message}`);
    }
  }

  const manualFile = manualSnapshotFile(board.id, rankDate);
  if (existsSync(manualFile)) {
    const snapshot = JSON.parse(readFileSync(manualFile, 'utf8').replace(/^\uFEFF/, ''));
    return validateSnapshot(snapshot, board.id, rankDate);
  }
  if (existing) return validateSnapshot(existing, board.id, rankDate);
  throw new Error('缺少当天的完整公开快照，可录入 data/manual');
}

async function collectBoardDays(board, dates, requestedDate, apiUrls, existing, loadSourceDays) {
  const days = [];
  const failures = [];
  for (const date of dates) {
    const saved = existing.get(date);
    if (date !== requestedDate && isCompleteDay(saved)) {
      days.push(saved);
      continue;
    }
    try {
      days.push(await collectDay(board, date, apiUrls, saved, loadSourceDays));
    } catch (error) {
      failures.push(`${board.id} ${date}｜${error.message}`);
    }
  }
  return { days, failures };
}

async function collectTapTapBoard(board, requestedDate, apiUrls, existing) {
  if (requestedDate < board.dateRange[0]) return board;
  const lastDate = requestedDate > board.dateRange[1] ? requestedDate : board.dateRange[1];
  const dates = windowDates(lastDate);
  const hasInput = Object.hasOwn(apiUrls, board.id) || dates.some(date =>
    (date === requestedDate || !isCompleteDay(existing.get(date))) && existsSync(manualSnapshotFile(board.id, date)));
  if (!hasInput) return board;

  const { days, failures } = await collectBoardDays(board, dates, requestedDate, apiUrls, existing);
  if (failures.length) {
    failures.forEach(failure => console.warn(`TapTap 采集缺口｜${failure}`));
    return board;
  }
  return { ...board, dateRange: [dates[0], lastDate], days };
}

function addSteamPreviousRanks(days) {
  return days.map((day, index) => {
    if (index === 0) return day;
    const previousRanks = new Map(days[index - 1].ranks.map(row => [row.gameId, row.rank]));
    return {
      ...day,
      ranks: day.ranks.map(row => {
        const previousRank = row.gameId && previousRanks.get(row.gameId);
        return previousRank && row.prevRank == null && !row.isNew ? { ...row, prevRank: previousRank } : row;
      }),
    };
  });
}

function saveUpdate(data) {
  const json = JSON.stringify(data, null, 2) + '\n';
  const browser = renderBrowserData(data);
  const previousBrowser = existsSync(BROWSER_FILE) ? readFileSync(BROWSER_FILE) : null;
  replaceFile(BROWSER_FILE, browser);
  try {
    replaceFile(DATA_FILE, json);
  } catch (error) {
    if (previousBrowser) replaceFile(BROWSER_FILE, previousBrowser);
    else rmSync(BROWSER_FILE, { force: true });
    throw error;
  }
}

async function collect() {
  const current = JSON.parse(readFileSync(DATA_FILE, 'utf8'));
  const currentResult = validate(current, { allowPartial: true });
  if (!currentResult.ok) throw new Error(currentResult.errors.join('\n'));
  if (current.boards.length < 2) throw new Error('请先在 data.json 录入至少两个真实榜单的定义');

  const now = new Date();
  const rankTimeZone = current.meta.rankTimeZone ?? 'UTC';
  const yesterday = yesterdayAt(now, rankTimeZone);
  const explicitDate = process.argv[2] || process.env.RANK_DATE;
  const requestedDate = explicitDate || yesterday;
  if (!isDate(requestedDate)) throw new Error('数据日期须为有效的 YYYY-MM-DD');
  if (requestedDate > yesterday) throw new Error(`数据日期须为已结束的 ${rankTimeZone} 自然日，最晚可选 ${yesterday}`);

  const lastDate = requestedDate > current.meta.lastRankDate ? requestedDate : current.meta.lastRankDate;
  const dates = windowDates(lastDate);
  const firstDate = dates[0];
  if (requestedDate < firstDate) throw new Error(`数据日期早于当前更新窗口 ${firstDate} 至 ${lastDate}`);
  const apiUrls = readApiUrls();
  const failures = [];
  const existingByBoard = new Map(current.boards.map(board => [board.id, new Map(board.days.map(day => [day.rankDate, day]))]));
  const sourceLoaders = new Map();
  const sources = [
    [STEAM_BOARDS, collectSteamDays],
    [ROBLOX_BOARDS, collectRobloxDays],
    [FORTNITE_BOARDS, collectFortniteDays]
  ];
  for (const [registry, collectDays] of sources) {
    const boards = current.boards.filter(board => registry.some(item => item.id === board.id));
    const missingDates = dates.filter(date => boards.some(board => !isCompleteDay(existingByBoard.get(board.id).get(date))));
    let pending;
    for (const { id } of boards) sourceLoaders.set(id, () => pending ??= collectDays(boards, missingDates));
  }

  const capturedBoards = await Promise.all(current.boards.map(async board => {
    const existing = existingByBoard.get(board.id);
    if (board.id === TAPTAP_DAILY_ID && board.archived) {
      const tapTapYesterday = yesterdayAt(now, board.rankTimeZone ?? 'Asia/Shanghai');
      const tapTapDate = explicitDate || tapTapYesterday;
      return tapTapDate <= tapTapYesterday ? collectTapTapBoard(board, tapTapDate, apiUrls, existing) : board;
    }
    if (board.archived) return board;

    const useSteam = STEAM_BOARDS.some(source => source.id === board.id);
    const capture = await collectBoardDays(board, dates, requestedDate, apiUrls, existing, sourceLoaders.get(board.id));
    const { days } = capture;
    failures.push(...capture.failures);
    return { ...board, days: useSteam ? addSteamPreviousRanks(days) : days };
  }));

  let boards = capturedBoards;
  let publishedRange = [firstDate, lastDate];
  if (failures.length) {
    failures.forEach(failure => console.warn(`采集缺口｜${failure}`));
    boards = current.boards.map((board, index) => board.archived ? capturedBoards[index] : board);
    publishedRange = current.meta.dateRange;
    // 国外窗口有缺口时保留上次完整数据，独立校验 TapTap 更新。
    process.exitCode = 3;
  }
  if (isDeepStrictEqual(boards, current.boards)) {
    if (!failures.length) console.log('采集结果与现有数据一致。');
    return;
  }

  const data = {
    ...current,
    meta: {
      ...current.meta,
      lastRankDate: publishedRange[1],
      dateRange: publishedRange,
      updatedAt: new Date().toISOString(),
    },
    boards,
  };
  const result = validate(data);
  if (!result.ok) throw new Error(result.errors.join('\n'));
  saveUpdate(data);
  console.log(`已更新榜单数据，国外榜单覆盖 ${publishedRange[0]} 至 ${publishedRange[1]}。`);
  const tapTap = boards.find(board => board.id === TAPTAP_DAILY_ID);
  if (tapTap?.dateRange) console.log(`TapTap 覆盖 ${tapTap.dateRange[0]} 至 ${tapTap.dateRange[1]}。`);
}

let lock;
try {
  lock = openSync(LOCK_FILE, 'wx');
  await collect();
} catch (error) {
  const message = error.code === 'EEXIST' ? '已有采集进程或上次运行遗留 .ranks-update.lock' : error.message;
  console.error(`采集失败｜${message}`);
  process.exitCode = 1;
} finally {
  if (lock !== undefined) {
    closeSync(lock);
    rmSync(LOCK_FILE, { force: true });
  }
}
