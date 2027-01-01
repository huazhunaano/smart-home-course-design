# -*- coding: utf-8 -*-
"""设备目录、能力规格、房间与种子数据（与需求文档一致：19 类、40 台）。"""

# 能力规格：name -> (kind, min, max, enum)
CAP_SPECS = {
    "power": ("bool", None, None, None),
    "brightness": ("int", 0, 100, None),
    "colorTemp": ("int", 2700, 6500, None),
    "lockState": ("enum", None, None, ["locked", "unlocked"]),
    "mode": ("enum", None, None, []),
    "targetTemp": ("int", 16, 30, None),
    "fanSpeed": ("enum", None, None, ["low", "mid", "high", "auto"]),
    "position": ("int", 0, 100, None),
    "volume": ("int", 0, 100, None),
    "fridgeTemp": ("int", 2, 8, None),
    "freezerTemp": ("int", -24, -16, None),
    "waterTemp": ("int", 35, 60, None),
    "heaterMode": ("enum", None, None, ["instant", "storage"]),
}

# 设备类型 -> 能力列表
TYPE_CAPS = {
    "light": ["power", "brightness", "colorTemp"],
    "lock": ["lockState"],
    "ac": ["power", "mode", "targetTemp", "fanSpeed"],
    "curtain": ["position"],
    "thsensor": [],
    "presence": [],
    "lux": [],
    "tv": ["power", "volume"],
    "purifier": ["power", "mode"],
    "robot": ["power", "mode"],
    "speaker": ["power", "volume"],
    "hood": ["power", "fanSpeed"],
    "dishwasher": ["power", "mode"],
    "ricecooker": ["power", "mode"],
    "fridge": ["power", "fridgeTemp", "freezerTemp"],
    "smoke": [],
    "socket": ["power"],
    "waterheater": ["power", "targetTemp", "heaterMode"],
    "washer": ["power", "mode"],
}

TYPE_NAMES = {
    "light": "灯",
    "lock": "智能门锁",
    "ac": "空调",
    "curtain": "窗帘",
    "thsensor": "温湿度传感器",
    "presence": "人体传感器",
    "lux": "光照传感器",
    "tv": "电视",
    "purifier": "空气净化器",
    "robot": "扫地机器人",
    "speaker": "音箱",
    "hood": "油烟机",
    "dishwasher": "洗碗机",
    "ricecooker": "电饭煲",
    "fridge": "冰箱",
    "smoke": "烟感",
    "socket": "智能插座",
    "waterheater": "电热水器",
    "washer": "洗衣机",
}

# 设备类型展示元数据：icon 供平面图/列表/面板图标，model 供 3D 沙盘模型。
# 新增类型只需在 TYPE_CAPS 登记；未在此登记则回退通用图标（generic）与无 3D 模型，
# 前端无需为新增类型改代码。
TYPE_META = {
    "light": {"icon": "light", "model": "light-ceiling"},
    "lock": {"icon": "lock", "model": "lock"},
    "ac": {"icon": "ac", "model": "ac"},
    "curtain": {"icon": "curtain", "model": "curtain"},
    "thsensor": {"icon": "thsensor", "model": None},
    "presence": {"icon": "presence", "model": None},
    "lux": {"icon": "lux", "model": None},
    "tv": {"icon": "tv", "model": "tv"},
    "purifier": {"icon": "purifier", "model": "purifier"},
    "robot": {"icon": "robot", "model": "robot"},
    "speaker": {"icon": "speaker", "model": "speaker"},
    "hood": {"icon": "hood", "model": "hood"},
    "dishwasher": {"icon": "dishwasher", "model": "dishwasher"},
    "ricecooker": {"icon": "ricecooker", "model": "ricecooker"},
    "fridge": {"icon": "fridge", "model": "fridge"},
    "smoke": {"icon": "smoke", "model": None},
    "socket": {"icon": "socket", "model": "socket"},
    "waterheater": {"icon": "waterheater", "model": "waterheater"},
    "washer": {"icon": "washer", "model": "washer"},
}

# 家具类型图标标识：前端按此渲染俯视示意图与平面图图形，未知标识回退通用矩形。
FURNITURE_ICONS = ["sofa", "bed_double", "bed_single", "wardrobe", "dining_table",
                   "tv_cabinet", "desk", "nightstand", "generic"]


def device_meta(typ: str) -> dict:
    """返回设备类型的展示元数据；未登记类型回退通用图标且不指定 3D 模型。"""
    meta = TYPE_META.get(typ) or {}
    return {"icon": meta.get("icon") or "generic", "model": meta.get("model")}


MODE_ENUMS = {
    "ac": ["cool", "heat", "fan", "dry", "auto"],
    "purifier": ["auto", "sleep", "high"],
    "robot": ["clean", "dock"],
    "hood": ["low", "mid", "high"],
    "dishwasher": ["quick", "standard", "eco"],
    "ricecooker": ["cook", "soup", "keepwarm"],
    "washer": ["standard", "quick", "spin"],
}

INITIAL_STATE = {
    "light": {"power": False, "brightness": 0, "colorTemp": 4000},
    "lock": {"lockState": "locked"},
    "ac": {"power": False, "mode": "cool", "targetTemp": 26, "fanSpeed": "auto", "currentTemp": 28},
    "curtain": {"position": 0},
    "thsensor": {"temperature": 26.0, "humidity": 55.0},
    "presence": {"presence": False, "idleSec": 0},
    "lux": {"lux": 300},
    "tv": {"power": False, "volume": 20},
    "purifier": {"power": False, "mode": "auto", "pm25": 35},
    "robot": {"power": False, "mode": "dock", "battery": 80, "position": {"x": 0, "y": 0}},
    "speaker": {"power": False, "volume": 30},
    "hood": {"power": False, "fanSpeed": "low"},
    "dishwasher": {"power": False, "mode": "standard", "remainingTime": 0},
    "ricecooker": {"power": False, "mode": "keepwarm", "remainingTime": 0},
    "fridge": {"power": True, "fridgeTemp": 4, "freezerTemp": -18},
    "smoke": {"smoke": False},
    "socket": {"power": False, "powerConsumption": 0},
    "waterheater": {"power": False, "targetTemp": 45, "heaterMode": "storage"},
    "washer": {"power": False, "mode": "standard", "remainingTime": 0},
}

# 房间：id, 名称, 多边形（cm）, 排序
ROOMS = [
    ("R1", "玄关", [[0, 0], [400, 0], [400, 150], [0, 150]], 1),
    ("R2", "客厅", [[400, 0], [760, 0], [760, 420], [400, 420]], 2),
    ("R3", "餐厅", [[760, 0], [1200, 0], [1200, 220], [760, 220]], 3),
    ("R4", "厨房", [[760, 220], [1200, 220], [1200, 480], [760, 480]], 4),
    ("R5", "主卧", [[0, 150], [400, 150], [400, 470], [0, 470]], 5),
    ("R6", "次卧", [[0, 470], [400, 470], [400, 650], [0, 650]], 6),
    ("R7", "老人房", [[400, 620], [760, 620], [760, 800], [400, 800]], 7),
    ("R8", "卫生间", [[400, 420], [600, 420], [600, 620], [400, 620]], 8),
    ("R9", "阳台", [[760, 480], [1200, 480], [1200, 800], [760, 800]], 9),
]

# (id, room, 名称, 类型)
DEVICES = [
    ("lock.entry", "R1", "智能门锁", "lock"),
    ("light.entry", "R1", "玄关灯", "light"),
    ("presence.entry", "R1", "玄关人体", "presence"),
    ("ac.living", "R2", "客厅空调", "ac"),
    ("light.living", "R2", "客厅吸顶灯", "light"),
    ("curtain.living", "R2", "客厅窗帘", "curtain"),
    ("thsensor.living", "R2", "客厅温湿度", "thsensor"),
    ("presence.living", "R2", "客厅人体", "presence"),
    ("lux.living", "R2", "客厅光照", "lux"),
    ("tv.living", "R2", "客厅电视", "tv"),
    ("purifier.living", "R2", "空气净化器", "purifier"),
    ("robot.living", "R2", "扫地机器人", "robot"),
    ("speaker.living", "R2", "智能音箱", "speaker"),
    ("light.dining", "R3", "餐厅吊灯", "light"),
    ("thsensor.dining", "R3", "餐厅温湿度", "thsensor"),
    ("light.kitchen", "R4", "厨房橱柜灯", "light"),
    ("hood.kitchen", "R4", "油烟机", "hood"),
    ("dishwasher.kitchen", "R4", "洗碗机", "dishwasher"),
    ("ricecooker.kitchen", "R4", "电饭煲", "ricecooker"),
    ("fridge.kitchen", "R4", "冰箱", "fridge"),
    ("smoke.kitchen", "R4", "烟感", "smoke"),
    ("socket.kitchen.1", "R4", "厨房插座 1", "socket"),
    ("socket.kitchen.2", "R4", "厨房插座 2", "socket"),
    ("ac.master", "R5", "主卧空调", "ac"),
    ("light.master", "R5", "主卧床头灯", "light"),
    ("curtain.master", "R5", "主卧窗帘", "curtain"),
    ("thsensor.master", "R5", "主卧温湿度", "thsensor"),
    ("ac.second", "R6", "次卧空调", "ac"),
    ("light.second", "R6", "次卧吸顶灯", "light"),
    ("thsensor.second", "R6", "次卧温湿度", "thsensor"),
    ("ac.elder", "R7", "老人房空调", "ac"),
    ("light.elder", "R7", "老人房夜灯", "light"),
    ("presence.elder", "R7", "老人房人体", "presence"),
    ("light.bath", "R8", "卫生间镜前灯", "light"),
    ("waterheater.bath", "R8", "电热水器", "waterheater"),
    ("presence.bath", "R8", "卫生间人体", "presence"),
    ("thsensor.bath", "R8", "卫生间温湿度", "thsensor"),
    ("curtain.balcony", "R9", "阳台窗帘", "curtain"),
    ("lux.balcony", "R9", "阳台光照", "lux"),
    ("washer.balcony", "R9", "洗衣机", "washer"),
    ("socket.balcony", "R9", "阳台插座", "socket"),
]

FURNITURE_TYPES = [
    ("sofa", "沙发", 220, 90),
    ("bed_double", "双人床", 180, 200),
    ("bed_single", "单人床", 120, 200),
    ("wardrobe", "衣柜", 200, 60),
    ("dining_table", "餐桌", 140, 80),
    ("tv_cabinet", "电视柜", 180, 40),
    ("desk", "书桌", 120, 60),
    ("nightstand", "床头柜", 45, 40),
]

SCENES = [
    ("home", "回家", 1),
    ("away", "离家", 1),
    ("sleep", "睡眠", 1),
    ("night", "起夜", 1),
]

# 默认户型（R1–R9）的门窗：kind, 所在墙段两端点，swing 为门扇开启方向
OPENINGS_SEED = [
    ("d1", "R1", "door", 140, 0, 220, 0, 1),
    ("d2", "R1", "door", 400, 50, 400, 120, -1),
    ("d3", "R2", "door", 760, 80, 760, 150, -1),
    ("d4", "R3", "door", 880, 220, 950, 220, 1),
    ("d5", "R5", "door", 400, 240, 400, 310, -1),
    ("d6", "R6", "door", 120, 470, 190, 470, 1),
    ("d7", "R7", "door", 480, 620, 550, 620, 1),
    ("d8", "R9", "door", 900, 480, 970, 480, -1),
    ("d9", "R8", "door", 460, 420, 530, 420, 1),
    ("w1", "R2", "window", 500, 0, 660, 0, 1),
    ("w2", "R5", "window", 0, 240, 0, 360, 1),
    ("w3", "R6", "window", 0, 520, 0, 600, 1),
    ("w4", "R7", "window", 500, 800, 680, 800, 1),
    ("w5", "R9", "window", 1200, 560, 1200, 700, 1),
    ("w6", "R9", "window", 900, 800, 1080, 800, 1),
    ("w7", "R3", "window", 900, 0, 1080, 0, 1),
    ("w8", "R4", "window", 1200, 300, 1200, 400, 1),
]

# 二层（F2）种子数据：7 个房间、24 台设备、10 件家具与 15 处门窗。
SECOND_FLOOR_ROOMS = [
    ("R10", "二层起居室", [[0, 0], [420, 0], [420, 400], [0, 400]], 10),
    ("R11", "主卧", [[420, 0], [840, 0], [840, 400], [420, 400]], 11),
    ("R12", "衣帽间", [[840, 0], [1200, 0], [1200, 260], [840, 260]], 12),
    ("R13", "书房", [[840, 260], [1200, 260], [1200, 620], [840, 620]], 13),
    ("R14", "卫生间", [[420, 400], [840, 400], [840, 620], [420, 620]], 14),
    ("R15", "儿童房", [[0, 400], [420, 400], [420, 800], [0, 800]], 15),
    ("R16", "露台", [[420, 620], [1200, 620], [1200, 800], [420, 800]], 16),
]

SECOND_FLOOR_DEVICES = [
    ("light.f2.lounge", "R10", "二层起居灯", "light"),
    ("ac.f2.lounge", "R10", "二层空调", "ac"),
    ("tv.f2.lounge", "R10", "二层电视", "tv"),
    ("presence.f2.lounge", "R10", "起居室人体", "presence"),
    ("thsensor.f2.lounge", "R10", "起居室温湿度", "thsensor"),
    ("light.f2.master", "R11", "主卧吸顶灯", "light"),
    ("ac.f2.master", "R11", "主卧空调", "ac"),
    ("curtain.f2.master", "R11", "主卧窗帘", "curtain"),
    ("thsensor.f2.master", "R11", "主卧温湿度", "thsensor"),
    ("light.f2.closet", "R12", "衣帽间灯", "light"),
    ("presence.f2.closet", "R12", "衣帽间人体", "presence"),
    ("light.f2.study", "R13", "书房灯", "light"),
    ("socket.f2.study", "R13", "书房插座", "socket"),
    ("speaker.f2.study", "R13", "书房音箱", "speaker"),
    ("light.f2.bath", "R14", "二层镜前灯", "light"),
    ("waterheater.f2.bath", "R14", "二层热水器", "waterheater"),
    ("presence.f2.bath", "R14", "二层卫生间人体", "presence"),
    ("light.f2.kids", "R15", "儿童房灯", "light"),
    ("ac.f2.kids", "R15", "儿童房空调", "ac"),
    ("curtain.f2.kids", "R15", "儿童房窗帘", "curtain"),
    ("light.f2.terrace", "R16", "露台灯", "light"),
    ("curtain.f2.terrace", "R16", "露台窗帘", "curtain"),
    ("lux.f2.terrace", "R16", "露台光照", "lux"),
    ("washer.f2.terrace", "R16", "露台洗衣机", "washer"),
]

SECOND_FLOOR_FURNITURE = [
    ("f11", "R10", "sofa", "起居室沙发", 60, 60, 0, None),
    ("f12", "R10", "tv_cabinet", "起居室电视柜", 100, 320, 0, "tv.f2.lounge"),
    ("f13", "R11", "bed_double", "主卧双人床", 480, 80, 0, None),
    ("f14", "R11", "wardrobe", "主卧衣柜", 480, 320, 0, None),
    ("f15", "R12", "wardrobe", "衣帽间衣柜", 880, 80, 0, None),
    ("f16", "R13", "desk", "书房书桌", 900, 320, 0, "speaker.f2.study"),
    ("f17", "R15", "bed_single", "儿童床", 60, 500, 0, None),
    ("f18", "R14", "desk", "卫生间洗手台", 480, 480, 0, None),
    ("f19", "R16", "dining_table", "露台餐桌", 800, 680, 0, None),
    ("f20", "R15", "nightstand", "儿童床头柜", 10, 500, 0, "light.f2.kids"),
]

OPENINGS_F2 = [
    ("d11", "R10", "door", 420, 100, 420, 170, -1),
    ("d12", "R11", "door", 840, 80, 840, 150, -1),
    ("d13", "R10", "door", 120, 400, 190, 400, 1),
    ("d14", "R11", "door", 600, 400, 670, 400, 1),
    ("d15", "R12", "door", 960, 260, 1030, 260, 1),
    ("d16", "R13", "door", 960, 620, 1030, 620, -1),
    ("d17", "R15", "door", 420, 680, 420, 750, 1),
    ("d18", "R10", "door", 0, 100, 0, 170, 1),
    ("w9", "R10", "window", 0, 220, 0, 340, 1),
    ("w10", "R11", "window", 540, 0, 700, 0, 1),
    ("w11", "R12", "window", 960, 0, 1100, 0, 1),
    ("w12", "R13", "window", 1200, 340, 1200, 480, 1),
    ("w13", "R15", "window", 0, 520, 0, 680, 1),
    ("w14", "R16", "window", 700, 800, 900, 800, 1),
    ("w15", "R16", "window", 1200, 680, 1200, 780, 1),
]

# 更贴近常见三居室的模板：满铺 1200×800 画布，房间之间共享墙体，含门窗与家具布置。
# 应用模板只替换房间轮廓/门窗/家具，保留设备与用户数据。
REALISTIC_TEMPLATE = {
    "rooms": [
        {"id": "R1", "name": "玄关", "polygon": [[0, 0], [280, 0], [280, 150], [0, 150]]},
        {"id": "R2", "name": "客厅", "polygon": [[280, 0], [760, 0], [760, 420], [280, 420]]},
        {"id": "R3", "name": "餐厅", "polygon": [[760, 0], [1200, 0], [1200, 240], [760, 240]]},
        {"id": "R4", "name": "厨房", "polygon": [[760, 240], [1200, 240], [1200, 480], [760, 480]]},
        {"id": "R5", "name": "主卧", "polygon": [[0, 150], [280, 150], [280, 470], [0, 470]]},
        {"id": "R6", "name": "次卧", "polygon": [[0, 470], [280, 470], [280, 800], [0, 800]]},
        {"id": "R7", "name": "老人房", "polygon": [[520, 420], [760, 420], [760, 800], [520, 800]]},
        {"id": "R8", "name": "卫生间", "polygon": [[280, 420], [520, 420], [520, 800], [280, 800]]},
        {"id": "R9", "name": "阳台", "polygon": [[760, 480], [1200, 480], [1200, 800], [760, 800]]},
    ],
    "openings": [
        ("d1", "R1", "door", 0, 50, 0, 120, 1),
        ("d2", "R1", "door", 280, 50, 280, 120, -1),
        ("d3", "R5", "door", 90, 150, 160, 150, 1),
        ("d4", "R2", "door", 760, 80, 760, 150, -1),
        ("d5", "R3", "door", 900, 240, 970, 240, 1),
        ("d6", "R2", "door", 340, 420, 410, 420, 1),
        ("d7", "R2", "door", 600, 420, 670, 420, 1),
        ("d8", "R6", "door", 90, 470, 160, 470, 1),
        ("d9", "R7", "door", 760, 560, 760, 630, -1),
        ("d10", "R9", "door", 900, 480, 970, 480, -1),
        ("w1", "R2", "window", 420, 0, 620, 0, 1),
        ("w2", "R5", "window", 0, 230, 0, 360, 1),
        ("w3", "R6", "window", 0, 600, 0, 720, 1),
        ("w4", "R3", "window", 900, 0, 1100, 0, 1),
        ("w5", "R4", "window", 1200, 300, 1200, 420, 1),
        ("w6", "R7", "window", 580, 800, 700, 800, 1),
        ("w7", "R9", "window", 900, 800, 1100, 800, 1),
        ("w8", "R9", "window", 1200, 580, 1200, 720, 1),
    ],
    "furniture": [
        ("f1", "R2", "sofa", "客厅沙发", 360, 60, 0, None),
        ("f2", "R2", "tv_cabinet", "电视柜", 420, 350, 0, "tv.living"),
        ("f3", "R5", "bed_double", "主卧双人床", 40, 180, 0, None),
        ("f4", "R5", "wardrobe", "主卧衣柜", 50, 400, 0, None),
        ("f5", "R5", "nightstand", "主卧床头柜", 10, 180, 0, "light.master"),
        ("f6", "R6", "bed_single", "次卧床", 60, 520, 0, None),
        ("f7", "R7", "bed_single", "老人床", 570, 520, 0, "light.elder"),
        ("f8", "R3", "dining_table", "餐桌", 880, 60, 0, None),
        ("f9", "R4", "desk", "厨房操作台", 800, 320, 0, "ricecooker.kitchen"),
        ("f10", "R8", "desk", "洗手台", 320, 500, 0, None),
    ],
}


def walls_from_polygon(polygon: list[list[float]]) -> list[list[float]]:
    """按房间多边形的闭合边生成墙段，每段为 [x1, y1, x2, y2]（cm）。"""
    return [[a[0], a[1], b[0], b[1]] for a, b in zip(polygon, polygon[1:] + polygon[:1])]
