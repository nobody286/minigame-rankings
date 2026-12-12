import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { DATA_FILE } from './validate-ranks.mjs';

export const BROWSER_FILE = new URL('../data/ranks-data.js', import.meta.url);

export function renderBrowserData(data) {
  const json = JSON.stringify(JSON.stringify(data))
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `// 由 scripts/write-browser-data.mjs 生成\nwindow.RankboardOfflineData = JSON.parse(${json});\n`;
}

export function replaceFile(file, content) {
  const temp = new URL(`${file.pathname}.${process.pid}.tmp`, file);
  try {
    writeFileSync(temp, content);
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const data = JSON.parse(readFileSync(DATA_FILE, 'utf8'));
  replaceFile(BROWSER_FILE, renderBrowserData(data));
}
