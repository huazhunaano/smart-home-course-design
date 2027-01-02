-- 智能家居系统 SQLite 建表脚本
-- 与 server/app/repository.py 的 SCHEMA 保持一致；服务启动时会自动执行同一份建表语句。
-- 手工初始化：sqlite3 server/data/smart_home.db < sql/schema.sql
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;

CREATE TABLE IF NOT EXISTS floors (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 1,
  elevation REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, polygon TEXT NOT NULL,
  walls TEXT, sort INTEGER NOT NULL, parent_id TEXT,
  floor_id TEXT NOT NULL DEFAULT 'F1'
);
CREATE TABLE IF NOT EXISTS openings (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL, kind TEXT NOT NULL,
  x1 REAL NOT NULL, y1 REAL NOT NULL, x2 REAL NOT NULL, y2 REAL NOT NULL,
  swing INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_openings_room ON openings(room_id);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
  capabilities TEXT NOT NULL, driver TEXT NOT NULL DEFAULT 'sim',
  pos_x REAL, pos_y REAL, pos_rot REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS device_states (
  device_id TEXT PRIMARY KEY, state TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS state_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT NOT NULL,
  state TEXT NOT NULL, source TEXT NOT NULL, ts TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_state_logs_device_ts ON state_logs(device_id, ts);
CREATE TABLE IF NOT EXISTS env_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT NOT NULL,
  temperature REAL NOT NULL, humidity REAL NOT NULL, ts TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_env_room_ts ON env_samples(room_id, ts);
CREATE TABLE IF NOT EXISTS scenes (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS furniture_types (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, w INTEGER NOT NULL, h INTEGER NOT NULL,
  icon TEXT NOT NULL DEFAULT 'generic'
);
CREATE TABLE IF NOT EXISTS furniture (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL, type_id TEXT NOT NULL, name TEXT NOT NULL,
  x REAL NOT NULL, y REAL NOT NULL, rotation INTEGER NOT NULL DEFAULT 0, device_id TEXT
);
CREATE TABLE IF NOT EXISTS app_config (
  key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS config_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, actor TEXT NOT NULL,
  key TEXT NOT NULL, old_value TEXT, new_value TEXT
);
CREATE TABLE IF NOT EXISTS climate_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, device_id TEXT NOT NULL,
  room_id TEXT NOT NULL, current_temp REAL NOT NULL, target_temp REAL NOT NULL,
  action TEXT NOT NULL, reason TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_climate_device_ts ON climate_decisions(device_id, ts);
CREATE TABLE IF NOT EXISTS automation_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, device_id TEXT NOT NULL,
  room_id TEXT NOT NULL, rule TEXT NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_automation_ts ON automation_decisions(id DESC);
CREATE TABLE IF NOT EXISTS maintenance_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL,
  action TEXT NOT NULL, detail TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL,
  actor TEXT NOT NULL, actor_role TEXT NOT NULL DEFAULT 'user',
  action TEXT NOT NULL, target_type TEXT NOT NULL,
  target_id TEXT, target_name TEXT, room_id TEXT,
  detail TEXT, result TEXT NOT NULL DEFAULT 'ok'
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_ts ON audit_logs(id DESC);
CREATE TABLE IF NOT EXISTS users (
  username TEXT PRIMARY KEY, password_hash TEXT NOT NULL,
  display_name TEXT, created_at TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  token_version INTEGER NOT NULL DEFAULT 1
);
