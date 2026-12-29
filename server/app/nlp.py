# -*- coding: utf-8 -*-
"""自然语言控制（E3）：中文关键词解析 + 可选大模型解析，统一做白名单与危险操作确认。"""
from __future__ import annotations

import json
import os
import re
import urllib.request

from .drivers import validate_value

TYPE_KEYWORDS: list[tuple[str, str]] = [
    ("空气净化器", "purifier"), ("温湿度传感器", "thsensor"), ("扫地机器人", "robot"),
    ("扫地机", "robot"), ("热水器", "waterheater"), ("吸顶灯", "light"),
    ("床头灯", "light"), ("镜前灯", "light"), ("露台灯", "light"), ("夜灯", "light"),
    ("吊灯", "light"), ("灯光", "light"), ("照明", "light"), ("灯", "light"),
    ("空调", "ac"), ("窗帘", "curtain"), ("电视", "tv"), ("门锁", "lock"),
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

FLOOR_WORDS = {"F1": ("一层", "1层", "一楼"), "F2": ("二层", "2层", "二楼")}


def _pick_room(repo, text: str) -> tuple[dict | None, str | None]:
    rooms = repo.list_rooms()
    floors = {f["id"]: f["name"] for f in repo.list_floors()}
    present = [w for words in FLOOR_WORDS.values() for w in words if w in text]
    floor_hint = None
    for fid, words in FLOOR_WORDS.items():
        if any(w in text for w in words):
            floor_hint = fid
            break
    matches = [r for r in rooms if r["name"] in text]
    if floor_hint:
        matches = [r for r in matches if (r.get("floorId") or "F1") == floor_hint]
    if not matches:
        # 支持“二层主卧”这类楼层+房间组合
        for r in rooms:
            fname = floors.get(r.get("floorId") or "F1", "")
            if f"{fname}{r['name']}" in text or f"{fname}的{r['name']}" in text:
                matches.append(r)
    if not matches:
        return None, None
    if len(matches) > 1:
        names = "、".join(f"{floors.get(r.get('floorId') or 'F1', '')}{r['name']}" for r in matches)
        return None, f"找到多个同名房间：{names}，请说明楼层"
    return matches[0], None


def _pick_type(text: str) -> str | None:
    for word, typ in TYPE_KEYWORDS:
        if word in text:
            return typ
    return None


def _extract_actions(text: str, device_type: str, caps: list[str]) -> list[dict]:
    actions: list[dict] = []
    has = lambda cap: cap in caps
    off = any(w in text for w in ("关闭", "关掉", "关上", "关一下", "断电"))
    on = any(w in text for w in ("打开", "开启", "开一下", "启动", "通电"))

    if device_type == "lock" and has("lockState"):
        if any(w in text for w in ("解锁", "开锁", "打开")):
            return [{"capability": "lockState", "value": "unlocked"}]
        if any(w in text for w in ("上锁", "锁门", "锁上", "关闭", "关锁")):
            return [{"capability": "lockState", "value": "locked"}]
        return []

    if device_type == "curtain" and has("position"):
        m = re.search(r"(?:开到|调到|设为|拉到)\s*(\d{1,3})\s*%?", text)
        if m:
            return [{"capability": "position", "value": max(0, min(100, int(m.group(1))))}]
        if any(w in text for w in ("拉开", "打开", "开启", "开")):
            return [{"capability": "position", "value": 100}]
        if any(w in text for w in ("拉上", "关闭", "合上", "关上", "关")):
            return [{"capability": "position", "value": 0}]
        return []

    # 温度类：空调 / 热水器 / 冰箱
    if has("targetTemp"):
        m = re.search(r"(?:调到|设为|设置成?|调成|改成|温度到?)\s*(-?\d+(?:\.\d+)?)\s*(?:度|℃|°C)?", text)
        if not m:
            m = re.search(r"(-?\d+(?:\.\d+)?)\s*(?:度|℃|°C)", text)
        if m:
            value = int(round(float(m.group(1))))
            if device_type == "ac":
                actions.append({"capability": "targetTemp", "value": value})
                if not off:
                    actions.append({"capability": "power", "value": True})
            else:
                actions.append({"capability": "targetTemp", "value": value})

    if device_type == "fridge":
        m = re.search(r"冷藏(?:室)?(?:调到|设为|到)?\s*(-?\d+)\s*(?:度|℃)?", text)
        if m and has("fridgeTemp"):
            actions.append({"capability": "fridgeTemp", "value": int(m.group(1))})
        m = re.search(r"冷冻(?:室)?(?:调到|设为|到)?\s*(-?\d+)\s*(?:度|℃)?", text)
        if m and has("freezerTemp"):
            actions.append({"capability": "freezerTemp", "value": int(m.group(1))})

    # 灯：亮度 / 色温 / 开关
    if device_type == "light":
        m = re.search(r"(?:亮度|调亮到|调到|设为)?\s*(\d{1,3})\s*%", text)
        if m and has("brightness"):
            actions.append({"capability": "brightness", "value": max(0, min(100, int(m.group(1))))})
            if not off:
                actions.append({"capability": "power", "value": True})
        m = re.search(r"(?:亮度|调亮到|调到|设为)\s*(\d{1,3})(?!\s*%|度|℃)", text)
        if m and has("brightness") and not any(a["capability"] == "brightness" for a in actions):
            actions.append({"capability": "brightness", "value": max(0, min(100, int(m.group(1))))})
        m = re.search(r"色温(?:调到|设为|到)?\s*(\d{3,4})\s*[kK]?", text)
        if m and has("colorTemp"):
            actions.append({"capability": "colorTemp", "value": max(2700, min(6500, int(m.group(1))))})
        if any(w in text for w in ("暖光", "暖色")) and has("colorTemp"):
            actions.append({"capability": "colorTemp", "value": 3000})
        if any(w in text for w in ("冷光", "冷色")) and has("colorTemp"):
            actions.append({"capability": "colorTemp", "value": 5500})
        if not actions:
            if off:
                actions.append({"capability": "power", "value": False})
            elif on or "开灯" in text:
                actions.append({"capability": "power", "value": True})
        return actions

    # 空调模式 / 风速
    if device_type == "ac":
        for word, cap, value in MODE_MAP:
            if word in text and cap in caps and not any(a["capability"] == "mode" for a in actions):
                actions.append({"capability": "mode", "value": value})
        for word, value in FAN_MAP:
            if word in text and has("fanSpeed") and not any(a["capability"] == "fanSpeed" for a in actions):
                actions.append({"capability": "fanSpeed", "value": value})
            elif word == "自动" and "风" in text and has("fanSpeed") \
                    and not any(a["capability"] == "fanSpeed" for a in actions):
                actions.append({"capability": "fanSpeed", "value": "auto"})
        if off:
            return [{"capability": "power", "value": False}] + [
                a for a in actions if a["capability"] != "power"]
        if on:
            actions.append({"capability": "power", "value": True})
        return actions

    # 音量
    if has("volume"):
        m = re.search(r"音量(?:调到|设为|到)?\s*(\d{1,3})", text)
        if m:
            actions.append({"capability": "volume", "value": max(0, min(100, int(m.group(1))))})
        if off:
            actions.append({"capability": "power", "value": False})
        elif on and not any(a["capability"] == "power" for a in actions):
            actions.append({"capability": "power", "value": True})
        if actions:
            return actions

    # 通用开关与模式
    if has("power"):
        if off:
            actions.append({"capability": "power", "value": False})
        elif on:
            actions.append({"capability": "power", "value": True})
    if has("mode") and not any(a["capability"] == "mode" for a in actions):
        for word, cap, value in MODE_MAP:
            if word in text and word != "自动":
                actions.append({"capability": cap, "value": value})
                break
    return actions


def _llm_intent(repo, text: str) -> dict | None:
    """可选大模型解析入口；未配置环境变量或调用失败时返回 None，走规则降级。"""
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
        '{"room":"房间名或null","deviceType":"类型或null","deviceName":"设备名或null",'
        '"actions":[{"capability":"能力","value":值}]}。\n'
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
        m = re.search(r"\{[\s\S]*\}", content)
        return json.loads(m.group(0)) if m else None
    except Exception:
        return None


def parse_command(repo, text: str) -> dict:
    text = (text or "").strip()
    if not text:
        return {"ok": False, "reply": "请输入一句控制指令，例如“把客厅空调调到 26 度”。",
                "intent": None, "commands": [], "needsConfirm": False}

    llm = _llm_intent(repo, text)
    room, room_error = _pick_room(repo, text) if not llm else (None, None)
    if room_error:
        return {"ok": False, "reply": room_error, "intent": None,
                "commands": [], "needsConfirm": False}
    devices = repo.list_devices()
    room_id = room["id"] if room else (llm or {}).get("room")
    device_type = (llm or {}).get("deviceType") or _pick_type(text)

    if llm and llm.get("deviceName"):
        candidates = [d for d in devices if d["name"] == llm["deviceName"]]
    elif device_type:
        candidates = [d for d in devices if d["type"] == device_type]
    else:
        candidates = []
    # 优先匹配文本中直接出现的设备名
    named = [d for d in candidates if d["name"] in text]
    if named:
        candidates = named
    if room_id:
        candidates = [d for d in candidates if d["roomId"] == room_id]
    if not candidates:
        what = room["name"] if room else "家里"
        return {"ok": False, "reply": f"没有找到{what}对应的可控设备，请换一种说法。",
                "intent": {"roomId": room_id, "deviceType": device_type},
                "commands": [], "needsConfirm": False}

    llm_actions = (llm or {}).get("actions")
    commands: list[dict] = []
    for device in candidates:
        actions = llm_actions if llm_actions else _extract_actions(text, device["type"], device["capabilities"])
        for action in actions:
            cap, value = action.get("capability"), action.get("value")
            ok, code, detail = validate_value(device["type"], cap, value)
            if not ok:
                return {"ok": False,
                        "reply": f"指令不合法：{device['name']} 不支持 {cap}={value}（{detail or code}）",
                        "intent": {"roomId": room_id, "deviceType": device["type"], "actions": actions},
                        "commands": [], "needsConfirm": False}
            commands.append({"deviceId": device["id"], "deviceName": device["name"],
                             "roomId": device["roomId"], "type": device["type"],
                             "capability": cap, "value": value})
    if not commands:
        return {"ok": False,
                "reply": "没有理解具体要做什么，可以说“打开客厅灯”“把客厅空调调到 26 度”“拉开客厅窗帘”。",
                "intent": {"roomId": room_id, "deviceType": device_type},
                "commands": [], "needsConfirm": False}

    # 去重（同设备同能力保留最后一个值）
    dedup: dict[tuple, dict] = {}
    for cmd in commands:
        dedup[(cmd["deviceId"], cmd["capability"])] = cmd
    commands = list(dedup.values())

    needs_confirm = any(
        (c["type"] == "lock" and c["capability"] == "lockState" and c["value"] == "unlocked")
        or (c["type"] == "fridge" and c["capability"] == "power" and c["value"] is False)
        for c in commands)
    device_names = "、".join(dict.fromkeys(c["deviceName"] for c in commands))
    action_parts = "，".join(dict.fromkeys(
        f"{c['capability']}={c['value']}" for c in commands))
    if needs_confirm:
        reply = f"即将对「{device_names}」执行危险操作（{action_parts}），请确认后执行。"
    else:
        reply = f"已理解：{device_names}（{action_parts}）"
    return {
        "ok": True, "reply": reply,
        "intent": {"roomId": room_id, "roomName": room["name"] if room else None,
                   "deviceType": device_type, "actions": [
                       {"capability": c["capability"], "value": c["value"]} for c in commands]},
        "commands": commands, "needsConfirm": needs_confirm,
        "parser": "llm" if llm_actions else "keyword",
    }
