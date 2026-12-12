import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const DATA_FILE = new URL('../data.json', import.meta.url);
export const WINDOW_DAYS = 7;
const DAY_MS = 86_400_000;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const BOARD_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const positiveInt = value => Number.isSafeInteger(value) && value > 0;

export function isDate(value) {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function addDays(date, amount) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + amount * DAY_MS).toISOString().slice(0, 10);
}

export function isSourceUrl(value) {
  if (!nonempty(value)) return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function validateDay(day, label, errors, gaps = errors, { requireTopTen = true } = {}) {
  if (!object(day)) {
    errors.push(`${label} 缺少日期快照对象`);
    return;
  }
  if (!isDate(day.rankDate)) errors.push(`${label} 的 rankDate 不是有效日期`);
  if (!isSourceUrl(day.sourceUrl)) errors.push(`${label} 缺少有效的 HTTP(S) 来源地址 sourceUrl`);
  if (!nonempty(day.sourceMethod)) errors.push(`${label} 缺少来源整理方式 sourceMethod`);
  if (day.partialRanks !== undefined && typeof day.partialRanks !== 'boolean') {
    errors.push(`${label} 的 partialRanks 须为布尔值`);
  }
  if (!Array.isArray(day.ranks)) {
    errors.push(`${label} 缺少 ranks 数组`);
    return;
  }
  if (!day.ranks.length) errors.push(`${label} 缺少排名记录`);

  const ranks = new Set();
  const games = new Set();
  for (const [index, row] of day.ranks.entries()) {
    const rowLabel = `${label} 第 ${index + 1} 条`;
    if (!object(row)) {
      errors.push(`${rowLabel} 缺少排名记录对象`);
      continue;
    }
    if (!positiveInt(row.rank)) errors.push(`${rowLabel} 的 rank 必须为正整数`);
    else if (ranks.has(row.rank)) errors.push(`${label} 的第 ${row.rank} 名重复`);
    ranks.add(row.rank);

    if (!nonempty(row.name)) errors.push(`${rowLabel} 缺少游戏名称 name`);
    if (row.gameId !== undefined && !nonempty(row.gameId)) errors.push(`${rowLabel} 的 gameId 必须为非空字符串`);
    const game = row.gameId ? `id:${row.gameId}` : `name:${String(row.name).trim()}`;
    if (games.has(game)) errors.push(`${rowLabel} 的 ${row.name} 重复出现`);
    games.add(game);

    if (row.downloads != null && (!Number.isSafeInteger(row.downloads) || row.downloads < 0)) {
      errors.push(`${rowLabel} 的 downloads 必须为非负整数或 null`);
    }
    if (row.playersOnline != null && (!Number.isFinite(row.playersOnline) || row.playersOnline < 0)) {
      errors.push(`${rowLabel} 的 playersOnline 必须为非负数或空值`);
    }
    if (row.metricValue != null && (!Number.isFinite(row.metricValue) || row.metricValue < 0)) {
      errors.push(`${rowLabel} 的 metricValue 必须为非负数或空值`);
    }
    if (row.observationCount != null && !positiveInt(row.observationCount)) {
      errors.push(`${rowLabel} 的 observationCount 必须为正整数或空值`);
    }
    if (row.prevRank != null && !positiveInt(row.prevRank)) errors.push(`${rowLabel} 的 prevRank 必须为正整数或空值`);
    if (row.isNew !== undefined && typeof row.isNew !== 'boolean') errors.push(`${rowLabel} 的 isNew 必须为布尔值`);
    if (row.isNew === true && row.prevRank != null) errors.push(`${rowLabel} 的新上榜标记和昨日名次冲突`);
    if (row.sourceUrl !== undefined && !isSourceUrl(row.sourceUrl)) errors.push(`${rowLabel} 的 sourceUrl 无效`);
    if (row.metricSourceUrl !== undefined && !isSourceUrl(row.metricSourceUrl)) errors.push(`${rowLabel} 的 metricSourceUrl 无效`);
    if (row.sourceMethod !== undefined && !nonempty(row.sourceMethod)) errors.push(`${rowLabel} 的 sourceMethod 无效`);
  }

  if (requireTopTen) {
    const missingRanks = Array.from({ length: 10 }, (_, index) => index + 1).filter(rank => !ranks.has(rank));
    if (missingRanks.length) gaps.push(`${label} 缺少前十名中的第 ${missingRanks.join('、')} 名`);
  }
}

function validRange(range) {
  return Array.isArray(range) && range.length === 2 && range.every(isDate) && range[0] <= range[1];
}

export function validate(data, { allowPartial = false } = {}) {
  const errors = [];
  const warnings = [];
  const gaps = allowPartial ? warnings : errors;
  const result = () => ({ ok: errors.length === 0, errors, warnings });
  if (!object(data) || !Array.isArray(data.boards)) {
    errors.push('缺少榜单数据或 boards 数组');
    return result();
  }

  const { meta, boards } = data;
  const lastDate = meta?.lastRankDate;
  let firstDate;
  if (!isDate(lastDate)) {
    errors.push('meta.lastRankDate 不是有效日期');
  } else {
    firstDate = addDays(lastDate, 1 - WINDOW_DAYS);
    if (!isDate(firstDate) || !Array.isArray(meta.dateRange) || meta.dateRange.length !== 2 ||
        meta.dateRange[0] !== firstDate || meta.dateRange[1] !== lastDate) {
      errors.push('meta.dateRange 必须从连续七天的首日开始，以 lastRankDate 结束');
    }
  }
  const updatedAt = meta?.updatedAt;
  if (typeof updatedAt !== 'string' || !TIMESTAMP_PATTERN.test(updatedAt) ||
      !isDate(updatedAt.slice(0, 10)) || !Number.isFinite(Date.parse(updatedAt))) {
    errors.push('meta.updatedAt 必须为包含时区的 ISO 8601 时间');
  }
  if (meta?.isPlaceholder === true) errors.push('数据包含占位标记');
  if (boards.length < 2) gaps.push(`榜单数量不足，当前 ${boards.length} 个，要求至少 2 个`);

  const boardIds = new Set();
  for (const [index, board] of boards.entries()) {
    const label = nonempty(board?.id) ? board.id : `第 ${index + 1} 个榜单`;
    if (!object(board)) {
      errors.push(`${label} 缺少榜单对象`);
      continue;
    }
    if (typeof board.id !== 'string' || !BOARD_ID_PATTERN.test(board.id)) errors.push(`${label} 的榜单 id 无效`);
    if (boardIds.has(board.id)) errors.push(`榜单 id ${label} 重复`);
    boardIds.add(board.id);
    for (const field of ['name', 'category', 'channel', 'dimension']) {
      if (!nonempty(board[field])) errors.push(`${label} 缺少 ${field}`);
    }
    if (board.metricName !== undefined && (!nonempty(board.metricName) || !nonempty(board.metricUnit))) {
      errors.push(`${label} 的公开指标需要名称和单位`);
    }
    if (board.region !== undefined && !['domestic', 'international'].includes(board.region)) {
      errors.push(`${label} 的 region 须为 domestic 或 international`);
    }
    if (board.archived !== undefined && typeof board.archived !== 'boolean') errors.push(`${label} 的 archived 须为布尔值`);
    if (board.archived && !validRange(board.dateRange)) errors.push(`${label} 缺少有效的归档日期范围`);
    const [start, end] = board.archived && validRange(board.dateRange) ? board.dateRange : [firstDate, lastDate];
    const requiresSevenDays = !board.archived || board.id === 'taptap-forum-daily';
    if (requiresSevenDays && isDate(start) && isDate(end) && addDays(start, WINDOW_DAYS - 1) !== end) {
      errors.push(`${label} 的日期范围须覆盖连续七天`);
    }
    if (board.periodRange !== undefined && (!board.archived || !validRange(board.periodRange) ||
        start !== end || board.periodRange[1] !== end)) {
      errors.push(`${label} 的汇总区间须以单日归档日期结束`);
    }
    if (board.rankTimeZone !== undefined) {
      try {
        if (!nonempty(board.rankTimeZone)) throw new RangeError();
        new Intl.DateTimeFormat('en', { timeZone: board.rankTimeZone });
      } catch {
        errors.push(`${label} 的 rankTimeZone 不是有效时区`);
      }
    }
    if (!Array.isArray(board.days)) {
      errors.push(`${label} 缺少 days 数组`);
      continue;
    }

    let previousDate = '';
    const dates = new Set();
    for (const day of board.days) {
      const date = day?.rankDate;
      validateDay(day, `${label} ${date ?? '未知日期'}`, errors, gaps, {
        requireTopTen: requiresSevenDays || !(start === end && day?.partialRanks)
      });
      if (!isDate(date)) continue;
      if (date <= previousDate) errors.push(`${label} 的日期 ${date} 重复或未按升序排列`);
      if (isDate(start) && (date < start || date > end)) errors.push(`${label} 的日期 ${date} 超出数据日期范围`);
      previousDate = date;
      dates.add(date);
    }
    if (requiresSevenDays && isDate(start)) {
      const expectedDates = Array.from({ length: WINDOW_DAYS }, (_, index) => addDays(start, index));
      const missingDates = expectedDates.filter(date => !dates.has(date));
      if (missingDates.length) gaps.push(`${label} 缺少日期 ${missingDates.join('、')}`);
    } else if (board.archived) {
      if (!dates.has(start) || !dates.has(end)) {
        gaps.push(`${label} 的归档日期范围缺少首日或末日数据`);
      }
    }
  }
  return result();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const data = JSON.parse(readFileSync(DATA_FILE, 'utf8'));
    const result = validate(data, { allowPartial: process.argv.includes('--allow-partial') });
    for (const warning of result.warnings) console.warn(`数据缺口｜${warning}`);
    for (const error of result.errors) console.error(`校验失败｜${error}`);
    if (result.ok) console.log(`数据校验通过，共 ${data.boards.length} 个榜单${result.warnings.length ? '（含上列公开数据缺口）' : ''}`);
    else process.exitCode = 1;
  } catch (error) {
    console.error(`无法读取榜单数据｜${error.message}`);
    process.exitCode = 2;
  }
}
