/**
 * Render the drawings in assets/ to every icon and launch screen the app serves.
 * Run from repo root: node scripts/render_icons.mjs
 * Uses the Playwright Chromium already installed for the web tests.
 *
 * - icon.svg: the app icon (a glass tile on a near-black ground)
 * - icon-small.svg: its own drawing for 16px, served as the favicon
 * - icon-badge.svg: one colour, for Android's status bar
 *
 * Browsers and phones keep icons for a long time: after a change, raise the
 * `?v=` in src/templates/, web/index.html, web/public/sw.js and static/manifest.json.
 */
import { chromium } from '../web/node_modules/playwright/index.mjs';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';

const GROUND = '<path fill="url(#flick-ground)" d="M0 0H512V512H0Z"/>';
const SHADOWS =
  /<use xlink:href="#flick-front" transform="translate\(9 43\)"[^>]*\/>\s*<use xlink:href="#flick-shell" transform="translate\(5 8\)"[^>]*\/>\s*<path fill="url\(#flick-pool\)"[^>]*\/>/;
/** Page background of each theme (--bg-primary). */
const LAUNCH_GROUND = { light: '#fafbfd', dark: '#101115' };
/** iPhone screens in CSS px and their pixel ratio: index.html lists the same. */
const LAUNCH_SCREENS = [
  [375, 667, 2],
  [414, 896, 2],
  [375, 812, 3],
  [390, 844, 3],
  [393, 852, 3],
  [402, 874, 3],
  [420, 912, 3],
  [428, 926, 3],
  [430, 932, 3],
  [440, 956, 3],
];
const LAUNCH_MARK_PX = 64;

const app = readFileSync('assets/icon.svg', 'utf8');
const badge = readFileSync('assets/icon-badge.svg', 'utf8');
if (!app.includes(GROUND) || !SHADOWS.test(app)) {
  throw new Error('icon.svg changed: update the parts this script takes out');
}

/** The tile alone, cut to its edges: Moneypenny's face in the app. */
const face = app.replace(GROUND, '').replace(SHADOWS, '').replace('0 0 512 512', '66 62 380 380');

/** Launchers crop this one to a circle: the same picture, its tile smaller. */
const groundEnd = app.indexOf(GROUND) + GROUND.length;
const maskable =
  app.slice(0, groundEnd) +
  '<g transform="translate(256 256) scale(.88) translate(-256 -252)">' +
  app.slice(groundEnd).replace('</svg>', '</g></svg>');

/** A shortcut of the installed app (long press on its icon). */
function shortcut(iconName) {
  const icons = readFileSync('web/src/utils/icons.ts', 'utf8');
  const paths = new RegExp(`export const ${iconName} = icon\\(\`<svg[^>]*>(.*?)</svg>`, 's').exec(icons);
  if (!paths) throw new Error(`no ${iconName} in icons.ts`);
  return `<svg viewBox="0 0 96 96" xmlns="http://www.w3.org/2000/svg"><rect width="96" height="96" rx="22" fill="#4f49cc"/>
    <g transform="translate(22 22) scale(2.1667)" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[1]}</g></svg>`;
}

const browser = await chromium.launch();

async function render(file, svg, { width, height = width, mark = width, ground, scale = 1 }) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
  await page.setContent(
    `<style>*{margin:0}body{height:100vh;display:grid;place-items:center;background:${ground ?? 'transparent'}}
     svg{display:block;width:${mark}px;height:${mark}px}</style>${svg}`
  );
  await page.screenshot({ path: file, omitBackground: !ground });
  await page.close();
  console.log(`rendered ${file}`);
}

for (const width of [180, 192, 512]) await render(`static/icon-${width}.png`, app, { width });
await render('static/icon-512-maskable.png', maskable, { width: 512 });
await render('static/face.png', face, { width: 192 });
await render('static/badge-96.png', badge, { width: 96 });
await render('static/shortcut-chat.png', shortcut('EDIT_ICON'), { width: 96 });
await render('static/shortcut-planner.png', shortcut('PLANNER_ICON'), { width: 96 });
await render('static/shortcut-agents.png', shortcut('ROBOT_ICON'), { width: 96 });
copyFileSync('assets/icon-small.svg', 'static/favicon.svg');

mkdirSync('static/launch', { recursive: true });
for (const [width, height, scale] of LAUNCH_SCREENS) {
  for (const [theme, ground] of Object.entries(LAUNCH_GROUND)) {
    const file = `static/launch/${theme}-${width * scale}x${height * scale}.png`;
    await render(file, face, { width, height, mark: LAUNCH_MARK_PX, ground, scale });
  }
}
await browser.close();
