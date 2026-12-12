(() => {
  const app = window.RB ||= {};
  const boardIndex = new Map();
  const daysByBoard = new Map();
  const calendarsByBoard = new Map();
  const regionLabels = { domestic: '国内平台', international: '国外平台' };
  const legacyRegions = { TapTap: 'domestic', Fortnite: 'international', Roblox: 'international', Steam: 'international' };
  let dataset;
  const dateFormatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium'
  });
  const numbers = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
  const nextDate = (date, offset) => new Date(Date.parse(date) + offset * 86400000).toISOString().slice(0, 10);
  const identity = record => record.gameId || record.id || record.name;

  function datesBetween(first, last) {
    const days = (Date.parse(last) - Date.parse(first)) / 86400000 + 1;
    return Array.from({ length: days }, (_, index) => nextDate(first, index));
  }

  // The comparison always uses the preceding calendar day in the same board.
  function computeChange(rank, previousRank, isFirstDate, hasPreviousDay, explicitlyNew = false) {
    if (isFirstDate) return { changeType: 'first', changeLabel: '首日无对比', delta: null };
    if (previousRank == null && explicitlyNew) return { changeType: 'new', changeLabel: 'NEW', delta: null };
    if (!hasPreviousDay && previousRank == null) return { changeType: 'missing', changeLabel: '无前日数据', delta: null };
    if (previousRank == null) return { changeType: 'new', changeLabel: 'NEW', delta: null };
    const delta = previousRank - rank;
    if (delta > 0) return { changeType: 'up', changeLabel: '↑' + delta, delta };
    if (delta < 0) return { changeType: 'down', changeLabel: '↓' + Math.abs(delta), delta };
    return { changeType: 'same', changeLabel: '持平', delta };
  }

  async function load() {
    if (location.protocol === 'file:') {
      dataset = window.RankboardOfflineData;
    } else {
      const response = await fetch('data.json', { cache: 'no-cache' });
      if (!response.ok) throw new Error('榜单文件读取失败（HTTP ' + response.status + '）。');
      dataset = await response.json();
    }
    if (!dataset?.boards?.length || !dataset.meta?.lastRankDate) {
      throw new Error('榜单数据缺失，请检查 data.json 或离线数据文件。');
    }
    const lastDate = dataset.meta.lastRankDate;
    const defaultRange = dataset.meta.dateRange || [nextDate(lastDate, -6), lastDate];
    boardIndex.clear();
    daysByBoard.clear();
    calendarsByBoard.clear();
    for (const board of dataset.boards) {
      boardIndex.set(board.id, {
        ...board,
        region: board.region || legacyRegions[board.channel],
        rankTimeZone: board.rankTimeZone || dataset.meta.rankTimeZone
      });
      const calendar = datesBetween(...(board.dateRange || defaultRange));
      calendarsByBoard.set(board.id, calendar);
      const inputDays = new Map(board.days.map(day => [day.rankDate, day]));
      const indexedDays = new Map();
      for (const day of inputDays.values()) {
        const previous = inputDays.get(nextDate(day.rankDate, -1));
        const previousRanks = new Map(previous?.ranks.map(row => [identity(row), row.rank]));
        const completePrevious = previous?.ranks.length >= 10 &&
          previous.ranks.every(row => row.rank >= 1 && row.rank <= previous.ranks.length);
        const records = day.ranks.map(row => {
          const previousRank = previousRanks.get(identity(row)) ?? row.prevRank ?? null;
          return {
            ...row,
            gameKey: identity(row),
            metricValue: row.metricValue ?? row.playersOnline ?? null,
            rankDate: day.rankDate,
            boardId: board.id,
            sourceUrl: row.sourceUrl || day.sourceUrl,
            sourceMethod: row.sourceMethod || day.sourceMethod,
            ...computeChange(row.rank, previousRank, day.rankDate === calendar[0], completePrevious, row.isNew === true)
          };
        }).sort((a, b) => a.rank - b.rank);
        indexedDays.set(day.rankDate, { ...day, ranks: records });
      }
      daysByBoard.set(board.id, indexedDays);
    }
    return dataset;
  }

  function getDay(boardId, date) {
    return daysByBoard.get(boardId)?.get(date);
  }

  function getRecords(boardId, date) {
    return getDay(boardId, date)?.ranks ?? [];
  }

  function formatUpdatedAt(timestamp) {
    const instant = new Date(timestamp);
    return timestamp && Number.isFinite(instant.getTime()) ? dateFormatter.format(instant) : '—';
  }

  function formatMetric(value) {
    if (value == null || !Number.isFinite(value)) return '—';
    if (value >= 1e8) return numbers.format(value / 1e8) + ' 亿';
    if (value >= 1e4) return numbers.format(value / 1e4) + ' 万';
    return numbers.format(value);
  }

  app.data = {
    load,
    computeChange,
    getMeta: () => dataset?.meta,
    getBoards: () => [...boardIndex.values()],
    getBoard: id => boardIndex.get(id),
    getDates: boardId => calendarsByBoard.get(boardId) ?? [],
    getRegionLabel: region => regionLabels[region] || '',
    getDay,
    getRecords,
    formatUpdatedAt,
    formatMetric
  };
})();
