// Where the server keeps each device's push token and triggers.
// Everything goes through the DeviceStore interface so a database (e.g. Supabase Postgres) can
// replace the JSON file without touching the alert loop or the HTTP routes; see docs/SCALING.md.
import fs from 'node:fs';
import type { Alert } from '../src/alertsEngine.ts';

/** One alert owner: a signed-in account (id "u:<user id>", any number of phones) or a signed-out phone. */
export type Device = {
  /** Every phone that should get this owner's notifications, most recent first. */
  pushTokens?: string[];
  /** Older single-phone records; read through pushTokensOf(). */
  pushToken?: string;
  alerts: Alert[];
  updatedAt: number;
};

export const MAX_PUSH_TOKENS = 10;

export const pushTokensOf = (d: Device): string[] => d.pushTokens ?? (d.pushToken ? [d.pushToken] : []);

/** Adds a phone's token (moving it to the front), keeping at most MAX_PUSH_TOKENS. */
export const withPushToken = (tokens: string[], token: string | undefined): string[] =>
  token ? [token, ...tokens.filter((t) => t !== token)].slice(0, MAX_PUSH_TOKENS) : tokens;

export interface DeviceStore {
  get(id: string): Promise<Device | undefined>;
  put(id: string, device: Device): Promise<void>;
  delete(id: string): Promise<void>;
  /** Every device that has at least one trigger the alert loop should check. */
  withActiveAlerts(): Promise<[string, Device][]>;
  /** Save devices whose triggers the alert loop changed (fired, re-armed for repeat). */
  saveAlerts(changed: [string, Device][]): Promise<void>;
  forgetPushTokens(tokens: string[]): Promise<void>;
  stats(): Promise<{ devices: number; activeAlerts: number }>;
  /** Write anything pending; called on shutdown. */
  flush(): Promise<void>;
}

const isLive = (a: Alert) => a.active || !!a.repeatMinutes;

/** One JSON file. Fine for one server and a few thousand devices. Writes are batched and atomic. */
export class FileDeviceStore implements DeviceStore {
  private devices: Record<string, Device> = {};
  private file: string;
  private timer: NodeJS.Timeout | null = null;

  constructor(file: string) {
    this.file = file;
    try {
      this.devices = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      this.devices = {};
    }
  }

  async get(id: string) {
    return this.devices[id];
  }
  async put(id: string, device: Device) {
    this.devices[id] = device;
    this.schedule();
  }
  async delete(id: string) {
    if (!(id in this.devices)) return;
    delete this.devices[id];
    this.schedule();
  }
  async withActiveAlerts() {
    return Object.entries(this.devices).filter(([, d]) => d.alerts.some(isLive));
  }
  async saveAlerts(changed: [string, Device][]) {
    for (const [id, d] of changed) this.devices[id] = d;
    if (changed.length) this.schedule();
  }
  async forgetPushTokens(tokens: string[]) {
    if (!tokens.length) return;
    const dead = new Set(tokens);
    for (const d of Object.values(this.devices)) {
      const tokens = pushTokensOf(d);
      if (!tokens.some((t) => dead.has(t))) continue;
      d.pushTokens = tokens.filter((t) => !dead.has(t));
      d.pushToken = undefined;
    }
    this.schedule();
  }
  async stats() {
    const all = Object.values(this.devices);
    return { devices: all.length, activeAlerts: all.reduce((n, d) => n + d.alerts.filter((a) => a.active).length, 0) };
  }
  async flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.write();
  }

  private schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.write();
    }, 300);
  }

  /** Write to a temp file, then rename over the real one, so a crash mid-write can't corrupt it. */
  private write() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.devices, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

/**
 * A phone's upload of its full trigger list, merged with what the server holds: the server's
 * fired state wins for triggers it already knows, unless the phone re-armed that trigger.
 */
export function mergeIncomingAlerts(prev: Alert[] | undefined, incoming: unknown, rearmed: unknown): Alert[] {
  const list: Alert[] = Array.isArray(incoming) ? (incoming as Alert[]).slice(0, 500) : prev ?? [];
  const rearm = new Set(Array.isArray(rearmed) ? (rearmed as string[]) : []);
  return list.map((a) => {
    const s = prev?.find((x) => x.id === a.id);
    if (!s) return a;
    if (a.active && !s.active && (a.firedAt ?? 0) <= (s.firedAt ?? 0) && !rearm.has(a.id)) return s;
    return a;
  });
}
