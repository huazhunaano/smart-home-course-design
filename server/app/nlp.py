# -*- coding: utf-8 -*-
"""自然语言控制（E3）：中文关键词解析 + 可选大模型解析，统一做白名单与危险操作确认。

规则解析支持：中文数字、相对调节、多房间/多设备名、复合指令逐句解析、
未指明房间/设备时沿用上一句上下文；大模型输出做结构校验与白名单校验，
任一步失败自动回退关键词解析，保证离线可用。
"""
from __future__ import annotations

import json
import os
import re
import urllib.request

from . import catalog
from .drivers import validate_value

MAX_TEXT_LEN = 200

TYPE_KEYWORDS: list[tuple[str, str]] = [
    ("空气净化器", "purifier"), ("温湿度传感器", "thsensor"), ("扫地机器人", "robot"),
    ("扫地机", "robot"), ("热水器", "waterheater"), ("吸顶灯", "light"),
    ("床头灯", "light"), ("镜前灯", "light"), ("露台灯", "light"), ("夜灯", "light"),
    ("吊灯", "light"), ("灯光", "light"), ("照明", "light"), ("灯", "light"),
    ("空调", "ac"), ("冷气", "ac"), ("暖气", "ac"), ("电视", "tv"), ("门锁", "lock"),
    ("锁", "lock"), ("净化器", "purifier"), ("音箱", "speaker"), ("音响", "speaker"),
    ("油烟机", "hood"), ("洗碗机", "dishwasher"), ("电饭煲", "ricecooker"),
    ("冰箱", "fridge"), ("洗衣机", "washer"), ("插座", "socket"), ("机器人", "robot"),
]

MODE_MAP = [
    ("制冷", "mode", "cool"), ("制热", "mode", "heat"), ("加热", "mode", "heat"),
    ("送风", "mode", "fan"), ("除湿", "mode", "dry"), ("自动", "mode", "auto"),
]
FAN_MAP = [("低风", "low"), ("低档", "low"), ("中风", "mid"), ("中档", "mid"),
           ("高风", "high"), ("高档", "high")]

# 非空调设备的模式关键词（按设备类型区分同名模式值）
TYPE_MODE_WORDS: dict[str, list[tuple[str, str]]] = {
    "purifier": [("自动", "auto"), ("睡眠", "sleep"), ("静音", "sleep"), ("高档", "high"), ("高速", "high")],
    "robot": [("清扫", "clean"), ("扫地", "clean"), ("回充", "dock"), ("充电", "dock")],
    "dishwasher": [("快洗", "quick"), ("标准", "standard"), ("节能", "eco"), ("经济", "eco")],
    "ricecooker": [("煮饭", "cook"), ("煲汤", "soup"), ("保温", "keepwarm")],
    "washer": [("标准", "standard"), ("快洗", "quick"), ("速洗", "quick"), ("脱水", "spin")],
}

FLOOR_WORDS = {"F1": ("一层", "1层", "一楼"), "F2": ("二层", "2层", "二楼")}
SENSOR_TYPES = {"thsensor", "presence", "lux", "smoke"}

OFF_RE = re.compile(
    r"(关闭|关掉|关上|关一下|关灯|熄灭|熄灯|断电)|关(?:了|掉)?(?=$|[，。；,;.!！?？])")
ON_RE = re.compile(
    r"(打开|开启|启动|通电|开一下|开灯|"
    r"开(?:一下)?(?=[^，。；,;!?！？]{0,4}"
    r"(?:灯|空调|电视|热水器|净化器|洗衣机|冰箱|洗碗机|电饭煲|油烟机|插座|音箱|门锁)))")

CLAUSE_SPLIT_RE = re.compile(
    r"[,，;；。!！?？\n]+|(?:然后|接着|并且|同时|另外|再把)"
    r"|并(?=把|将|打开|关闭|关掉|解锁|上锁|启动|停止|调|设|切|开|关)"
    r"|再(?=把|将|打开|关闭|关掉|解锁|上锁|启动|停止|调|设|切|开|关)")

_CN_DIGITS = {"零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4,
              "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
_CN_UNITS = {"十": 10, "百": 100, "千": 1000}
_CN_NUM = r"[零一二两三四五六七八九十百千]+"
_NUM_PREFIX = r"(?:亮度|温度|音量|色温|目标温度|空调|热水器)"


def cn_to_int(text: str) -> int | None:
    """把常见中文整数（如 二十六、六十、一百二十）转成 int；非法返回 None。"""
    if not text:
        return None
    total = section = number = 0
    for ch in text:
        if ch in _CN_DIGITS:
            number = _CN_DIGITS[ch]
        elif ch in _CN_UNITS:
            unit = _CN_UNITS[ch]
            if number == 0:
                number = 1
            section += number * unit
            number = 0
        else:
            return None
    return total + section + number


def normalize_text(text: str) -> str:
    """统一全角数字/百分号，并把数值语境中的中文数字转为阿拉伯数字。"""
    t = text.translate(str.maketrans("０１２３４５６７８９％", "0123456789%"))

    def repl_num(m: re.Match) -> str:
        head, raw = m.group(1), m.group(2)
        value = cn_to_int(raw)
        return f"{head}{value}" if value is not None else m.group(0)

    t = re.sub(rf"({_NUM_PREFIX}(?:调到|设为|设置成?|调成|改成|到)?\s*)({_CN_NUM})",
               repl_num, t)
    t = re.sub(rf"((?:调到|设为|设置成?|调成|改成|开成)\s*)({_CN_NUM})", repl_num, t)
    t = re.sub(rf"({_CN_NUM})(?=\s*(?:度|℃|°C|%|lx))",
               lambda m: str(cn_to_int(m.group(1))) if cn_to_int(m.group(1)) is not None
               else m.group(0), t)
    return t


def _pick_rooms(repo, text: str) -> tuple[list[dict], str | None]:
    """按文本匹配房间；同名房间需说明楼层，可一次匹配多个房间。"""
    rooms = repo.list_rooms()
    floors = {f["id"]: f["name"] for f in repo.list_floors()}
    floor_hint = None
    for fid, words in FLOOR_WORDS.items():
        if any(w in text for w in words):
            floor_hint = fid
            break
    matches = [r for r in rooms if r["name"] in text]
    if floor_hint:
        matches = [r for r in matches if (r.get("floorId") or "F1") == floor_hint]
    if not matches:
        for r in rooms:
            fname = floors.get(r.get("floorId") or "F1", "")
            if fname and (f"{fname}{r['name']}" in text or f"{fname}的{r['name']}" in text):
                matches.append(r)
    seen: set[str] = set()
    out: list[dict] = []
    for r in matches:
        if r["id"] not in seen:
            seen.add(r["id"])
            out.append(r)
    if len(out) > 1 and len({r["name"] for r in out}) < len(out):
        names = "、".join(dict.fromkeys(
            f"{floors.get(r.get('floorId') or 'F1', '')}{r['name']}" for r in out))
        return [], f"找到多个同名房间：{names}，请说明楼层"
    return out, None


def _pick_type(text: str) -> str | None:
    for word, typ in TYPE_KEYWORDS:
        if word in text:
            return typ
    return None


def _named_devices(devices: list[dict], text: str) -> list[dict]:
    compact = re.sub(r"\s+", "", text)
    return [d for d in devices if d["name"].replace(" ", "") in compact]


def _clamp(value: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, value))


def _extract_actions(text: str, device_type: str, caps: list[str],
                     state: dict | None = None) -> list[dict]:
    actions: list[dict] = []
    state = state or {}
    has = lambda cap: cap in caps
    off = bool(OFF_RE.search(text))
    on = bool(ON_RE.search(text))

    if device_type == "lock" and has("lockState"):
        if any(w in text for w in ("解锁", "开锁", "打开")):
            return [{"capability": "lockState", "value": "unlocked"}]
        if any(w in text for w in ("上锁", "锁门", "锁上", "关闭", "关锁")):
            return [{"capability": "lockState", "value": "locked"}]
        return []

    # 温度类：空调 / 热水器（相对调温优先，其次绝对温度）；冰箱单独处理
    if has("targetTemp"):
        lo, hi = (35, 60) if device_type == "waterheater" else (16, 30)
        rel_up = re.search(r"(?:调高|升高|提高|上调|加)\s*(\d+(?:\.\d+)?)\s*(?:度|℃|°C)?", text)
        rel_down = re.search(r"(?:调低|降低|下调|减少|减)\s*(\d+(?:\.\d+)?)\s*(?:度|℃|°C)?", text)
        if rel_up or rel_down:
            current = float(state.get("targetTemp", 26 if device_type == "ac" else 45))
            delta = float((rel_up or rel_down).group(1))
            if rel_down:
                delta = -delta
            value = int(round(_clamp(current + delta, lo, hi)))
            actions.append({"capability": "targetTemp", "value": value})
            if device_type == "ac" and not off:
                actions.append({"capability": "power", "value": True})
        else:
            m = re.search(r"(?:调到|设为|设置成?|调成|改成|温度到?)\s*(-?\d+(?:\.\d+)?)\s*(?:度|℃|°C)?", text)
            if not m:
                m = re.search(r"(-?\d+(?:\.\d+)?)\s*(?:度|℃|°C)", text)
            if m:
                value = int(round(float(m.group(1))))
                actions.append({"capability": "targetTemp", "value": value})
                if device_type == "ac" and not off:
                    actions.append({"capability": "power", "value": True})

    if device_type == "fridge":
        m = re.search(r"冷藏(?:室)?(?:调到|设为|到)?\s*(-?\d+)\s*(?:度|℃)?", text)
        if m and has("fridgeTemp"):
            actions.append({"capability": "fridgeTemp", "value": int(m.group(1))})
        m = re.search(r"冷冻(?:室)?(?:调到|设为|到)?\s*(-?\d+)\s*(?:度|℃)?", text)
        if m and has("freezerTemp"):
            actions.append({"capability": "freezerTemp", "value": int(m.group(1))})
        if not any(a["capability"] in ("fridgeTemp", "freezerTemp") for a in actions):
            m = re.search(r"(?:调到|设为|设置成?|调成|改成)\s*(-?\d+)\s*(?:度|℃)?", text)
            if m and has("fridgeTemp"):
                actions.append({"capability": "fridgeTemp", "value": int(m.group(1))})

    # 灯：色温 / 亮度（相对/绝对）/ 开关
    if device_type == "light":
        if "色温" in text and has("colorTemp"):
            m = re.search(r"色温(?:调到|设为|设置成?|调成|到)?\s*(\d{3,5})\s*[kK]?", text)
            if m:
                actions.append({"capability": "colorTemp", "value": int(m.group(1))})
            elif any(w in text for w in ("暖光", "暖色")):
                actions.append({"capability": "colorTemp", "value": 3000})
            elif any(w in text for w in ("冷光", "冷色")):
                actions.append({"capability": "colorTemp", "value": 5500})
        elif any(w in text for w in ("暖光", "暖色")) and has("colorTemp"):
            actions.append({"capability": "colorTemp", "value": 3000})
        elif any(w in text for w in ("冷光", "冷色")) and has("colorTemp"):
            actions.append({"capability": "colorTemp", "value": 5500})

        if has("brightness") and not any(a["capability"] == "brightness" for a in actions):
            delta: float | None = None
            m = re.search(r"(?:调高|提高|增加|调亮)\s*(\d+)\s*%?", text)
            if m:
                delta = float(m.group(1))
            elif re.search(r"(?:调亮|亮)(?:一点|一些|点)", text):
                delta = 10.0
            else:
                m = re.search(r"(?:调低|降低|减少|调暗)\s*(\d+)\s*%?", text)
                if m:
                    delta = -float(m.group(1))
                elif re.search(r"(?:调暗|暗)(?:一点|一些|点)", text):
                    delta = -10.0
            if delta is not None:
                base = float(state.get("brightness") or 0)
                if state.get("power") is not True:
                    base = 30.0 if delta > 0 else 0.0
                value = int(round(_clamp(base + delta, 0, 100)))
                actions.append({"capability": "brightness", "value": value})
                if delta > 0 and not off:
                    actions.append({"capability": "power", "value": True})
            else:
                m = re.search(r"亮度\s*(?:调到|设为|设置成?|调成|到)?\s*(\d{1,3})(?!\d|\s*(?:度|℃))", text)
                if not m:
                    m = re.search(r"(\d{1,3})\s*%", text)
                if not m and "色温" not in text:
                    m = re.search(r"灯[^，。；,;]{0,6}(?:调到|设为|设置成?|调成)\s*(\d{1,3})"
                                  r"(?!\d|\s*(?:度|℃))", text)
                if m:
                    actions.append({"capability": "brightness", "value": int(m.group(1))})
                    if not off:
                        actions.append({"capability": "power", "value": True})

        if not actions:
            if off:
                actions.append({"capability": "power", "value": False})
            elif on:
                actions.append({"capability": "power", "value": True})
        elif not off and has("power") and not any(a["capability"] == "power" for a in actions):
            actions.append({"capability": "power", "value": True})
        return actions

    # 空调 / 通用风扇：模式、风速、开关
    fan_auto = bool(re.search(r"(?:风速|风)[^，。；,;]{0,4}自动|自动风", text)) and has("fanSpeed")
    if device_type == "ac":
        for word, cap, value in MODE_MAP:
            if word == "自动" and fan_auto:
                continue
            if word in text and cap in caps and not any(a["capability"] == "mode" for a in actions):
                actions.append({"capability": "mode", "value": value})
        if has("fanSpeed") and not any(a["capability"] == "fanSpeed" for a in actions):
            m = re.search(r"风速[^，。；,;]{0,4}(高|中|低)", text) or re.search(r"(高|中|低)\s*风", text)
            if fan_auto:
                actions.append({"capability": "fanSpeed", "value": "auto"})
            elif m:
                actions.append({"capability": "fanSpeed",
                                "value": {"高": "high", "中": "mid", "低": "low"}[m.group(1)]})
            else:
                for word, value in FAN_MAP:
                    if word in text:
                        actions.append({"capability": "fanSpeed", "value": value})
                        break
        if off:
            return [{"capability": "power", "value": False}] + [
                a for a in actions if a["capability"] != "power"]
        if on or (actions and has("power")):
            if has("power") and not any(a["capability"] == "power" for a in actions):
                actions.append({"capability": "power", "value": True})
        return actions

    # 音量
    if has("volume"):
        m = re.search(r"音量\s*(?:调到|设为|设置成?|到)?\s*(\d{1,3})(?!\d)", text)
        if not m:
            m = re.search(r"(\d{1,3})\s*%", text)
        if m:
            rel = re.search(r"音量\s*(?:调高|提高|增加|调低|降低|减少)\s*(\d+)\s*%?", text)
            if rel:
                delta = float(rel.group(1))
                if any(w in text for w in ("调低", "降低", "减少")):
                    delta = -delta
                cur = float(state.get("volume") or 0)
                actions.append({"capability": "volume",
                                "value": int(round(_clamp(cur + delta, 0, 100)))})
            else:
                actions.append({"capability": "volume", "value": int(m.group(1))})
        elif re.search(r"(?:音量)?(?:调高|调低|提高|降低)\s*(\d+)", text) and "音量" in text:
            rel = re.search(r"(?:调高|提高|增加|调低|降低|减少)\s*(\d+)", text)
            delta = float(rel.group(1)) if rel else 0.0
            if any(w in text for w in ("调低", "降低", "减少")):
                delta = -delta
            cur = float(state.get("volume") or 0)
            actions.append({"capability": "volume",
                            "value": int(round(_clamp(cur + delta, 0, 100)))})
        if off:
            actions.append({"capability": "power", "value": False})
        elif on and not any(a["capability"] == "power" for a in actions):
            actions.append({"capability": "power", "value": True})
        if actions:
            return actions

    # 其他带风速设备（如油烟机）
    if has("fanSpeed") and not any(a["capability"] == "fanSpeed" for a in actions):
        m = re.search(r"风速[^，。；,;]{0,4}(高|中|低)", text) or re.search(r"(高|中|低)\s*风", text)
        if fan_auto:
            actions.append({"capability": "fanSpeed", "value": "auto"})
        elif m:
            actions.append({"capability": "fanSpeed",
                            "value": {"高": "high", "中": "mid", "低": "low"}[m.group(1)]})
        else:
            for word, value in FAN_MAP:
                if word in text:
                    actions.append({"capability": "fanSpeed", "value": value})
                    break

    # 通用模式：优先按设备类型取词，再回退到温控模式词
    if has("mode") and not any(a["capability"] == "mode" for a in actions):
        for word, value in TYPE_MODE_WORDS.get(device_type, []):
            if word in text:
                actions.append({"capability": "mode", "value": value})
                break
        if not any(a["capability"] == "mode" for a in actions):
            for word, cap, value in MODE_MAP:
                if word != "自动" and word in text:
                    actions.append({"capability": cap, "value": value})
                    break

    if has("power"):
        if off:
            actions.append({"capability": "power", "value": False})
        elif on:
            actions.append({"capability": "power", "value": True})
        elif actions and not any(a["capability"] == "power" for a in actions):
            actions.append({"capability": "power", "value": True})
    return actions


def _llm_intent(repo, text: str) -> dict | None:
    """可选大模型解析入口；未配置环境变量、调用失败或输出结构非法时返回 None，走规则降级。"""
    url = os.environ.get("SMART_HOME_LLM_URL")
    key = os.environ.get("SMART_HOME_LLM_API_KEY")
    if not url or not key:
        return None
    model = os.environ.get("SMART_HOME_LLM_MODEL", "gpt-4o-mini")
    rooms = [{"id": r["id"], "name": r["name"], "floorId": r.get("floorId")} for r in repo.list_rooms()]
    devices = [{"id": d["id"], "name": d["name"], "type": d["type"], "roomId": d["roomId"],
                "capabilities": d["capabilities"]} for d in repo.list_devices()]
    prompt = (
        "你是智能家居意图解析器。只输出 JSON："
        '{"roomId":"房间 id 或 null","deviceType":"类型或 null","deviceName":"设备名或 null",'
        '"actions":[{"capability":"能力","value":值}]}。\n'
        "roomId 必须取自下方房间列表的 id；无法确定时填 null。\n"
        f"房间：{json.dumps(rooms, ensure_ascii=False)}\n"
        f"设备：{json.dumps(devices, ensure_ascii=False)}\n用户：{text}"
    )
    payload = json.dumps({
        "model": model, "temperature": 0,
        "messages": [{"role": "user", "content": prompt}],
    }).encode("utf-8")
    try:
        req = urllib.request.Request(
            url, data=payload, method="POST",
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"})
        with urllib.request.urlopen(req, timeout=6) as resp:
            data = json.load(resp)
        content = data["choices"][0]["message"]["content"]
        if not isinstance(content, str):
            return None
        m = re.search(r"\{[\s\S]*\}", content)
        if not m:
            return None
        parsed = json.loads(m.group(0))
        if not isinstance(parsed, dict):
            return None
        raw_actions = parsed.get("actions")
        actions: list[dict] = []
        if raw_actions is not None:
            if not isinstance(raw_actions, list):
                return None
            for action in raw_actions:
                if not isinstance(action, dict):
                    return None
                cap = action.get("capability")
                if not isinstance(cap, str) or not cap:
                    return None
                actions.append({"capability": cap, "value": action.get("value")})
        room_ref = parsed.get("roomId") if parsed.get("roomId") is not None else parsed.get("room")
        return {
            "roomRef": room_ref if isinstance(room_ref, str) and room_ref.strip() else None,
            "deviceName": parsed.get("deviceName") if isinstance(parsed.get("deviceName"), str) else None,
            "deviceType": parsed.get("deviceType") if isinstance(parsed.get("deviceType"), str) else None,
            "actions": actions,
        }
    except Exception:
        return None


def _resolve_llm_room(repo, room_ref: str | None) -> dict | None:
    if not room_ref:
        return None
    rooms = repo.list_rooms()
    ref = room_ref.strip()
    by_id = next((r for r in rooms if r["id"] == ref), None)
    if by_id is not None:
        return by_id
    by_name = [r for r in rooms if r["name"] == ref]
    return by_name[0] if len(by_name) == 1 else None


def _failure(reply: str, intent: dict | None = None) -> dict:
    return {"ok": False, "reply": reply, "intent": intent,
            "commands": [], "needsConfirm": False}


def _parse_clause(repo, clause: str, *, allow_llm: bool,
                  fallback_rooms: list[dict] | None = None,
                  fallback_devices: list[dict] | None = None) -> dict:
    rooms, room_error = _pick_rooms(repo, clause)
    if room_error:
        return _failure(room_error)
    devices = repo.list_devices()
    named = _named_devices(devices, clause)
    device_type = _pick_type(clause)

    llm = _llm_intent(repo, clause) if allow_llm else None
    if llm:
        llm_room = _resolve_llm_room(repo, llm.get("roomRef"))
        if llm.get("roomRef") and llm_room is None:
            # 大模型给出的房间无法对应到现有房间时整体弃用，避免把指令误作用到全屋设备
            llm = None
        else:
            if not rooms and llm_room is not None:
                rooms = [llm_room]
            if not device_type and llm.get("deviceType"):
                device_type = llm["deviceType"]
            if not named and llm.get("deviceName"):
                named = [d for d in devices if d["name"] == llm["deviceName"]]

    inherited = False
    if not rooms and fallback_rooms:
        rooms = list(fallback_rooms)
        inherited = True

    candidates: list[dict] = []
    if named:
        candidates = named
        if rooms:
            room_ids = {r["id"] for r in rooms}
            candidates = [d for d in candidates if d["roomId"] in room_ids]
    elif device_type:
        candidates = [d for d in devices if d["type"] == device_type]
        if rooms:
            room_ids = {r["id"] for r in rooms}
            candidates = [d for d in candidates if d["roomId"] in room_ids]

    # 本句未指明设备（如“风速调成自动”），沿用上一句作用于的设备
    if not candidates and not device_type and not named and fallback_devices:
        candidates = list(fallback_devices)
        if not rooms and fallback_rooms:
            rooms = list(fallback_rooms)
        elif rooms and not inherited:
            room_ids = {r["id"] for r in rooms}
            scoped = [d for d in candidates if d["roomId"] in room_ids]
            candidates = scoped or candidates
        inherited = True

    if not candidates:
        # 大模型解析落空时退回规则解析再试一次
        if llm:
            retry = _parse_clause(repo, clause, allow_llm=False,
                                  fallback_rooms=fallback_rooms, fallback_devices=fallback_devices)
            if retry.get("ok"):
                return retry
        what = "、".join(r["name"] for r in rooms) if rooms else "家里"
        if device_type:
            label = catalog.TYPE_NAMES.get(device_type, device_type)
            return _failure(f"没有找到{what}的{label}，请换一种说法。",
                            {"roomIds": [r["id"] for r in rooms], "deviceType": device_type})
        return _failure(f"没有找到{what}对应的可控设备，请换一种说法。",
                        {"roomIds": [r["id"] for r in rooms], "deviceType": None})

    llm_actions = llm.get("actions") if llm and llm.get("actions") else None
    commands: list[dict] = []
    for device in candidates:
        actions = llm_actions if llm_actions else _extract_actions(
            clause, device["type"], device["capabilities"], device.get("state") or {})
        for action in actions:
            cap, value = action.get("capability"), action.get("value")
            ok, code, detail = validate_value(device["type"], cap, value)
            if not ok:
                if llm_actions:
                    # 大模型给出非法能力/取值时不直接失败，回退关键词解析
                    fallback = _parse_clause(repo, clause, allow_llm=False,
                                             fallback_rooms=fallback_rooms,
                                             fallback_devices=fallback_devices)
                    if fallback.get("ok"):
                        return fallback
                return _failure(
                    f"指令不合法：{device['name']} 不支持 {cap}={value}（{detail or code}）",
                    {"roomIds": [r["id"] for r in rooms], "deviceType": device["type"],
                     "actions": actions})
            commands.append({"deviceId": device["id"], "deviceName": device["name"],
                             "roomId": device["roomId"], "type": device["type"],
                             "capability": cap, "value": value})

    if not commands:
        if candidates and all(not d["capabilities"] for d in candidates):
            label = catalog.TYPE_NAMES.get(candidates[0]["type"], candidates[0]["type"])
            return _failure(f"「{label}」只上报数据，不支持开关或调节。",
                            {"roomIds": [r["id"] for r in rooms], "deviceType": device_type})
        return _failure(
            "没有理解具体要做什么，可以说“打开客厅灯”“把客厅空调调到 26 度”“把客厅灯亮度调到 60%”。",
            {"roomIds": [r["id"] for r in rooms], "deviceType": device_type})

    dedup: dict[tuple, dict] = {}
    for cmd in commands:
        dedup[(cmd["deviceId"], cmd["capability"])] = cmd
    commands = list(dedup.values())

    needs_confirm = any(
        (c["type"] == "lock" and c["capability"] == "lockState" and c["value"] == "unlocked")
        or (c["type"] == "fridge" and c["capability"] == "power" and c["value"] is False)
        for c in commands)
    room_ids = [r["id"] for r in rooms]
    intent = {
        "roomId": room_ids[0] if len(room_ids) == 1 else None,
        "roomIds": room_ids,
        "roomName": "、".join(r["name"] for r in rooms) if rooms else None,
        "deviceType": device_type or (commands[0]["type"] if commands else None),
        "actions": [{"capability": c["capability"], "value": c["value"]} for c in commands],
    }
    parser = "llm" if llm_actions else "keyword"
    reply = _compose_reply(commands, needs_confirm)
    return {"ok": True, "reply": reply, "intent": intent, "commands": commands,
            "needsConfirm": needs_confirm, "parser": parser,
            "_context": {"rooms": rooms, "devices": candidates}}


def _compose_reply(commands: list[dict], needs_confirm: bool) -> str:
    device_names = "、".join(dict.fromkeys(c["deviceName"] for c in commands))
    action_parts = "，".join(dict.fromkeys(
        f"{c['capability']}={c['value']}" for c in commands))
    if needs_confirm:
        return f"即将对「{device_names}」执行危险操作（{action_parts}），请确认后执行。"
    return f"已理解：{device_names}（{action_parts}）"


def parse_command(repo, text: str) -> dict:
    raw = (text or "").strip()
    if not raw:
        return {**_failure("请输入一句控制指令，例如“把客厅空调调到 26 度”。"), "parser": None}
    if len(raw) > MAX_TEXT_LEN:
        return {**_failure(f"指令过长，请控制在 {MAX_TEXT_LEN} 字以内。"), "parser": None}

    normalized = normalize_text(raw)
    clauses = [c.strip() for c in CLAUSE_SPLIT_RE.split(normalized) if c and c.strip()]
    if not clauses:
        return {**_failure("请输入一句控制指令，例如“把客厅空调调到 26 度”。"), "parser": None}

    if len(clauses) == 1:
        result = _parse_clause(repo, clauses[0], allow_llm=True)
        result.pop("_context", None)
        result.setdefault("parser", "keyword")
        return result

    all_commands: list[dict] = []
    intents: list[dict] = []
    parsers: set[str] = set()
    prev_rooms: list[dict] = []
    prev_devices: list[dict] = []
    for idx, clause in enumerate(clauses, start=1):
        parsed = _parse_clause(repo, clause, allow_llm=False,
                               fallback_rooms=prev_rooms, fallback_devices=prev_devices)
        if not parsed.get("ok"):
            reply = parsed["reply"]
            return _failure(f"第 {idx} 句「{clause}」：{reply}")
        context = parsed.pop("_context", {}) or {}
        if context.get("rooms"):
            prev_rooms = context["rooms"]
        if context.get("devices"):
            prev_devices = context["devices"]
        all_commands.extend(parsed["commands"])
        intents.append(parsed["intent"])
        parsers.add(parsed.get("parser") or "keyword")

    dedup: dict[tuple, dict] = {}
    for cmd in all_commands:
        dedup[(cmd["deviceId"], cmd["capability"])] = cmd
    commands = list(dedup.values())
    needs_confirm = any(
        (c["type"] == "lock" and c["capability"] == "lockState" and c["value"] == "unlocked")
        or (c["type"] == "fridge" and c["capability"] == "power" and c["value"] is False)
        for c in commands)
    return {
        "ok": True,
        "reply": _compose_reply(commands, needs_confirm),
        "intent": {"clauses": intents,
                   "actions": [{"capability": c["capability"], "value": c["value"]}
                               for c in commands]},
        "commands": commands,
        "needsConfirm": needs_confirm,
        "parser": "llm" if "llm" in parsers else "keyword",
    }
