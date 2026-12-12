(() => {
  const { data, charts, excel } = window.RB;
  const get = id => document.getElementById(id);
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const state = { region: '', channel: '', category: '', boardId: '', date: '', gameKey: '', range: '7', start: '', end: '', barMode: 'day' };
  const boardDates = () => data.getDates(state.boardId);
  const displayRange = (first, last) => first === last ? first : first + ' 至 ' + last;

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text != null) element.textContent = text;
    return element;
  }

  function choice(key, label, active, onClick, className) {
    const button = node('button', className, label);
    button.type = 'button';
    button.dataset.key = key;
    button.setAttribute('aria-pressed', String(active));
    button.addEventListener('click', onClick);
    return button;
  }

  function replaceChoices(container, children) {
    const focused = container.contains(document.activeElement) && document.activeElement.dataset.key;
    container.replaceChildren(...children);
    if (focused) children.find(button => button.dataset.key === focused)?.focus({ preventScroll: true });
  }

  function activeBoards({ byChannel = true, byCategory = true } = {}) {
    return data.getBoards().filter(board =>
      (!state.region || board.region === state.region) &&
      (!byChannel || !state.channel || board.channel === state.channel) &&
      (!byCategory || !state.category || board.category === state.category));
  }

  function games() {
    const result = new Map();
    const preferred = [state.date, ...boardDates().slice().reverse()];
    for (const date of new Set(preferred)) {
      for (const row of data.getRecords(state.boardId, date)) {
        if (!result.has(row.gameKey)) result.set(row.gameKey, row.name);
      }
    }
    return result;
  }

  function rangeDates() {
    const dates = boardDates();
    if (state.range === 'custom') return dates.filter(date => date >= state.start && date <= state.end);
    if (state.range === '7') return dates;
    const end = dates.indexOf(state.date) + 1;
    return dates.slice(Math.max(0, end - Number(state.range)), end);
  }

  function updateBoard(boardId) {
    const changed = boardId !== state.boardId;
    state.boardId = boardId;
    const dates = boardDates();
    if (changed) {
      const first = dates[0], last = dates.at(-1);
      if (!dates.includes(state.date)) state.date = dates.findLast(date => data.getDay(boardId, date)) || last;
      if (state.range !== 'custom' || !state.start || state.date < state.start || state.date > state.end) {
        state.start = first;
        state.end = last;
      } else {
        state.start = state.start < first ? first : state.start;
        state.end = state.end > last ? last : state.end;
      }
      if (dates.length === 1) {
        state.range = '7';
        state.barMode = 'day';
      }
    }
    const options = games();
    if (changed || !options.has(state.gameKey)) state.gameKey = options.keys().next().value || '';
    render();
  }

  function selectDate(date) {
    state.date = date;
    if (state.range === 'custom') {
      if (date < state.start) state.start = date;
      if (date > state.end) state.end = date;
    }
    render();
  }

  function chooseGame(gameKey) {
    state.gameKey = gameKey;
    get('game').value = gameKey;
    renderList();
    renderLine();
  }

  function renderFilters() {
    const board = data.getBoard(state.boardId);
    const boards = activeBoards();
    const boardSelect = get('boardSelect');
    boardSelect.hidden = boards.length <= 8;
    get('boards').hidden = !boardSelect.hidden;
    if (boardSelect.hidden) {
      const buttons = boards.map(item => choice(item.id, item.name, item.id === state.boardId, () => updateBoard(item.id)));
      replaceChoices(get('boards'), buttons);
    } else {
      get('boards').replaceChildren();
      boardSelect.replaceChildren(...boards.map(item => new Option(item.name, item.id)));
      boardSelect.value = state.boardId;
    }
    const calendar = boardDates();
    const period = board.periodRange;
    const timeZone = board.rankTimeZone === 'Asia/Shanghai' ? '北京时间' : board.rankTimeZone;
    const dates = calendar.map(date => {
      const day = weekdays[new Date(date + 'T00:00:00Z').getUTCDay()];
      const button = choice(date, date.slice(5).replace('-', '/'), date === state.date, () => selectDate(date), 'date');
      const missing = !data.getDay(state.boardId, date);
      button.append(node('small', '', day));
      button.setAttribute('aria-label', date + ' ' + day + (missing ? ' 暂无数据' : ''));
      if (missing) button.dataset.missing = '';
      return button;
    });
    const dateGroup = get('dates');
    dateGroup.toggleAttribute('data-single', dates.length === 1);
    dateGroup.hidden = Boolean(period);
    const datesLabel = get('datesLabel');
    datesLabel.textContent = (period ? '统计区间' : '数据日期') + (timeZone ? ' · ' + timeZone : '');
    get('periodCalendar').hidden = !period;
    get('periodCalendar').textContent = period ? displayRange(...period) : '';
    replaceChoices(dateGroup, dates);
    get('game').replaceChildren(...Array.from(games(), ([key, name]) => new Option(name, key)));
    get('game').value = state.gameKey;
    get('game').disabled = !state.gameKey;
    get('range').hidden = calendar.length === 1;
    for (const button of get('range').querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.days === state.range));
    }
    get('completeRange').textContent = '完整 ' + calendar.length + ' 天';
    get('customRange').hidden = calendar.length === 1 || state.range !== 'custom';
    const start = get('rangeStart');
    const end = get('rangeEnd');
    start.min = calendar[0];
    start.max = state.end;
    end.min = state.start;
    end.max = calendar.at(-1);
    start.value = state.start;
    end.value = state.end;
    get('currentDateLabel').textContent = period ? '统计区间' : '数据日期';
    get('currentDate').textContent = period ? displayRange(...period) : state.date;
    const exportScope = get('exportScope');
    get('exportBtn').disabled = exportScope.value === 'all'
      ? !data.getBoards().some(board => data.getRecords(board.id, state.date).length)
      : !data.getRecords(state.boardId, state.date).length;
  }

  function cell(tr, content, className) {
    const td = node('td', className);
    td.append(content);
    tr.append(td);
    return td;
  }

  function renderList() {
    const board = data.getBoard(state.boardId);
    const day = data.getDay(state.boardId, state.date);
    const all = day?.ranks || [];
    const limit = get('rankLimit').value;
    const records = limit === 'all' ? all : all.filter(row => row.rank <= Number(limit));
    const isPeriod = Boolean(board.periodRange);
    get('listTitle').textContent = isPeriod ? '区间排名' : '当日排名';
    const archiveLabel = board.archived ? (isPeriod ? '区间归档' : boardDates().length === 1 ? '单日归档' : '历史归档') : '';
    const lastRank = all.at(-1)?.rank;
    const gapCount = Math.max(0, (lastRank ?? 0) - all.length);
    get('listInfo').textContent = [
      board.name,
      archiveLabel,
      all.length ? `展示 ${records.length} / ${all.length} 名` : '',
      gapCount ? `前 ${lastRank} 名中缺 ${gapCount} 个名次` : '',
      day?.partialRanks ? '原榜未完整收录' : ''
    ].filter(Boolean).join(' · ');
    get('changeColumn').hidden = isPeriod;
    get('metricColumn').hidden = !board.metricName;
    get('metricColumn').textContent = board.metricName || '';
    get('metricColumn').className = 'metric';
    const definition = get('metricDefinition');
    definition.textContent = [board.rankMethod, board.metricDefinition].filter(Boolean).join(' ') || day?.sourceMethod || '';
    definition.hidden = !definition.textContent;
    const sourceLink = get('sourceLink');
    sourceLink.hidden = !/^https?:\/\//i.test(day?.sourceUrl || '');
    if (!sourceLink.hidden) {
      sourceLink.href = day.sourceUrl;
      sourceLink.textContent = (board.sourceLabel || '数据来源') + ' ↗';
      sourceLink.title = day.sourceMethod || '';
    }
    get('rankEmpty').hidden = records.length > 0;
    get('rankEmpty').textContent = all.length ? '所选名次范围暂无归档记录。' : '所选日期暂无已核验的榜单数据。';
    const rows = records.map(record => {
      const tr = node('tr');
      const selected = record.gameKey === state.gameKey;
      if (selected) tr.dataset.selected = '';
      const rank = node('span', 'rank', record.rank);
      if (record.rank <= 3) rank.dataset.lead = '';
      cell(tr, rank);
      const game = choice(record.gameKey, record.name, selected, () => chooseGame(record.gameKey), 'game-name');
      cell(tr, game);
      if (!isPeriod) {
        const change = node('span', 'change ' + record.changeType, record.changeLabel);
        if (record.changeType === 'new') change.title = '较前一日新进当前收录的榜单范围';
        cell(tr, change);
      }
      if (board.metricName) {
        const metric = record.metricValue == null ? '—' : data.formatMetric(record.metricValue) + ' ' + board.metricUnit;
        const link = /^https?:\/\//i.test(record.metricSourceUrl || '') && record.metricValue != null
          ? node('a', 'metric-source', metric)
          : null;
        if (link) {
          link.href = record.metricSourceUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.setAttribute('aria-label', record.name + '的' + board.metricName + '来源');
        }
        const value = cell(tr, link || metric, 'metric');
        if (record.metricValue != null) value.title = new Intl.NumberFormat('zh-CN').format(record.metricValue) + ' ' + board.metricUnit;
      }
      tr.addEventListener('click', event => { if (!event.target.closest('button, a')) chooseGame(record.gameKey); });
      return tr;
    });
    const tbody = get('rankRows');
    const focusKey = tbody.contains(document.activeElement) && document.activeElement.dataset.key;
    tbody.replaceChildren(...rows);
    if (focusKey) Array.from(tbody.querySelectorAll('button')).find(button => button.dataset.key === focusKey)?.focus({ preventScroll: true });
  }

  function renderLine() {
    const board = data.getBoard(state.boardId);
    const dates = rangeDates();
    const series = dates.map(date => data.getRecords(state.boardId, date).find(row => row.gameKey === state.gameKey));
    const period = board.periodRange;
    get('trendTitle').textContent = period ? '区间名次' : dates.length === 1 ? '排名快照' : '排名走势';
    get('trendRange').textContent = period ? displayRange(...period) : displayRange(dates[0], dates.at(-1));
    get('lineChart').hidden = Boolean(period);
    get('lineNote').textContent = trendLineNote(board, series[dates.indexOf(state.date)]);
    if (period) return;
    charts.renderLine({
      dates,
      ranks: series.map(row => row?.rank ?? null),
      metricValues: series.map(row => row?.metricValue ?? null),
      metricName: board.metricName,
      metricUnit: board.metricUnit,
      changes: series.map((row, index) => row?.changeLabel || (data.getDay(state.boardId, dates[index]) ? '未进来源榜单' : '当日数据缺失')),
      gameName: get('game').selectedOptions[0]?.textContent,
      selectedDate: state.date
    });
  }

  function trendLineNote(board, row) {
    const metric = row?.metricValue == null || !board.metricName ? '' : ` · ${board.metricName} ${data.formatMetric(row.metricValue)} ${board.metricUnit}`;
    const coverage = board.periodRange ? displayRange(...board.periodRange) : row?.rankDate;
    const change = board.periodRange ? '' : ' · ' + row?.changeLabel;
    return row
      ? `${coverage} · 第 ${row.rank} 名${change}${metric}`
      : data.getDay(state.boardId, state.date) ? '所选游戏当天未进入来源榜单。' : '所选日期暂无榜单快照。';
  }

  function renderBar() {
    const board = data.getBoard(state.boardId);
    const dates = rangeDates();
    const metricName = board.metricName || '指标';
    const selected = data.getRecords(state.boardId, state.date).filter(row => row.rank <= 10);
    const items = selected.map(row => {
      if (state.barMode === 'day') return row;
      const values = dates.map(date => data.getRecords(state.boardId, date)
        .find(record => record.gameKey === row.gameKey)?.metricValue).filter(Number.isFinite);
      const average = values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
      return { ...row, metricValue: average, availableDays: values.length, sampleDays: dates.length };
    });
    get('metricCompareTitle').textContent = metricName + '对比';
    get('barChart').toggleAttribute('data-empty', !items.some(row => row.metricValue != null));
    get('barMode').hidden = boardDates().length === 1;
    for (const button of get('barMode').querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.mode === state.barMode));
    }
    get('metricCompareNote').textContent = board.periodRange ? displayRange(...board.periodRange) + ' · 区间前 10 名' : state.barMode === 'day'
      ? state.date + ' · 当日前 10 名'
      : displayRange(dates[0], dates.at(-1)) + ' · 当日前 10 名';
    charts.renderBar({ items, unit: board.metricUnit, barMode: state.barMode, selectedDate: state.date, periodRange: board.periodRange, metricName });
    charts.resize();
  }

  function render() {
    renderFilters();
    renderList();
    renderLine();
    renderBar();
  }

  function toast(message, error = false) {
    document.querySelector('.toast')?.remove();
    const element = node('div', 'toast', message);
    element.setAttribute('role', error ? 'alert' : 'status');
    if (error) element.dataset.level = 'error';
    document.body.append(element);
    setTimeout(() => element.remove(), 5500);
  }

  function bind() {
    const region = get('region');
    const channel = get('channel');
    const category = get('category');
    const regions = new Set(data.getBoards().map(board => board.region));
    for (const option of region.options) option.disabled = Boolean(option.value) && !regions.has(option.value);
    function syncChoices(select, field, placeholder, boards) {
      const names = new Set(boards.map(board => board[field]));
      if (!names.has(state[field])) state[field] = '';
      select.replaceChildren(new Option(placeholder, ''), ...Array.from(names, name => new Option(name)));
      select.value = state[field];
    }
    function applyFilters() {
      const boards = activeBoards();
      updateBoard(boards.find(board => board.id === state.boardId)?.id || boards[0].id);
    }
    function syncChannels() {
      syncChoices(channel, 'channel', '全部平台', activeBoards({ byChannel: false, byCategory: false }));
    }
    function syncCategories() {
      syncChoices(category, 'category', '全部分类', activeBoards({ byCategory: false }));
    }
    syncChannels();
    syncCategories();
    region.addEventListener('change', () => {
      state.region = region.value;
      syncChannels();
      syncCategories();
      applyFilters();
    });
    channel.addEventListener('change', () => {
      state.channel = channel.value;
      syncCategories();
      applyFilters();
    });
    category.addEventListener('change', () => {
      state.category = category.value;
      applyFilters();
    });
    get('boardSelect').addEventListener('change', event => updateBoard(event.target.value));
    get('rankLimit').addEventListener('change', () => {
      get('rankRows').closest('.table-wrap').scrollTop = 0;
      renderList();
    });
    get('game').addEventListener('change', event => chooseGame(event.target.value));
    get('range').addEventListener('click', event => {
      if (!event.target.dataset.days) return;
      state.range = event.target.dataset.days;
      if (state.range === 'custom' && (state.date < state.start || state.date > state.end)) {
        state.date = state.date < state.start ? state.start : state.end;
      }
      render();
    });
    const start = get('rangeStart');
    const end = get('rangeEnd');
    for (const [field, input] of [['start', start], ['end', end]]) {
      input.addEventListener('change', () => {
        if (!input.value || !input.validity.valid) {
          input.value = state[field];
          return;
        }
        state[field] = input.value;
        if (state.date < state.start) state.date = state.start;
        if (state.date > state.end) state.date = state.end;
        render();
      });
    }
    get('barMode').addEventListener('click', event => {
      if (!event.target.dataset.mode) return;
      state.barMode = event.target.dataset.mode;
      renderBar();
    });
    get('exportScope').addEventListener('change', renderFilters);
    get('exportBtn').addEventListener('click', async () => {
      const button = get('exportBtn');
      button.disabled = true;
      try {
        const result = await excel.exportExcel({ board: data.getBoard(state.boardId), rankDate: state.date, scope: get('exportScope').value });
        if (result.mode === 'cancelled') toast('已取消导出。');
        else toast((result.mode === 'picker' ? '已保存 ' : '已发起下载 ') + result.filename + (result.reason ? ' · ' + result.reason : ''));
      } catch (error) {
        toast('导出失败。' + error.message, true);
      } finally {
        renderFilters();
      }
    });
    window.addEventListener('resize', charts.resize);
  }

  async function start() {
    const status = get('loadStatus');
    try {
      await data.load();
      const boards = data.getBoards();
      const missing = boards.filter(board => !board.archived).reduce((count, board) => count + data.getDates(board.id).filter(date => {
        const records = data.getRecords(board.id, date);
        return records.slice(0, 10).filter((record, index) => record.rank === index + 1).length !== 10;
      }).length, 0);
      status.hidden = !missing && boards.length >= 2;
      if (!status.hidden) {
        status.dataset.level = 'partial';
        status.textContent = '已核验 ' + boards.length + ' 个榜单，所示区间有 ' + missing + ' 个榜单日缺少完整前 10 名。';
      }
      const updated = get('updatedAt');
      updated.dateTime = data.getMeta().updatedAt;
      updated.textContent = data.formatUpdatedAt(updated.dateTime);
      get('sourceNote').textContent = data.getMeta().sourceNote || '原始数据见每日榜单原文。';
      bind();
      updateBoard(boards[0].id);
    } catch (error) {
      status.hidden = false;
      status.dataset.level = 'error';
      status.textContent = '加载失败。' + error.message;
      console.error(error);
    }
  }

  start();
})();
