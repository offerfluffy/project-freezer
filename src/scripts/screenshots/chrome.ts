import { ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_PATHS: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
  linux: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
  win32: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
};

/** CHROME_PATH, or the usual install location of Chrome/Chromium on this OS. */
export function findChrome(): string {
  const candidates = [process.env.CHROME_PATH, ...(DEFAULT_PATHS[process.platform] ?? [])].filter(Boolean) as string[];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error('Chrome not found: install Google Chrome or set CHROME_PATH');
  return found;
}

type Pending = { resolve: (value: any) => void; reject: (err: Error) => void };

/**
 * Headless Chrome driven over the DevTools protocol (one WebSocket, flat sessions per page).
 * Runs with a throwaway profile that is deleted on close.
 */
export class Chrome {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Set<(method: string, params: any, sessionId?: string) => void>();

  private constructor(private readonly proc: ChildProcess, private readonly ws: WebSocket, private readonly profile: string) {
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const listener of this.listeners) listener(msg.method, msg.params, msg.sessionId);
      }
    });
  }

  static async launch(): Promise<Chrome> {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lab10-chrome-'));
    const proc = spawn(findChrome(), [
      '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
      '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars', 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });

    const wsUrl = await new Promise<string>((resolve, reject) => {
      let log = '';
      const timer = setTimeout(() => reject(new Error(`Chrome did not start:\n${log}`)), 15_000);
      proc.stderr!.on('data', (chunk) => {
        log += chunk;
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(log);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
      proc.on('exit', (code) => reject(new Error(`Chrome exited (${code}):\n${log}`)));
    });

    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    return new Chrome(proc, ws, profile);
  }

  send<T = any>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  /** Resolves with the params of the next `method` event from that session. */
  once(method: string, sessionId?: string, timeoutMs = 15_000): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.listeners.delete(listener); reject(new Error(`timeout waiting for ${method}`)); }, timeoutMs);
      const listener = (m: string, params: any, sid?: string) => {
        if (m !== method || sid !== sessionId) return;
        clearTimeout(timer);
        this.listeners.delete(listener);
        resolve(params);
      };
      this.listeners.add(listener);
    });
  }

  async close(): Promise<void> {
    await this.send('Browser.close').catch(() => {});
    this.ws.close();
    if (this.proc.exitCode === null) {
      const exited = new Promise((resolve) => this.proc.once('exit', resolve));
      this.proc.kill();
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))]);
    }
    fs.rmSync(this.profile, { recursive: true, force: true });
  }
}
