# -*- coding: utf-8 -*-
"""家居 3D 沙盘的家具/门窗模型生成脚本（Blender 程序化建模，原创素材）。

用法（需 Blender 3.6+）：
    blender --background --python scripts/gen_furniture_models.py

重新生成 web/public/models/furniture/ 下的 10 个 GLB：
sofa / bed-double / bed-single / wardrobe / dining-table / tv-cabinet / desk /
nightstand / door / window。模型全部由本脚本用立方体、圆柱、球体等基础几何体
组合而成，不依赖任何第三方模型素材。
"""
import bpy, math, os

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(REPO_ROOT, "web", "public", "models", "furniture")
os.makedirs(OUT, exist_ok=True)

def c(r, g, b, a=1.0):
    # convert sRGB-ish values to linear for Blender/glTF
    def lin(v):
        v = v / 255.0
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
    return (lin(r), lin(g), lin(b), a)

PALETTE = {
    "walnut": c(112, 74, 48),
    "wood": c(190, 146, 94),
    "oak": c(190, 146, 94),
    "oak_light": c(220, 187, 142),
    "fabric_gray": c(128, 136, 145),
    "fabric_beige": c(205, 194, 178),
    "fabric_white": c(235, 231, 223),
    "fabric_blue": c(112, 136, 164),
    "fabric_olive": c(126, 140, 112),
    "metal_black": c(38, 39, 42),
    "metal_gold": c(196, 156, 86),
    "ceramic": c(226, 220, 208),
    "green": c(46, 104, 58),
    "green_dark": c(31, 74, 43),
    "terracotta": c(174, 102, 74),
    "glass": c(190, 214, 228, 0.28),
}

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)

def mat(name, rough=0.65, metal=0.0, alpha=1.0, emis=None, trans=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get("Principled BSDF")
    col = PALETTE[name]
    if alpha < 1.0:
        col = (col[0], col[1], col[2], alpha)
    bsdf.inputs["Base Color"].default_value = col
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if "Alpha" in bsdf.inputs:
        bsdf.inputs["Alpha"].default_value = alpha
    if alpha < 1.0:
        try:
            m.surface_render_method = 'DITHERED'
        except Exception:
            pass
    if "Transmission Weight" in bsdf.inputs:
        bsdf.inputs["Transmission Weight"].default_value = trans
    if emis is not None and "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = emis
        bsdf.inputs["Emission Strength"].default_value = 1.5
    return m

def assign(obj, m):
    obj.data.materials.clear()
    obj.data.materials.append(m)
    return obj

def bevel(obj, width=0.015, segments=2):
    if width <= 0:
        return obj
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    mod = obj.modifiers.new("Bevel", "BEVEL")
    mod.width = width
    mod.segments = segments
    mod.limit_method = 'ANGLE'
    try:
        bpy.ops.object.modifier_apply(modifier=mod.name)
    except Exception:
        pass
    return obj

def box(name, size, loc, material, b=0.012, rot=(0,0,0), smooth=False):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc)
    o = bpy.context.active_object
    o.name = name
    o.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if any(rot):
        o.rotation_euler = rot
    bevel(o, b)
    assign(o, material)
    if smooth:
        for p in o.data.polygons: p.use_smooth = True
    return o

def cyl(name, radius, depth, loc, material, rot=(0,0,0), verts=20, b=0.0, smooth=True):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=radius, depth=depth, location=loc)
    o = bpy.context.active_object
    o.name = name
    if any(rot):
        o.rotation_euler = rot
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if b > 0:
        bevel(o, b, 2)
    assign(o, material)
    if smooth:
        for p in o.data.polygons: p.use_smooth = True
    return o

def sphere(name, radius, loc, material, scale=(1,1,1)):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=12, radius=radius, location=loc)
    o = bpy.context.active_object
    o.name = name
    o.scale = scale
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    assign(o, material)
    for p in o.data.polygons: p.use_smooth = True
    return o

def add_legs(m, xs, ys, radius=0.035, height=0.16, material=None, loc_z=None):
    material = material or m("metal_black", 0.35, 0.7)
    z = height / 2 if loc_z is None else loc_z
    for i, x in enumerate(xs):
        for j, y in enumerate(ys):
            cyl(f"leg_{i}_{j}", radius, height, (x, y, z), material, verts=12, b=0.005)

def export(name):
    out = os.path.join(OUT, name)
    bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_apply=True)
    print("EXPORTED", name, os.path.getsize(out))

# ---------- sofa ----------
reset()
wood = mat("walnut", 0.6)
fab = mat("fabric_gray", 0.9)
fab2 = mat("fabric_beige", 0.95)
acc = mat("fabric_olive", 0.9)
add_legs(mat, [-0.95, 0.95], [-0.33, 0.33], 0.035, 0.16, mat("metal_black", 0.35, 0.7))
box("sofa_base", (2.08, 0.86, 0.20), (0, 0, 0.26), fab, 0.06)
box("sofa_back_frame", (2.08, 0.16, 0.48), (0, -0.36, 0.60), fab, 0.06)
for i, x in enumerate([-0.68, 0.0, 0.68]):
    box(f"seat_cushion_{i}", (0.64, 0.60, 0.17), (x, 0.03, 0.445), fab2, 0.055)
    box(f"back_cushion_{i}", (0.62, 0.16, 0.36), (x, -0.29, 0.63), fab2, 0.06, rot=(math.radians(-8),0,0))
for i, x in enumerate([-1.02, 1.02]):
    box(f"armrest_{i}", (0.15, 0.88, 0.48), (x, 0, 0.47), fab, 0.07)
# throw pillows
box("pillow_a", (0.34, 0.13, 0.34), (-0.66, -0.06, 0.65), acc, 0.06, rot=(math.radians(18), math.radians(12), math.radians(-12)))
box("pillow_b", (0.34, 0.13, 0.34), (0.68, -0.06, 0.65), mat("fabric_blue", 0.9), 0.06, rot=(math.radians(18), math.radians(-10), math.radians(14)))
# blanket over one seat
box("throw_blanket", (0.66, 0.54, 0.025), (0.68, 0.06, 0.535), acc, 0.02, rot=(0,0,math.radians(-8)))
export("sofa.glb")

# ---------- bed double ----------
reset()
wood = mat("oak", 0.62)
fab = mat("fabric_white", 0.95)
duvet = mat("fabric_blue", 0.92)
add_legs(mat, [-0.82, 0.82], [-0.90, 0.90], 0.045, 0.18, mat("walnut", 0.6))
box("bed_frame_double", (1.80, 2.0, 0.22), (0, 0, 0.23), wood, 0.05)
box("mattress_double", (1.70, 1.88, 0.22), (0, 0, 0.44), fab, 0.08)
box("duvet_double", (1.72, 1.35, 0.09), (0, 0.20, 0.59), duvet, 0.045)
box("duvet_fold", (1.72, 0.28, 0.11), (0, -0.43, 0.61), mat("fabric_white", 0.95), 0.045)
box("headboard_double", (1.82, 0.11, 0.98), (0, -0.95, 0.53), wood, 0.045)
for i, x in enumerate([-0.42, 0.42]):
    box(f"pillow_double_{i}", (0.66, 0.38, 0.13), (x, -0.66, 0.62), mat("fabric_white", 0.98), 0.055, rot=(math.radians(-6),0,0))
box("bed_runner", (1.70, 0.34, 0.035), (0, 0.68, 0.645), mat("fabric_beige", 0.95), 0.025)
export("bed-double.glb")

# ---------- bed single ----------
reset()
wood = mat("oak", 0.62)
fab = mat("fabric_white", 0.95)
duvet = mat("fabric_olive", 0.92)
add_legs(mat, [-0.52, 0.52], [-0.90, 0.90], 0.04, 0.17, mat("walnut", 0.6))
box("bed_frame_single", (1.20, 2.0, 0.22), (0, 0, 0.225), wood, 0.05)
box("mattress_single", (1.10, 1.88, 0.22), (0, 0, 0.435), fab, 0.075)
box("duvet_single", (1.12, 1.35, 0.09), (0, 0.20, 0.585), duvet, 0.045)
box("duvet_fold_single", (1.12, 0.28, 0.11), (0, -0.43, 0.605), fab, 0.045)
box("headboard_single", (1.22, 0.11, 0.92), (0, -0.95, 0.50), wood, 0.045)
box("pillow_single", (0.66, 0.38, 0.13), (0, -0.64, 0.615), fab, 0.055, rot=(math.radians(-6),0,0))
export("bed-single.glb")

# ---------- wardrobe ----------
reset()
wood = mat("oak", 0.6)
wood2 = mat("oak_light", 0.62)
metal = mat("metal_gold", 0.25, 0.8)
box("wardrobe_plinth", (1.96, 0.56, 0.08), (0, 0, 0.04), wood, 0.015)
box("wardrobe_body", (2.0, 0.58, 1.72), (0, 0, 0.94), wood, 0.025)
box("wardrobe_crown", (2.04, 0.62, 0.06), (0, 0, 1.83), wood2, 0.015)
for i, x in enumerate([-0.665, 0.0, 0.665]):
    box(f"wardrobe_door_{i}", (0.64, 0.028, 1.60), (x, 0.302, 0.94), wood2, 0.018)
    box(f"wardrobe_panel_{i}", (0.50, 0.012, 1.36), (x, 0.322, 0.94), mat("oak", 0.62), 0.012)
for x in [-0.34, 0.34]:
    cyl(f"wardrobe_handle_{x}", 0.012, 0.28, (x, 0.345, 0.96), metal, verts=12, b=0.003)
for i, x in enumerate([-0.665, 0.0, 0.665]):
    box(f"wardrobe_top_shadow_{i}", (0.64, 0.03, 0.04), (x, 0.30, 1.76), wood, 0.008)
export("wardrobe.glb")

# ---------- dining table ----------
reset()
wood = mat("oak", 0.6)
wood2 = mat("oak_light", 0.62)
cloth = mat("fabric_beige", 0.95)
ceramic = mat("ceramic", 0.35)
box("dining_top", (1.40, 0.80, 0.05), (0, 0, 0.695), wood2, 0.025)
box("dining_apron_x", (1.24, 0.05, 0.08), (0, 0.30, 0.635), wood, 0.012)
box("dining_apron_x2", (1.24, 0.05, 0.08), (0, -0.30, 0.635), wood, 0.012)
box("dining_apron_y", (0.05, 0.66, 0.08), (0.60, 0, 0.635), wood, 0.012)
box("dining_apron_y2", (0.05, 0.66, 0.08), (-0.60, 0, 0.635), wood, 0.012)
for i, x in enumerate([-0.60, 0.60]):
    for j, y in enumerate([-0.31, 0.31]):
        cyl(f"dining_leg_{i}_{j}", 0.045, 0.66, (x, y, 0.33), wood, verts=16, b=0.008)
box("dining_runner", (0.30, 0.80, 0.006), (0, 0, 0.723), cloth, 0.002)
cyl("vase", 0.09, 0.16, (0, 0, 0.80), ceramic, verts=20, b=0.02)
cyl("vase_neck", 0.045, 0.07, (0, 0, 0.90), ceramic, verts=20, b=0.012)
export("dining-table.glb")

# ---------- tv cabinet ----------
reset()
wood = mat("walnut", 0.55)
wood2 = mat("oak_light", 0.6)
metal = mat("metal_gold", 0.25, 0.8)
dark = mat("metal_black", 0.35, 0.7)
add_legs(mat, [-0.82, 0.82], [-0.16, 0.16], 0.022, 0.10, dark)
box("tv_body", (1.76, 0.37, 0.33), (0, 0, 0.265), wood, 0.02)
box("tv_top", (1.80, 0.40, 0.025), (0, 0, 0.4425), wood2, 0.01)
for i, x in enumerate([-0.44, 0.44]):
    box(f"tv_door_{i}", (0.82, 0.022, 0.27), (x, 0.195, 0.27), wood2, 0.012)
    cyl(f"tv_knob_{i}", 0.016, 0.04, (x + (0.06 if x < 0 else -0.06), 0.22, 0.27), metal, rot=(math.radians(90),0,0), verts=12, b=0.004)
box("tv_shelf_back", (1.68, 0.03, 0.02), (0, -0.17, 0.18), dark, 0.005)
# small decor books on one side of the cabinet
for i, col in enumerate(["fabric_olive", "fabric_blue", "fabric_beige"]):
    box(f"book_{i}", (0.035, 0.18, 0.22), (0.78, -0.02, 0.555), mat(col, 0.9), 0.006, rot=(0, math.radians(8), 0))
export("tv-cabinet.glb")

# ---------- desk ----------
reset()
wood = mat("oak", 0.6)
wood2 = mat("oak_light", 0.62)
dark = mat("metal_black", 0.35, 0.7)
gold = mat("metal_gold", 0.25, 0.8)
box("desk_top", (1.20, 0.60, 0.04), (0, 0, 0.70), wood2, 0.02)
for i, x in enumerate([-0.55, 0.55]):
    for j, y in enumerate([-0.25, 0.25]):
        cyl(f"desk_leg_{i}_{j}", 0.022, 0.68, (x, y, 0.34), dark, verts=12, b=0.004)
box("desk_drawer_unit", (0.36, 0.52, 0.56), (-0.34, 0, 0.40), wood, 0.02)
for i, z in enumerate([0.52, 0.31]):
    box(f"desk_drawer_{i}", (0.30, 0.022, 0.17), (-0.34, 0.27, z), wood2, 0.01)
    cyl(f"desk_knob_{i}", 0.018, 0.035, (-0.34, 0.30, z), gold, rot=(math.radians(90),0,0), verts=12, b=0.004)
box("desk_modesty", (0.44, 0.03, 0.18), (0.16, -0.24, 0.58), wood, 0.01)
export("desk.glb")

# ---------- nightstand ----------
reset()
wood = mat("walnut", 0.58)
wood2 = mat("oak_light", 0.6)
gold = mat("metal_gold", 0.25, 0.8)
middle = mat("fabric_beige", 0.95)
add_legs(mat, [-0.18, 0.18], [-0.15, 0.15], 0.018, 0.12, mat("metal_black", 0.35, 0.7))
box("nightstand_body", (0.43, 0.37, 0.33), (0, 0, 0.265), wood, 0.02)
box("nightstand_top", (0.45, 0.40, 0.025), (0, 0, 0.4925), wood2, 0.012)
box("nightstand_drawer", (0.36, 0.022, 0.22), (0, 0.195, 0.27), middle, 0.012)
box("nightstand_shelf", (0.39, 0.34, 0.025), (0, 0, 0.13), wood2, 0.008)
sphere("nightstand_knob", 0.016, (0, 0.222, 0.26), gold)
export("nightstand.glb")

# ---------- door ----------
reset()
wood = mat("oak", 0.6)
wood2 = mat("oak_light", 0.62)
metal = mat("metal_gold", 0.25, 0.8)
# Door centered at origin, width .9, depth .06, height 1.15, front +Y
box("door_frame_top", (0.98, 0.09, 0.07), (0, 0, 1.115), wood, 0.012)
box("door_frame_left", (0.07, 0.09, 1.15), (-0.455, 0, 0.575), wood, 0.012)
box("door_frame_right", (0.07, 0.09, 1.15), (0.455, 0, 0.575), wood, 0.012)
box("door_leaf", (0.82, 0.045, 1.07), (0, 0, 0.555), wood2, 0.012)
box("door_panel", (0.58, 0.018, 0.72), (0, 0.028, 0.57), wood, 0.012)
box("door_panel_top", (0.58, 0.018, 0.18), (0, 0.028, 1.00), wood, 0.012)
cyl("door_handle", 0.022, 0.11, (0.32, 0.055, 0.58), metal, rot=(math.radians(90),0,0), verts=12, b=0.005)
export("door.glb")

# ---------- window ----------
reset()
frame = mat("fabric_white", 0.45)
frame2 = mat("wood", 0.55)
glass = mat("glass", 0.05, 0.0, 0.28, trans=0.4)
# Window centered at origin, width 1.2, height .72, depth .07; front +Y
box("win_top", (1.26, 0.09, 0.06), (0, 0, 0.33), frame, 0.012)
box("win_bottom", (1.26, 0.12, 0.08), (0, 0, -0.32), frame, 0.012)
box("win_left", (0.06, 0.09, 0.64), (-0.60, 0, 0), frame, 0.012)
box("win_right", (0.06, 0.09, 0.64), (0.60, 0, 0), frame, 0.012)
box("win_mullion", (0.035, 0.06, 0.60), (0, 0.0, 0), frame2, 0.008)
box("win_transom", (1.15, 0.06, 0.035), (0, 0.0, 0.02), frame2, 0.008)
box("win_glass", (1.14, 0.015, 0.58), (0, -0.005, 0), glass, 0.002)
export("window.glb")

print("DONE")
