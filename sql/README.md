# sql 目录说明

本目录存放 SQLite 建表脚本与初始化演示数据，对应指导书 7.1 的 `sql/` 目录。

| 文件 | 内容 |
| --- | --- |
| `schema.sql` | 17 张表的建表语句与索引，与 `server/app/repository.py` 的 `SCHEMA` 保持一致 |
| `seed.sql` | 完整演示数据：2 个楼层、16 个房间、32 处门窗、8 类家具、20 件家具、59 台设备、4 个场景与 5 条初始环境采样 |

## 与运行时初始化的关系

- 服务首次启动时 `Repository` 会自动执行同一份建表语句并写入种子数据，并补齐每个房间的环境采样演示点，因此正常使用**无需手工执行 SQL**。
- `seed.sql` 用固定时间戳 `2026-12-01T09:00:00+08:00` 记录初始状态与采样，便于比对与复现。
- 账号口令不写入 SQL：应用首次建库时以 PBKDF2 哈希创建演示账号 `root / 123456` 与 `user / 123456`，避免在仓库中保存口令材料。
- `seed.sql` 中的房间/门窗坐标、设备能力与状态字段均直接取自 `server/app/catalog.py`，与 `GET /api/rooms`、`GET /api/devices` 返回的数据模型一致。

## 手工校验

```bash
python - <<'PY'
import sqlite3
conn = sqlite3.connect(":memory:")
conn.executescript(open("sql/schema.sql", encoding="utf-8").read())
conn.executescript(open("sql/seed.sql", encoding="utf-8").read())
print(conn.execute("SELECT COUNT(*) FROM rooms").fetchone()[0])  # 16
PY
```

`server/tests/test_meta_and_ops.py` 中的 `test_sql_schema_and_seed_match_runtime_model` 会自动执行上述校验，并比对建表结果与运行时 `Repository` 的一致性。
