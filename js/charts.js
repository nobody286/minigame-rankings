(function () {
  'use strict';

  const app = (window.RB = window.RB || {});
  const charts = new Map();
  const exactCount = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

  function chartFor(id) {
    const element = document.getElementById(id);
    if (!element || !window.echarts) return null;
    if (!charts.has(id)) charts.set(id, window.echarts.init(element));
    return charts.get(id);
  }

  function palette(chart) {
    const css = getComputedStyle(chart.getDom());
    const read = (token, fallback) => css.getPropertyValue(token).trim() || fallback;
    return {
      panel: read('--panel', '#141b28'),
      line: read('--line', '#283445'),
      border: read('--line-strong', '#36455b'),
      ink: read('--ink', '#e3eaf3'),
      muted: read('--muted', '#97a5b8'),
      rank: read('--gold', '#d2f66d'),
      metric: read('--chart-metric', '#77b4ff'),
      font: read('--sans', 'system-ui, sans-serif'),
    };
  }

  function isCount(value) {
    return Number.isFinite(value) && value >= 0;
  }

  function compactCount(value) {
    if (value >= 1e8) return `${exactCount.format(value / 1e8)}亿`;
    if (value >= 1e4) return `${exactCount.format(value / 1e4)}万`;
    return exactCount.format(value);
  }

  function formatCount(value, unit, compact = false) {
    if (!isCount(value)) return '未公开';
    const number = compact ? compactCount(value) : exactCount.format(value);
    return `${number} ${unit || '次'}`;
  }

  function tooltipText(title, entries) {
    const escaped = (value) => window.echarts.format.encodeHTML(String(value));
    const lines = entries.map(([label, value]) => `${escaped(label)}：${escaped(value)}`);
    return [`<strong>${escaped(title)}</strong>`, ...lines].join('<br>');
  }

  function tooltipOptions(colors, formatter) {
    return {
      trigger: 'axis',
      triggerOn: 'mousemove|click',
      confine: true,
      backgroundColor: colors.panel,
      borderColor: colors.border,
      padding: [9, 12],
      transitionDuration: 0,
      textStyle: { color: colors.ink, fontSize: 12 },
      formatter,
    };
  }

  function showEmpty(chart, colors, label, detail) {
    chart.getDom().setAttribute('aria-label', `${label}。${detail}`);
    chart.setOption({
      animation: false,
      graphic: {
        type: 'text',
        left: 'center',
        top: 'middle',
        silent: true,
        style: {
          text: `{title|${label}}\n{detail|${detail}}`,
          align: 'center',
          rich: {
            title: { fill: colors.ink, fontSize: 15, fontWeight: 600, fontFamily: colors.font, lineHeight: 34 },
            detail: { fill: colors.muted, fontSize: 11, fontFamily: colors.font, lineHeight: 24 },
          },
        },
      },
    }, { notMerge: true });
  }

  function renderLine({ dates, ranks, changes, gameName, selectedDate, metricValues = [], metricName, metricUnit }) {
    const chart = chartFor('lineChart');
    if (!chart) return;
    const colors = palette(chart);
    if (!gameName || dates.length === 0 || !ranks.some(Number.isFinite)) {
      showEmpty(chart, colors, '所选时间段没有排名记录', '切换游戏或时间段查看走势');
      return;
    }

    const selectedIndex = dates.indexOf(selectedDate);
    const maxRank = Math.max(10, ...ranks.filter(Number.isFinite));
    const axisLabel = { color: colors.muted, fontSize: 11, hideOverlap: true };
    const rankData = ranks.map((rank, index) => {
      if (rank == null || index !== selectedIndex) return rank;
      return { value: rank, symbolSize: 11, itemStyle: { borderColor: colors.ink, borderWidth: 2 } };
    });
    const rankLine = {
      name: '名次',
      type: 'line',
      z: 3,
      data: rankData,
      connectNulls: false,
      showSymbol: true,
      symbol: 'circle',
      symbolSize: 7,
      itemStyle: { color: colors.rank, borderColor: colors.panel, borderWidth: 1.5 },
      lineStyle: { width: 2.5, color: colors.rank },
      emphasis: { scale: 1.45 },
    };
    if (selectedIndex >= 0) {
      rankLine.markLine = {
        silent: true,
        symbol: 'none',
        label: { show: false },
        tooltip: { show: false },
        lineStyle: { color: colors.rank, opacity: 0.4, type: 'dashed' },
        data: [{ xAxis: selectedDate }],
      };
    }

    const yAxis = {
      type: 'value',
      name: '名次',
      nameLocation: 'start',
      nameGap: 10,
      nameTextStyle: axisLabel,
      inverse: true,
      min: 1,
      max: maxRank,
      interval: Math.max(1, Math.ceil((maxRank - 1) / 5)),
      axisLabel: { ...axisLabel, formatter: '#{value}' },
      splitLine: { lineStyle: { color: colors.line } },
    };

    const accessiblePoints = dates.map((date, index) => {
      if (ranks[index] == null) return `${date} 无排名记录`;
      const metric = metricName ? `，${metricName} ${formatCount(metricValues[index], metricUnit)}` : '';
      return `${date} 第 ${ranks[index]} 名，较前一日 ${changes[index] || '—'}${metric}`;
    });
    chart.getDom().setAttribute('aria-label', `${gameName} 排名走势。${accessiblePoints.join('。')}`);
    chart.setOption({
      animation: false,
      textStyle: { fontFamily: colors.font },
      grid: { top: 28, bottom: 30, left: 39, right: 12 },
      tooltip: {
        ...tooltipOptions(colors, (points) => {
          const index = points[0]?.dataIndex;
          if (index == null) return '';
          const details = [
            ['当日排名', ranks[index] == null ? '无排名记录' : `第 ${ranks[index]} 名`],
            ['较前一日', changes[index] || '—'],
          ];
          if (metricName) details.push([metricName, formatCount(metricValues[index], metricUnit)]);
          return tooltipText(dates[index], details);
        }),
        axisPointer: { type: 'line', lineStyle: { color: colors.border, type: 'dashed' } },
      },
      xAxis: {
        type: 'category',
        data: dates,
        boundaryGap: true,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: colors.line } },
        axisLabel: {
          ...axisLabel,
          interval: (index) => chart.getWidth() >= 300 || dates.length < 6 || index % 2 === 0 || index === selectedIndex,
          formatter: (date) => date.slice(5),
          color: (date) => date === selectedDate ? colors.rank : colors.muted,
        },
      },
      yAxis,
      series: [rankLine],
    }, { notMerge: true });
  }

  function renderBar({ items, unit, barMode, selectedDate, periodRange, metricName }) {
    const chart = chartFor('barChart');
    if (!chart) return;
    const colors = palette(chart);
    const sorted = items.filter((item) => isCount(item.metricValue));
    sorted.sort((a, b) => b.metricValue - a.metricValue || a.rank - b.rank);
    if (!sorted.length) {
      const detail = items.length ? `公开来源未披露所选范围内的${metricName}` : '所选日期暂无可用的榜单记录';
      showEmpty(chart, colors, `暂无可比较的${metricName}`, detail);
      return;
    }

    const average = barMode === 'avg';
    const measure = average ? `${metricName}（区间均值）` : metricName;
    const labelWidth = Math.min(120, Math.max(62, Math.floor(chart.getWidth() * 0.29)));
    const axisLabel = { color: colors.muted, fontSize: 11, hideOverlap: true };
    const maxCount = sorted[0].metricValue;
    const coverage = periodRange?.join(' 至 ') || selectedDate || '';
    chart.getDom().setAttribute('aria-label', `${coverage} ${measure}。${sorted.map((item) => `${item.name} ${formatCount(item.metricValue, unit)}`).join('。')}`);
    chart.setOption({
      animation: false,
      textStyle: { fontFamily: colors.font },
      grid: { left: labelWidth + 12, right: 66, top: 10, bottom: 26 },
      tooltip: {
        ...tooltipOptions(colors, (points) => {
          const item = sorted[points[0]?.dataIndex];
          if (!item) return '';
          const details = [
            [measure, formatCount(item.metricValue, unit)],
            [periodRange ? '区间排名' : '当日排名', item.rank == null ? '无排名记录' : `第 ${item.rank} 名`],
          ];
          if (!periodRange) details.push(['较前一日', item.changeLabel || '—']);
          if (average && item.sampleDays) details.push([`有${metricName}记录的天数`, `${item.availableDays} / ${item.sampleDays}`]);
          return tooltipText(item.name, details);
        }),
        axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(147, 168, 203, 0.10)' } },
      },
      xAxis: {
        type: 'value',
        min: 0,
        splitNumber: 3,
        max: maxCount === 0 ? 1 : undefined,
        minInterval: average ? undefined : 1,
        axisLabel: maxCount === 0 ? { show: false } : { ...axisLabel, formatter: compactCount },
        splitLine: { lineStyle: { color: colors.line } },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: sorted.map((item) => item.name),
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: { ...axisLabel, interval: 0, color: colors.ink, width: labelWidth, overflow: 'truncate' },
      },
      series: [{
        name: measure,
        type: 'bar',
        data: sorted.map((item) => item.metricValue),
        barMaxWidth: 16,
        itemStyle: { color: colors.metric, borderRadius: [0, 4, 4, 0] },
        label: {
          show: true,
          position: 'right',
          color: colors.ink,
          fontSize: 11,
          formatter: ({ value }) => formatCount(value, unit, true),
        },
      }],
    }, { notMerge: true });
  }

  function resize() {
    for (const chart of charts.values()) chart.resize();
  }

  app.charts = { renderLine, renderBar, resize };
})();
