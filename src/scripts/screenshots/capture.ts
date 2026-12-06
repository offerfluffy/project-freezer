import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { Chrome } from './chrome.js';
import { Shot } from './shots.js';

/** The page has its data: live stream open, status filled in (and the demo panel shown if expected). */
const readyCheck = (demoMode: boolean) => `
  document.getElementById('connection').dataset.state === 'open'
  && document.getElementById('status-label').textContent !== '—'
  && document.querySelector('#chart svg path.temp-line') !== null
  ${demoMode ? "&& !document.getElementById('demo-card').hidden" : ''}`;

/** Opens the dashboard as the shot describes and saves a full-page PNG. */
export async function capture(chrome: Chrome, url: string, shot: Shot, file: string): Promise<void> {
  const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method: string, params: object = {}) => chrome.send(method, params, sessionId);
  try {
    await send('Emulation.setDeviceMetricsOverride', {
      width: shot.width, height: shot.height, deviceScaleFactor: shot.scale ?? 1, mobile: shot.width < 600,
    });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: shot.dark ? 'dark' : 'light' }] });
    await send('Page.enable');
    const loaded = chrome.once('Page.loadEventFired', sessionId);
    await send('Page.navigate', { url });
    await loaded;

    const deadline = Date.now() + 10_000;
    for (;;) {
      const { result } = await send('Runtime.evaluate', { expression: readyCheck(Boolean(shot.demoMode)), returnByValue: true });
      if (result.value === true) break;
      if (Date.now() > deadline) throw new Error(`${shot.file}: the dashboard did not load its data`);
      await sleep(100);
    }
    await sleep(700); // alert history and rejected log are fetched right after the first status

    if (shot.hoverChart !== undefined) {
      const { result } = await send('Runtime.evaluate', {
        expression: `(() => { const r = document.querySelector('#chart svg').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`,
        returnByValue: true,
      });
      const [left, top, width, height] = result.value as number[];
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: left + width * shot.hoverChart, y: top + height / 2 });
      await sleep(200);
    }

    const { cssContentSize } = await send('Page.getLayoutMetrics');
    const { data } = await send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: shot.width, height: Math.ceil(cssContentSize.height), scale: 1 },
    });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  } finally {
    await chrome.send('Target.closeTarget', { targetId }).catch(() => {});
  }
}
