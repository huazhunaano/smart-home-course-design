export type Wall = [number, number, number, number];

export type Room = { id: string; name: string; polygon: number[][]; walls?: Wall[]; sort?: number };

export type DeviceState = Record<string, any>;

export type Device = {
  id: string;
  roomId: string;
  name: string;
  type: string;
  capabilities: string[];
  driver: string;
  state: DeviceState;
  version: number;
  updatedAt: string;
};

export type Furniture = {
  id: string;
  roomId: string;
  typeId: string;
  name: string;
  x: number;
  y: number;
  rotation: number;
  deviceId: string | null;
};

export type FurnitureType = { id: string; name: string; w: number; h: number };

export type DeviceType = {
  type: string;
  name: string;
  capabilities: string[];
  modes: string[];
  state: DeviceState;
};

export type Scene = { id: string; name: string; enabled: boolean };

export type EnvSample = {
  id?: number;
  roomId: string;
  temperature: number;
  humidity: number;
  ts: string;
};

export type StateLog = {
  id: number;
  deviceId: string;
  state: DeviceState;
  source: string;
  ts: string;
};

export type Result = {
  requestId: string;
  deviceId: string;
  ok: boolean;
  error: string | null;
  latencyMs: number;
  attempts: number;
  capability?: string;
  value?: unknown;
  state?: DeviceState;
  version?: number;
  updatedAt?: string;
};

export type SceneRun = {
  sceneId: string;
  total: number;
  failed: number;
  results: Result[];
};

export type EventItem = { id: number; text: string; time: string; bad?: boolean };
