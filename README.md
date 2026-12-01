# 智能家居系统（SmartHome）课程设计

软件工程课程设计（2026）第 18 组项目仓库。以平面图为入口的轻量智能家居系统，采用五层架构：展示层、策略层、控制层、设备层、数据层。

## 成员

- 华祖鼎（组长）
- 陈逸轩
- 周灿

指导教师：王婷

分工与工作量待全部任务完成后，按实际投入补充，本期暂不列分工表。

## 目录结构

```
.
├─ docs/                   # 课程交付文档与配图
│  ├─ 01-选题报告与分工表.docx … 08-用户手册.docx
│  └─ figures/             # 架构图、用例图、类图、状态图、时序图、线框图、3D 截图
├─ web/                    # 前端（React 19 + TypeScript + Vite + 自研 SVG）
├─ server/                 # 后端（FastAPI + SQLite + WebSocket）
│  ├─ app/                 # 展示/策略/控制/设备/数据五层实现
│  └─ tests/               # pytest 单元与接口测试
└─ README.md
```

第 12–13 周迭代已完成：数据层、设备层、控制层、平面图与设备面板、状态同步；第 14 周起补场景策略与选做功能；第 15 周检查二补齐房间自由绘制、吸附、设备绑定、历史曲线与离线恢复。

## 分支模型

- `main`：始终可运行、可演示，只接受经过评审的合并。
- `feature/<模块>`：功能开发分支，例如 `feature/floorplan`、`feature/control-service`、`feature/strategy`、`feature/device-driver`、`feature/repository`。
- 合并方式：功能分支完成后提 Pull Request，至少 1 人评审通过后合入 `main`；涉及策略与控制层的改动，评审人须由非作者补充至少 1 条失败分支测试。
- **禁止向 `main` 强推（force push）**，禁止直接向 `main` 提交未经评审的功能代码。
- 每周至少完成一次完整合并与联调（周日集成日），确保 `main` 当周可运行。

## 提交信息规范

格式：`<type>: <摘要>`，type 取值：

- `feat`：新增功能
- `fix`：缺陷修复
- `docs`：文档变更
- `refactor`：重构（不改变外部行为）
- `test`：测试相关

示例：`feat: 新增回家场景的指令编排`、`fix: 修正设备超时未回写的状态`。

## 禁止提交的内容

- 任何密钥、Token、证书（`.env`、`*.pem`、`secrets/`）
- 数据库文件与数据库密码（`*.db`、`*.sqlite`）
- `node_modules/`、构建产物（`dist/`、`build/`）、虚拟环境与缓存
- 编辑器本地配置与系统临时文件

以上均已写入 `.gitignore`。

## 技术路线（已定稿）

- 前端：React 19 + TypeScript + Vite，自研 SVG 2D 平面图 + Three.js 3D 局部视图（按需加载，无 WebGL 时回退 2D）
- 后端：Python 3.14 + FastAPI + Uvicorn，原生 WebSocket 推送
- 数据：SQLite（WAL 模式）+ Repository 接口，零安装、事务完整
- 设备：统一驱动接口 + 内置模拟器（19 类、40 台），后续可替换为真实驱动
- 部署：本机双进程启动脚本，不使用 Docker

平面图交互：选中任一设备后，点击平面图标题栏的“3D 视图”，进入该设备附近的 Three.js 立体场景；拖动旋转、滚轮缩放、右键平移，按 Esc 或“退出 3D”返回平面图。2D 与 3D 共用同一份房间、家具与设备数据，状态经 WebSocket 同步。

空间管理：点击顶栏“空间管理”打开弹层，可新增矩形房间（自动生成墙段）、重命名与删除房间；按设备类型新增设备、改名与换房、删除设备；维护家具类型的名称与默认尺寸，删除前检查引用。房间删除、类型删除均带引用约束，避免产生悬空数据。

平面图编辑：点击“画房间”进入画墙模式，单击落点、双击或点击首点闭合，支持撤销一步与 Esc 取消；落点与家具拖动自动吸附 10 cm 网格、墙端点与墙边，按住 Alt 临时关闭吸附；滚轮以指针为中心缩放 50%–200%。选中家具可绑定/解绑同房间设备，设备标记跟随家具中心。设备详情展示最近更新时间、状态时间线和离线重连入口；底栏事件与场景明细可追溯 requestId。

## 设计参考

前端交互与信息层级参考了以下开源智能家居项目，仅借鉴设计思路，未复制其代码：

| 项目 | 参考内容 |
|---|---|
| [Home Assistant](https://www.home-assistant.io/) | 状态跟随视觉（开/关用图标与颜色区分）、单次点击即完成控制、区域化仪表盘布局、平面图叠加设备图层 |
| [Gladys Assistant](https://gladysassistant.com/) | 可分区 Dashboard、设备磁贴 + 详情弹层、主色克制的浅色界面 |
| [openHAB Main UI](https://www.openhab.org/docs/ui/) | 位置 / 设备 / 属性三层语义模型，据此组织“房间 → 设备 → 能力”的展示结构 |
| [ha-floorplan](https://github.com/ExperienceLovelace/ha-floorplan) | SVG 平面图与设备状态联动的实现方式 |
| [Home3D / Home_View](https://github.com/lohith9/Home_View) | 指导书第 4 章介绍的“同一份设计数据、2D 与 3D 两个投影”思路；按其 4.3 路线 C 自建 UI，未复用其代码 |

落地到本项目：左侧房间导航（位置）、中间 SVG 平面图与设备圆点（设备）、右侧面板按设备类型生成控制项（属性）；开启设备用实心圆点 + 高亮描边，关闭为空心，悬停显示名称与状态。选中设备后可进入 3D 局部视图，墙体按多边形拉伸、家具用体块、设备用球形标记并跟随开关状态变色。

第三方许可：3D 视图使用 [three.js](https://threejs.org/)（MIT License）。

## 关键接口（契约冻结后以 `shared/contracts/` 为准）

- `DeviceDriver.describe()` / `execute(cmd, timeout=1.0)` / `on_state(handler)`
- `ControlService.send(cmd)` / `dispatch(plans, scene_id=None, on_progress=None)` / `reconnect(device_id)`
- `InventoryService`：房间、设备、家具类型与家具实例的校验与增删改
- `ISceneStrategy.evaluate(ctx) -> list[DeviceCommand]`
- `ClimatePolicy.target_temp(season, indoor, outdoor, humidity) -> TempDecision`
- `Repository.get_device / list_devices / save_state / state_logs / env_history / transaction`

## 文档索引

- [选题报告与分工表](docs/01-选题报告与分工表.docx)
- [可行性分析报告](docs/02-可行性分析报告.docx)
- [需求规格说明书 v1.0](docs/03-需求规格说明书v1.0.docx)
- [架构设计与评审讲解稿](docs/04-架构设计与评审讲解稿.docx)
- [概要设计说明书](docs/05-概要设计说明书.docx)
- [测试报告](docs/06-测试报告.docx)
- [详细设计说明书](docs/07-详细设计说明书.docx)
- [用户手册](docs/08-用户手册.docx)
- 配图目录：[docs/figures](docs/figures)

## 启动方式

```bash
# 1) 后端（首次先安装依赖）
cd server
pip install -r requirements.txt
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# 2) 前端（开发模式，另开终端）
cd web
npm install
npm run dev            # http://localhost:5173

# 或构建后由后端直接托管
npm run build          # 生成 web/dist，随后访问 http://127.0.0.1:8000
```

## 测试

```bash
cd server
python -m pytest -q    # 24 个用例：策略、控制、仓储、REST、资产 CRUD、历史与离线恢复
```

最近一次结果：`24 passed`。回家场景 23 条命令全部成功，总耗时约 715 ms，单条平均 30.4 ms。
