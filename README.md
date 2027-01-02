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
│  ├─ 09-代码互评与评审记录.docx
│  ├─ figures/             # 架构图、用例图、类图、状态图、时序图、线框图、3D 截图
│  └─ screenshots/         # 第15周界面重构、检查点三验收与最新 3D 截图
├─ web/                    # 前端（React 19 + TypeScript + Vite + 自研 SVG），对应指导书 frontend/
├─ server/                 # 后端（FastAPI + SQLite + WebSocket），对应指导书 backend/
│  ├─ app/                 # 展示/策略/控制/设备/数据五层实现
│  └─ tests/               # pytest 单元与接口测试
├─ sql/                    # 建表脚本 schema.sql 与初始化演示数据 seed.sql（对应指导书 sql/）
├─ scripts/                # 一键启动、备份、压测数据与 3D 模型生成脚本
├─ Dockerfile              # 多阶段构建：Node 构建前端 → Python 托管静态产物
├─ docker-compose.yml      # 单容器部署（数据卷挂载 SQLite）
├─ start.bat               # Windows 一键启动入口
└─ README.md
```

> 与指导书 7.1 示例结构的对应：`frontend/` → `web/`、`backend/` → `server/`、`sql/` → `sql/`、`docs/` → `docs/`；`start.sh` 位于 `scripts/start.sh`，根目录提供 `start.bat` 入口与 `docker-compose.yml`。目录名沿用项目既有约定，未做整体重命名，避免破坏脚本与文档中的路径引用。

第 12–13 周迭代已完成：数据层、设备层、控制层、平面图与设备面板、状态同步；第 14 周起补场景策略与选做功能；第 15 周检查二补齐房间自由绘制、吸附、设备绑定、历史曲线与离线恢复；Gate 2 补齐搜索筛选、JSON/CSV 导入导出、登录鉴权、运行配置、F5 条件/滞回/依据、家具改名换房与性能实测。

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

- 前端：React 19 + TypeScript + Vite，自研 SVG 2D 平面图 + Three.js 全屋 3D 沙盘（按需加载，无 WebGL 时回退 2D）
- 后端：Python 3.14 + FastAPI + Uvicorn，原生 WebSocket 推送
- 数据：SQLite（WAL 模式）+ Repository 接口，零安装、事务完整
- 设备：统一驱动接口 + 内置模拟器（18 类、59 台；一层 38 台 + 二层 21 台），后续可替换为真实驱动
- 部署：本机双进程启动脚本（`start.bat` / `scripts/start.ps1` / `scripts/start.sh`）；另提供 Docker Compose 单容器部署，构建前端静态产物后由 FastAPI 统一托管

界面重构（2026）：顶部导航分为 **首页 / 房间 / 场景 / 审计日志（管理员）**，采用暖色家居设计系统与统一字号阶梯（正文 15–16px、辅助 13–14px、最小 12px），支持明暗主题与响应式。登录后首页只保留“回家 / 离家 / 睡眠 / 起夜”等快捷操作；执行时弹出轻量设备状态层，仅显示设备名与开/关，约 1.9 秒自动消失。房间页保留平面图、3D 沙盘、设备面板、环境曲线、场景报告、划分/删除房间与家具绑定等原有能力，并新增“添加”弹窗（全部 / 家具 / 设备分类）。

平面图交互：点击房间页的“3D 沙盘”，进入当前楼层（一层 9 个房间或二层 7 个房间）的 Three.js 立体场景，墙体、家具和可控设备一次呈现，点击房间或设备可联动右侧控制面板。设备以可识别的实体模型呈现（灯、空调、冰箱、洗衣机、洗碗机、门锁等），模型来源为 Kenney 与 Poly Pizza，逐项署名见 [web/public/models/ATTRIBUTION.md](web/public/models/ATTRIBUTION.md)。

模型校准参数已固化在源码 `DEFAULT_CALIBRATION`（15 项家具/设备偏移，覆盖 3D 模型显示位置与朝向），不提供运行时调试开关，也不再读取浏览器本地校准配置。视图状态记忆：2D/3D 模式（`smarthome_view3d`）、当前楼层（`smarthome_floor`）与各楼层 3D 相机视角（`smarthome_3d_cameras_v1`）会保存到本机，刷新或退出重进后恢复；「俯视 / 环视复位」仍可随时重置当前楼层视角。交互细节：3D 拖拽被系统中断（pointercancel）时画面回滚到原位；2D/3D 家具拖拽统一校验所属房间边界与同房间家具碰撞，被拒绝时保持上一个合法位置并提示；2D 拖动仅在位置实际变化时提交保存，单纯点击不再产生写请求；越界/重叠/旋转无效均有提示。稳定性：3D 懒加载增加错误边界（加载失败可重试或返回 2D），WebGL 上下文丢失时显示明确提示而非黑屏。

3D 沙盘升级（2026）：家具（沙发、床、衣柜、餐桌、电视柜、书桌、床头柜）与门窗改为真实 GLB 模型（`web/public/models/furniture/`，由 `scripts/gen_furniture_models.py` 在 Blender 中程序化生成，署名见 ATTRIBUTION.md）；墙体按门窗位置真实开洞（门全高切断、窗保留窗台墙与过梁）并放入门窗内饰，玻璃透明。新增昼夜光照系统：按“光照时间”驱动太阳方位/颜色/强度、天空与半球光、月光与黄昏过渡，配合 ACES 色调映射与环境贴图；支持“实时同步当前时间”开关与时间滑块。左上角信息面板默认精简展示（一行摘要），可点击 ▸/▾ 展开完整统计、操作提示与光照时间控制，选中设备/家具时自动展开；右上角提供“俯视/环视复位/退出 3D”视角控件。灯具点光源按色温在 2700–6500K 间混色、按亮度塑形，并带光晕、光束与投影；模拟驱动在调亮度/色温或开灯时自动补默认亮度，避免“开灯不亮”。3D 拖拽设备采用自由摆放：落点需位于某个房间内（可落在任意类型房间或家具旁；`free` 参数仅管理员可写），落入其他房间自动更新归属房间，落在所有房间外则回位提示；家具拖动约束在所属房间内并避免与同房间家具穿模。不传 `free` 的接口调用仍按房间边界校验。墙体采用真实高度 2.4 m，并按相机方位对挡住视线的墙体做透视淡出（透明度约 0.16），室内与家具始终可见；门窗开洞按真实尺寸（门 2.0 m、窗台 0.9 m、窗顶 2.1 m）。家具模型按足迹等比缩放，高度随比例自然得出，不再纵向拉伸，与墙面/地面/其他家具的尺寸关系准确；3D 拖动与旋转家具时校验房间边界与同房间家具碰撞，越界或穿模时保持上一个合法位置（与 2D 平面图约束一致）。设备默认落位按挂载方式自动归位（未单独配置布局时：吸顶灯放在房间几何中心、壁挂与落地家电吸附最近墙面并朝向房间中心、机器人在房间中部；被自由拖动后的设备保留落点并朝向房间中心）。自动落位（未手动拖拽）的贴墙设备（壁挂/落地）沿墙落位时自动避开门口（始终）与窗洞（设备竖直区间与窗相交时），同墙设备保持间距，最近墙放不下时按距离换相邻墙；手动拖拽定位过的设备保持用户落点，刷新后不再被自动移位。2D 平面图设备图标对互相重叠、压住门/窗图元的情况做螺旋避让，仅移动冲突图标、不影响其他区域。3D 拖动/旋转提交采用原地同步（只更新受影响对象的变换与校准基准，不再重建整个 Three.js 场景，相机与模型加载状态保持）；设备拖动落点必须位于某个房间内，落入其他房间时自动更新归属房间（`roomId`）并解除与原房间家具的绑定，落在房间外则回位并提示；房间页工具条提供撤销/重做（也可用 Ctrl+Z / Ctrl+Shift+Z 或 Ctrl+Y，最多 20 步），覆盖家具与设备的移动和旋转；撤销设备拖动会用 `auto: true` 清空手动坐标恢复自动落位。「实时同步当前时间」开启时时钟文本每秒跳动，光照按 30 秒节奏刷新；未点亮的灯具不参与阴影渲染。窗帘设备已下线：不再内置窗帘设备、模型与相关场景动作，旧库启动迁移时会自动清理遗留的窗帘设备及其状态/历史，避免 3D 中残留占位球体。温湿度、人体、光照、烟感等纯数据传感器不生成 3D 实体；拖动旋转、滚轮缩放、右键平移，按 Esc 或“退出 3D”返回平面图。2D 与 3D 共用同一份房间、家具与设备数据，状态经 WebSocket 同步。平面图新增门（门扇与开启弧线）、窗（双线窗框）以及床、沙发、衣柜、餐桌、书桌、电视柜、床头柜等具体 SVG 图形；管理员可在房间页“应用真实户型”切换更贴近常见三居室的满铺模板（含 18 处门窗与家具布置，保留设备与账号）。

空间管理：点击顶栏“空间管理”打开弹层，可新增矩形房间（自动生成墙段，拒绝与现有房间重叠）、重命名与删除房间；当前房间标题栏也提供“删除房间”，房间内不能有设备或家具，划分出的子房间删除后区域会并回父房间。按设备类型新增设备、改名与换房（换房自动解绑旧房间家具）、删除设备；维护家具类型的名称与默认尺寸，删除前检查引用。房间删除、类型删除均带引用约束，避免产生悬空数据。

家具/设备类型元数据：家具类型增加 `icon` 字段（管理界面“空间管理 → 家具类型”可选示意图，未知标识回退通用矩形），设备类型由后端目录统一下发 `icon` 与 3D `model` 标识，前端图标、俯视示意图与 3D 沙盘均按标识渲染，未知类型回退通用图标/占位体。新增设备类型只需在 `server/app/catalog.py` 登记能力与初始状态，控制层与前端无需改代码。

平面图编辑：先选中一个房间，点击“划分房间”，在该房间内画闭合区域，要求至少贴住父房间的一段墙边；后端从父房间扣除该区域并创建新房间，共享墙自动生成，父房间可变为 L 形等凹多边形。支持撤销一步与 Esc 取消；落点吸附 10 cm 网格与墙边；划分区域内有家具时会提示先移出。删除划分出的子房间时区域自动并回父房间；旧版本遗留的无父级记录缺口会在启动时对内置房间自动修复。家具拖动吸附 10 cm，按住 Alt 临时关闭吸附；滚轮以指针为中心缩放 50%–200%。选中家具可绑定/解绑同房间设备，设备标记跟随家具中心；新增家具既可点选放到房间中心，也可在“添加”弹窗中把家具卡片直接拖到平面图指定位置（自动吸附 10 cm 并校验落在房间内）；后续在 2D/3D 中拖动或旋转统一校验所属房间边界与同房间家具碰撞，越界或穿模时保持上一个合法位置并提示。删除、换房、导入等操作统一使用站内确认弹窗（支持标题与危险操作样式），不再调用浏览器原生 `confirm/prompt`。设备详情展示最近更新时间、状态时间线和离线重连入口，并提供故障注入（模拟超时/拒绝）；底栏事件与场景明细可追溯 requestId。

搜索与筛选：左栏提供设备名称/ID 关键字与类别筛选，输入防抖 200 ms；命中设备在平面图上以虚线圈高亮、未命中淡化，搜索结果可直接点击进入控制。

运行配置：管理员顶栏“运行配置”可修改夏季/冬季目标温度、除湿阈值、过渡季目标、1℃ 滞回带宽与采样周期，并可配置 E1 环境自适应参数（自动开灯光照阈值/回差、高湿除湿阈值/回差、无人关闭延时、手动接管让位时长），保存后立即生效并写入审计日志；弹窗内还可查看最近自动化决策、立即执行环境策略，以及一键切换 **完整演示数据 / 空白环境**。自定义场景改为“场景”页面的分步向导：填写名称 → 多选房间 → 多选设备 → 按设备类型设置（如空调直接输入目标温度，并可设置 0–60 秒延时）→ 确认保存；支持一个场景批量设置多台设备，并可编辑、删除、执行。场景触发支持在场、时段、季节与环境阈值条件，不满足时返回 `skipped` 与原因，不计入失败。

室外天气与环境自适应（E1）：后端通过 Open-Meteo 免费接口获取真实室外温度与湿度（前端自动请求浏览器定位并使用当前位置，定位不可用或未授权时回退到管理员在“运行配置 → 天气位置”设置的城市/经纬度，默认上海；环境变量 `SMART_HOME_WEATHER_CITY/LAT/LON` 可作为默认值，`SMART_HOME_WEATHER_OFFLINE=1` 可离线），按位置缓存 10 分钟并带失败回退，室外温度超出 -60–60℃ 视为不可用并回退室内值；首页与房间页显示室外天气，温控/场景决策优先使用真实室外温度。传感器模拟（有人/无人、无人时长、光照 0–100000 lx、温湿度）除更新设备状态外，温湿度会同步写入环境采样；采样器把在线温湿度按“读数变化或 2 分钟心跳”补记为新鲜采样。自动策略优先级：手动接管（手动、自然语言、场景操作后默认 30 分钟内让位）→ 无人超时关闭 → 高湿自动除湿 → 低照度自动开灯 → 滞回温控；温湿度传感器全部离线或采样超过 300 秒时跳过除湿/温控，人体传感器离线时跳过无人关闭与自动开灯，光照传感器离线时跳过自动开灯；除湿回差带内保持自动开启的 dry 模式，避免被温控抢占；所有决策写入 `automation_decisions` 并在设备面板时间线标注来源。

自然语言控制（E3）：首页提供“一句话控制”，支持中文数字与全角数字（“调到二十六度”）、相对调节（“调高两度”“调亮一点”“亮度调低 20%”）、关灯短语（“把客厅灯关了”“关灯”）、空调模式/自动风/风速档位、净化器睡眠、洗碗机快洗、洗衣机脱水等设备模式；支持复合指令逐句解析与上下文继承（“打开客厅灯并把客厅空调调到 26 度”“把客厅空调调到 26 度，风速调成自动”）、多房间与同名房间楼层消歧（“打开客厅和次卧的灯”“打开二层主卧的灯”）；越界值直接拒绝而非截断，传感器类设备返回只读提示，指令最长 200 字；关键词规则为默认路径，配置 `SMART_HOME_LLM_URL/API_KEY/MODEL` 时可选调用大模型，输出经结构/房间/能力白名单校验，非法或失败自动回退规则解析；解锁门锁、关闭冰箱等危险操作必须二次确认；执行结果写入审计日志。

审计日志：管理员可见“审计日志”页面与 `/api/audit/logs`，记录时间、操作人、角色、操作类型、目标设备/场景/房间、变更内容与结果；覆盖设备指令、场景触发（含每台设备开关状态与结果）、自定义场景增删改、运行配置、房间/设备/家具/家具类型/楼层/门窗增删改、户型模板与数据导入。普通用户无权访问，后端返回 403。

多层户型（Phase 1）：新增 `floors` 表（id/name/sort/elevation）与 `rooms.floor_id`，提供 `/api/floors` 与房间楼层筛选；默认内置一层（9 房间、41 台设备、10 件家具、17 处门窗）与二层（7 房间、24 台设备、10 件家具、15 处门窗），登录后默认进入二层；房间页顶部支持楼层切换，管理员可新增楼层与删除空楼层，2D/3D 按当前楼层渲染；数据模型、接口与快照导入导出均已预留多层扩展，完整多层编辑器与楼梯导航留待后续。

演示数据切换：管理员“运行配置 → 演示数据”可一键切换完整演示数据（两层 16 房间 / 59 设备 / 20 家具 / 32 门窗）与空白环境（仅保留空的一层与家具类型，用于现场即兴操作），操作写入审计日志。天气数据来源：Open-Meteo（CC BY 4.0，https://open-meteo.com/）。

场景可解释性：场景响应返回 `decision`（季节、室内外温度、湿度、目标温度、依据），执行明细顶部展示“当前…→目标…，因为…”；空调设备面板展示最近一次温控决策。

登录与鉴权：默认开启账号密码登录，首次建库自动创建管理员 `root` / `123456` 与普通用户 `user` / `123456`（PBKDF2 哈希存库）。除 `/api/auth/login`、`/api/auth/status`、`/api/health` 外，所有接口（含只读 GET）都要求 Bearer 令牌；令牌为 8 小时 HMAC，携带账号令牌版本号（`users.token_version`），登录后可在右上角“修改密码”更换口令（至少 8 位且含字母与数字），改密会使旧令牌立即失效；同一来源+账号 5 分钟内连续失败 5 次后暂时锁定（返回 429）。WebSocket 改为连接建立后首帧发送 `{"type":"auth","token":"..."}`，不再把令牌放进 URL。`users.role` 区分管理员与普通用户：普通用户可查看房间、控制设备、触发场景与维护自定义场景；审计日志、运行配置、空间管理、导入导出仅管理员可用。令牌密钥从 `SMART_HOME_SECRET` 读取，未设置时每次启动随机生成。

导入导出：“空间管理 → 导入导出”支持 JSON 全量快照与固定表头 CSV；导入先全量校验（行号 + 字段），失败不修改数据库，成功后单事务写入并刷新平面图。

界面与主题（P52）：顶部房间标签优先切换空间，场景卡片、平面图与控制面板形成“空间 → 场景 → 设备”的主线；支持明亮/暗色主题切换并记忆到本地，动效遵循 `prefers-reduced-motion`；1366×768 下控制面板收为底部抽屉，平面图自动适应可视高度，无横向滚动。

第三方许可：3D 沙盘使用 [three.js](https://threejs.org/)（MIT License）；设备模型来自 [Kenney Furniture Kit](https://kenney.nl/assets/furniture-kit)（CC0 1.0）与 [Poly Pizza](https://poly.pizza/)（CC0 1.0 / CC-BY 3.0），家具与门窗模型由 `scripts/gen_furniture_models.py` 程序化原创生成（CC0 1.0），逐项署名见 `web/public/models/ATTRIBUTION.md`；室外天气来自 [Open-Meteo](https://open-meteo.com/)（CC BY 4.0）。

## 关键接口（契约冻结后以 `shared/contracts/` 为准）

- `DeviceDriver.describe()` / `execute(cmd, timeout=1.0)` / `on_state(handler)`
- `ControlService.send(cmd)` / `dispatch(plans, scene_id=None, on_progress=None)` / `reconnect(device_id)`
- `InventoryService`：房间、设备、家具类型与家具实例的校验与增删改
- `ISceneStrategy.evaluate(ctx) -> list[DeviceCommand]` / `check_conditions(condition, ctx)`
- `ClimatePolicy.target_temp(season, indoor, outdoor, humidity, config) -> TempDecision`
- `ClimateLoop.tick(season=None) -> list[ClimateDecision]`（含 E1 自动灯光/除湿/无人关闭/手动接管与真实室外温度）
- `weather.get_outdoor(force=False)`、`nlp.parse_command(repo, text)`
- `Repository.get_device / list_devices / save_state / state_logs / env_history / export_snapshot / import_snapshot / reset_demo / manual_override_devices / automation_decisions / transaction`
- `transfer.import_payload / export_csv / parse_csv`、`auth.create_token / verify_token`

## 文档索引

- [选题报告与分工表](docs/01-选题报告与分工表.docx)
- [可行性分析报告](docs/02-可行性分析报告.docx)
- [需求规格说明书 v1.5](docs/03-需求规格说明书v1.5.docx)
- [架构设计与评审讲解稿](docs/04-架构设计与评审讲解稿.docx)
- [概要设计说明书](docs/05-概要设计说明书.docx)
- [测试报告](docs/06-测试报告.docx)
- [详细设计说明书](docs/07-详细设计说明书.docx)
- [用户手册](docs/08-用户手册.docx)
- [代码互评与评审记录](docs/09-代码互评与评审记录.docx)
- 配图目录：[docs/figures](docs/figures)、验收截图：[docs/screenshots](docs/screenshots)

## 启动方式

推荐一键启动（自动检查环境、安装依赖、构建前端、启动后端）：

```bat
:: Windows 一键启动（双击根目录 start.bat，或命令行执行；可选参数指定端口）
start.bat
start.bat 8001
```

```powershell
# Windows PowerShell
powershell -ExecutionPolicy Bypass -File scripts\start.ps1
```

```bash
# Linux / macOS / Git Bash
bash scripts/start.sh
```

首次启动会自动创建演示账号：管理员 `root` / `123456`、普通用户 `user` / `123456`（口令以 PBKDF2 哈希存入 SQLite，不在代码或环境变量中保存明文）。登录页可直接点选演示账号；也可复制 `.env.example` 为 `.env` 设置 `SMART_HOME_SECRET`、`SMART_HOME_AUTH` 与 `SMART_HOME_CORS`。

Docker Compose 部署（单容器，前端构建产物由后端托管，访问 http://localhost:8000）：

```bash
docker compose up -d --build
docker compose logs -f smarthome
docker compose down            # 数据保存在 smarthome-data 卷中，down 不会删除
```

容器内数据库路径为 `/data/smart_home.db`，通过 `smarthome-data` 卷持久化；`docker compose up` 后首次启动同样自动建表、写入演示数据并创建演示账号。环境变量可在 `docker-compose.yml` 中调整（如 `SMART_HOME_AUTH`、`SMART_HOME_WEATHER_CITY/LAT/LON`，以及可选的 `SMART_HOME_LLM_URL/API_KEY/MODEL`）。

手动排障：

```bash
cd server && pip install -r requirements.txt
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
# 另开终端（开发模式）
cd web && npm install && npm run dev    # http://localhost:5173
```

## 测试与性能

```bash
cd server
python -m pytest -q    # 107 个用例：策略、控制、鉴权/限速/改密、配置、导入导出、REST、资产 CRUD、类型元数据、自由摆放/自动落位、旧库窗帘清理、灯光驱动、幂等、几何约束、历史与离线恢复、E1/E3 边界、SQL 脚本一致性
```

最近一次结果：`107 passed`（约 28 s，2 条依赖弃用告警）。单条控制命令端到端平均约 30 ms；回家场景 20 条命令约 2.6 s（含 2 台热水器各 1 s 延时）。

数据备份与恢复：`python scripts/backup_db.py` 使用 SQLite 在线备份 API 生成一致性副本到 `backups/`（默认保留最近 14 份，`--keep N` 可调），`--list` 查看备份，`--restore <文件>` 恢复（恢复前自动备份当前库）。后端采样循环异常会写入 `maintenance_logs`，管理员可通过 `GET /api/maintenance/logs` 查看。

压测数据：`python scripts/perf_seed.py` 生成 100 台设备、50 件家具的独立数据库 `.local/perf.db`。浏览器 `?perf=1` 显示实时 FPS、首屏与 DCL；实测 100 设备/50 家具下拖拽 FPS 约 200、首屏约 84–92 ms，960×632 视口无水平溢出（窄于 1366×768 验收尺寸）。

## 导入导出格式

JSON 全量快照：`GET /api/export` 返回 `{version, floors, rooms, openings, furnitureTypes, devices, furniture}`；`POST /api/import` 接收同结构，按 ID upsert，校验失败返回 400，`detail.details` 含 `row/field/message`。

CSV 固定表头：

- 家具：`id,roomId,typeId,name,x,y,rotation,deviceId`
- 设备：`id,roomId,name,type,driver`

接口：`GET /api/export/furniture.csv`、`GET /api/export/devices.csv`、`POST /api/import/csv`（`{kind, content}`）。CSV 导入设备时保留已有状态，新设备按类型初始化。

## Issue 与 PR 协作流程

任何 Issue 的完成都必须走以下流程，**禁止直接向 `main` 提交**：

1. **建分支**：从最新 `main` 拉出 `feature/Pxx-简短描述`、`fix/Pxx-简短描述` 或 `docs/Pxx-简短描述`。
2. **开发与自检**：提交前运行 `pytest`、`tsc --noEmit`、`npm run build`；涉及接口、数据或交互的改动必须同步文档。
3. **提交**：提交信息包含 P 编号与一句话说明，例如 `feat(P53): 幂等缓存键校验设备与能力`。
4. **开 PR**：使用 `.github/pull_request_template.md`，正文写清对应 Issue、做了什么、验证方式、风险与遗留；使用 `Closes #xx` 关联 Issue。
5. **评审**：至少 1 名其他成员 Review；作者不能自我批准。评审意见必须回复或整改后才能合并。
6. **合并**：优先使用 Merge commit；合并后删除功能分支，确认 Issue 自动关闭；未自动关闭时手动关闭并留下验证说明。
7. **禁止事项**：不直接推 `main`，不 force push，不在未评审的情况下合并自己的 PR。

> 单维护者仓库的例外：GitHub 会拒绝作者自我批准。此类 PR 必须在评论中记录自检结论与验证证据，并按管理员权限合并；这是例外，不作为常规流程。

PR 检查清单：

- [ ] 关联 Issue，并写清验收标准如何被满足
- [ ] 后端测试通过，前端类型检查与构建通过
- [ ] 涉及接口/数据/交互时，文档已同步
- [ ] 至少 1 名其他成员 Review
- [ ] 合并后删除分支，Issue 状态与验证记录一致
