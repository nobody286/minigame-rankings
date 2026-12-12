(function () {
  'use strict';

  const app = (window.RB = window.RB || {});
  const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const dayMs = 86_400_000;
  const excelUnixEpoch = 25_569;
  const chinaOffsetMs = 8 * 3_600_000;
  const dateToSerial = date => Date.parse(`${date}T00:00:00Z`) / dayMs + excelUnixEpoch;

  function safeFilenamePart(value) {
    return String(value || '').replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_').trim().replace(/[. ]+$/g, '').slice(0, 100);
  }

  function filenameFor(rankDate, board, scope, updatedAt) {
    const boardName = scope === 'all' ? '全部榜单' : safeFilenamePart(board?.name) || '当前榜单';
    const updatedMs = Date.parse(updatedAt);
    const updateStamp = Number.isFinite(updatedMs)
      ? new Date(updatedMs + chinaOffsetMs).toISOString().slice(0, 19).replaceAll(':', '').replace('T', '_')
      : '更新时间未记录';
    return `小游戏榜单_${rankDate}_${boardName}_${updateStamp}.xlsx`;
  }

  function sourceHref(sourceUrl) {
    if (!sourceUrl) return null;
    try {
      const url = new URL(sourceUrl);
      return ['https:', 'http:'].includes(url.protocol) ? url.href : null;
    } catch {
      return null;
    }
  }

  function workbookBlob(boards, rankDate, updatedAt) {
    const xlsx = window.XLSX;
    const recordsByBoard = boards.map((board) => ({ board, records: app.data.getRecords(board.id, rankDate) }));
    const rows = [[
      '数据日期', '榜单名称', '榜单分类', '当日排名', '游戏名称', '较前一日名次变化', '更新时间', '数据来源', '整理方式',
      '平台', '指标名称', '指标数值', '指标单位', '统计口径', '指标来源', '平台地区', '日期时区', '统计起始日', '统计结束日',
    ]];
    const links = [];
    const dateSerial = dateToSerial(rankDate);
    const updateSerial = (Date.parse(updatedAt) + chinaOffsetMs) / dayMs + excelUnixEpoch;
    for (const { board, records } of recordsByBoard) {
      for (const record of records) {
        const href = sourceHref(record.sourceUrl);
        if (href) links.push({ cell: 'H' + (rows.length + 1), href });
        const metricHref = sourceHref(record.metricSourceUrl);
        if (metricHref) links.push({ cell: 'O' + (rows.length + 1), href: metricHref });
        const row = [
          dateSerial,
          board.name,
          board.category,
          record.rank,
          record.name,
          board.periodRange ? null : record.changeLabel,
          Number.isFinite(updateSerial) ? updateSerial : null,
          href ? '打开来源' : null,
          record.sourceMethod || null,
          board.channel,
          board.metricName || null,
          record.metricValue ?? null,
          board.metricUnit || null,
          record.metricDefinition || board.metricDefinition || null,
          metricHref ? '打开指标来源' : null,
          app.data.getRegionLabel(board.region) || null,
          board.rankTimeZone || null,
          board.periodRange ? dateToSerial(board.periodRange[0]) : null,
          board.periodRange ? dateToSerial(board.periodRange[1]) : null,
        ];
        rows.push(row);
      }
    }
    if (rows.length === 1) throw new Error('所选日期暂无可导出的榜单记录。');

    const sheet = xlsx.utils.aoa_to_sheet(rows);
    const widths = [13, 30, 18, 12, 42, 22, 34, 15, 54, 18, 26, 16, 12, 54, 18, 14, 20, 14, 14];
    sheet['!cols'] = widths.map((wch) => ({ wch }));
    sheet['!autofilter'] = { ref: sheet['!ref'] };
    for (let row = 2; row <= rows.length; row += 1) {
      sheet[`A${row}`].z = 'yyyy-mm-dd';
      if (sheet[`G${row}`]) sheet[`G${row}`].z = 'yyyy-mm-dd hh:mm:ss "北京时间"';
      if (sheet[`R${row}`]) sheet[`R${row}`].z = 'yyyy-mm-dd';
      if (sheet[`S${row}`]) sheet[`S${row}`].z = 'yyyy-mm-dd';
      const metricCell = sheet[`L${row}`];
      if (metricCell) metricCell.z = Number.isInteger(metricCell.v) ? '#,##0' : '#,##0.00';
    }
    for (const { cell, href } of links) {
      xlsx.utils.cell_set_hyperlink(sheet[cell], href);
    }
    const workbook = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(workbook, sheet, '榜单数据');
    const bytes = xlsx.write(workbook, { bookType: 'xlsx', type: 'array', compression: true });
    return new Blob([bytes], { type: mimeType });
  }

  function download(blob, filename, reason) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    return { mode: 'fallback', filename, reason };
  }

  async function exportExcel({ board, rankDate, scope }) {
    if (!window.XLSX) throw new Error('Excel 导出模块加载失败。');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rankDate || '')) throw new Error('请先选择数据日期。');
    const boards = scope === 'all' ? app.data.getBoards() : [board].filter(Boolean);
    if (!boards.some(({ id }) => app.data.getRecords(id, rankDate).length > 0)) {
      throw new Error('所选日期暂无可导出的榜单记录。');
    }
    const updatedAt = app.data.getMeta()?.updatedAt;
    const filename = filenameFor(rankDate, board, scope, updatedAt);
    if (!window.isSecureContext || typeof window.showSaveFilePicker !== 'function') {
      return download(workbookBlob(boards, rankDate, updatedAt), filename, '由浏览器下载管理保存');
    }

    let handle;
    try {
      handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{ description: 'Excel 表格', accept: { [mimeType]: ['.xlsx'] } }],
      });
    } catch (error) {
      if (error?.name === 'AbortError') return { mode: 'cancelled' };
      return download(workbookBlob(boards, rankDate, updatedAt), filename, '无法打开系统保存对话框，已交由浏览器下载管理保存');
    }

    const blob = workbookBlob(boards, rankDate, updatedAt);
    const writable = await handle.createWritable();
    try {
      await writable.write(blob);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => {});
      throw error;
    }
    return { mode: 'picker', filename: handle.name || filename };
  }

  app.excel = { exportExcel };
})();
