export type Wall = [number, number, number, number];

export type Room = {
  id: string; name: string; polygon: number[][]; walls?: Wall[]; sort?: number;
  parentId?: string | null; floorId?: string;
};

export type Floor = {
  id: string; name: string; sort: number; elevation: number; roomCount?: number;
};

export type Opening = {
  id: string; roomId: string; kind: "door" | "window";
  x1: number; y1: number; x2: number; y2: number; swing: number;
};

export type User = {
  username: string; displayName: string; role: "admin" | "user"; authRequired?: boolean;
  usingDefaultPassword?: boolean;
};

export type SceneAction = {
  deviceId: string; capability: string; value: unknown; delay?: number;
};

export type CustomScene = {
  name: string; actions: SceneAction[];
  conditions?: Record<string, any>; enabled?: boolean;
};

export type AuditLogEntry = {
  id: number; ts: string; actor: string; actorRole: string;
  action: string; targetType: string; targetId: string | null;
  targetName: string | null; roomId: string | null;
  detail: any; result: string;
};

export type DeviceState = Record<string, any>;

export type Device = {
  id: string;
  roomId: string;
  name: string;
  type: string;
  /** 展示元数据（来自服务端 catalog）：图标 key 与 3D 模型 key，缺省时前端回退通用样式 */
  icon?: string;
  model?: string | null;
  x?: number | null;
  y?: number | null;
  rotation?: number | null;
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

export type FurnitureType = { id: string; name: string; w: number; h: number; icon: string };

export type DeviceType = {
  type: string;
  name: string;
  capabilities: string[];
  modes: string[];
  state: DeviceState;
  icon?: string;
  model?: string | null;
};

export type Scene = { id: string; name: string; enabled: boolean; custom?: boolean };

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

export type SceneSkip = {
  deviceId: string;
  capability: string;
  reason: string;
};

export type SceneDecision = {
  allowed: boolean;
  reason: string;
  condition: Record<string, any>;
  season: string;
  indoor: number;
  outdoor: number;
  outdoorEstimated: boolean;
  humidity: number;
  presence: string;
  targetTemp: number | null;
  hysteresis: number | null;
};

export type SceneRun = {
  sceneId: string;
  total: number;
  planned?: number;
  failed: number;
  results: Result[];
  skipped?: SceneSkip[];
  decision?: SceneDecision;
  context?: {
    roomId: string | null;
    indoor: number;
    outdoor: number;
    outdoorEstimated: boolean;
    season: string;
  };
};

export type AutomationConfig = {
  enabled: boolean;
  autoLight: boolean;
  lightLuxThreshold: number;
  lightHysteresis: number;
  autoDehumidify: boolean;
  dehumidifyHumidity: number;
  dehumidifyHysteresis: number;
  autoOffUnoccupied: boolean;
  unoccupiedIdleSec: number;
  manualOverrideSeconds: number;
};

export type WeatherConfig = {
  city: string;
  latitude: number;
  longitude: number;
};

export type AppConfig = {
  climate: Record<string, number>;
  sceneConditions: Record<string, any>;
  weather: WeatherConfig;
  automation: AutomationConfig;
  customScenes: Record<string, any>;
  logs: Record<string, number>;
};

export type OutdoorWeather = {
  available: boolean;
  city: string;
  latitude?: number;
  longitude?: number;
  located?: boolean;
  temperature: number | null;
  humidity: number | null;
  source: string;
  fetchedAt: string | null;
  stale: boolean;
  error?: string | null;
};

export type AutomationDecision = {
  id?: number;
  ts: string;
  deviceId: string;
  roomId: string;
  rule: string;
  action: string;
  reason: string;
};

export type NlCommand = {
  deviceId: string; deviceName: string; roomId: string;
  type: string; capability: string; value: unknown;
};

export type NlParseResult = {
  ok: boolean;
  reply: string;
  needsConfirm: boolean;
  parser?: string;
  intent: any;
  commands: NlCommand[];
  executed?: boolean;
  results?: (Result & { deviceName?: string; capability?: string; value?: unknown })[];
};

export type DemoCounts = {
  ok?: boolean;
  mode?: "full" | "blank";
  rooms: number; devices: number; furniture: number; openings: number;
};

export type ConfigAuditEntry = {
  id: number;
  ts: string;
  actor: string;
  key: string;
  oldValue: unknown;
  newValue: unknown;
};

export type ClimateDecision = {
  id: number;
  ts: string;
  deviceId: string;
  roomId: string;
  currentTemp: number;
  targetTemp: number;
  action: string;
  reason: string;
};

export type ImportCounts = {
  rooms?: number;
  furnitureTypes?: number;
  devices?: number;
  furniture?: number;
};

export type EventItem = { id: number; text: string; time: string; bad?: boolean };
