// Where the server keeps each device's push token and triggers.
// Everything goes through the DeviceStore interface so a database (e.g. Supabase Postgres) can
// replace the JSON file without touching the alert loop or the HTTP routes; see docs/SCALING.md.
import fs from 'node:fs';
import type { Alert } from '../src/alertsEngine.ts';

export type Device = { pushToken?: string; alerts: Alert[]; updatedAt: number };

export interface DeviceStore {
  get(id: string): Promise<Device | undefined>;
  put(id: string, device: Device): Promise<void>;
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
    for (const d of Object.values(this.devices)) if (d.pushToken && dead.has(d.pushToken)) d.pushToken = undefined;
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
