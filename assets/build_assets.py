"""Builds every Modelopia model and exports them to one GLB.

Run with Blender 4.2 or newer, from the project root:
    blender --background --factory-startup --python-exit-code 1 --python assets/build_assets.py -- [--preview]

Each asset is one object whose origin sits at its base, so the web app can clone it by name.
"""

import math
import random
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

ROOT = Path(__file__).resolve().parent.parent
GLB_PATH = ROOT / "web" / "public" / "models.glb"
BLEND_PATH = ROOT / "assets" / "modelopia.blend"
PREVIEW_DIR = ROOT / "assets" / "preview"

random.seed(7)
# Random rotations of later details; their jitter still draws from the global stream.
details = random.Random(11)


def hashed(*keys):
    """A repeatable value in [0, 1) for trims and tints added after the fact.

    Drawing from the global or `details` stream here would shift every asset built afterwards.
    """
    s = sum(k * m for k, m in zip(keys, (12.9898, 78.233, 37.719, 4.581)))
    return (math.sin(s) * 43758.5453) % 1.0

# Must run before any material is created: it wipes every datablock.
bpy.ops.wm.read_factory_settings(use_empty=True)


def srgb(hex_color):
    """Hex sRGB to the linear RGBA Blender materials expect."""
    channels = [int(hex_color[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
    return (*linear, 1.0)


_materials = {}


def material(name, hex_color, emission=0.0, roughness=0.75, alpha=1.0):
    if name in _materials:
        return _materials[name]
    mat = bpy.data.materials.new(name)
    color = srgb(hex_color)
    mat.diffuse_color = color
    try:
        mat.use_nodes = True
    except Exception:
        pass
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = color
    bsdf.inputs["Roughness"].default_value = roughness
    if emission:
        bsdf.inputs["Emission Color"].default_value = color
        bsdf.inputs["Emission Strength"].default_value = emission
    if alpha < 1.0:
        # The glTF exporter only writes alphaMode BLEND when the material renders blended.
        bsdf.inputs["Alpha"].default_value = alpha
        for attr, value in (("surface_render_method", "BLENDED"), ("blend_method", "BLEND")):
            try:
                setattr(mat, attr, value)
            except (AttributeError, TypeError):
                pass
    # Every primitive is a closed shell, so nothing shows its back faces: culling them saves fill and lets
    # three.js cast shadows from back faces (less acne). Glass stays double-sided so the jar's far wall shows.
    mat.use_backface_culling = alpha >= 1.0
    _materials[name] = mat
    return mat


class Asset:
    """Accumulates primitives into a single multi-material mesh."""

    def __init__(self, name):
        self.name = name
        self.bm = bmesh.new()
        self.slots = []

    def _slot(self, mat):
        if mat not in self.slots:
            self.slots.append(mat)
        return self.slots.index(mat)

    def _add(self, part, mat, loc, rot, scale, smooth, jitter=0.0):
        transform = (
            Matrix.Translation(Vector(loc))
            @ Euler(rot).to_matrix().to_4x4()
            @ Matrix.Diagonal((*scale, 1.0))
        )
        if jitter:
            for v in part.verts:
                v.co += Vector([random.uniform(-jitter, jitter) for _ in range(3)])
        bmesh.ops.transform(part, matrix=transform, verts=part.verts)
        slot = self._slot(mat)
        for face in part.faces:
            face.material_index = slot
            # N-gons are the flat cone caps: smoothing them bends their normals toward the sides.
            face.smooth = smooth and len(face.verts) <= 4
        tmp = bpy.data.meshes.new("tmp")
        part.to_mesh(tmp)
        part.free()
        self.bm.from_mesh(tmp)
        bpy.data.meshes.remove(tmp)

    def sphere(self, radius, loc, mat, scale=(1, 1, 1), rot=(0, 0, 0), segments=20, rings=12, smooth=True):
        part = bmesh.new()
        bmesh.ops.create_uvsphere(part, u_segments=segments, v_segments=rings, radius=radius)
        self._add(part, mat, loc, rot, scale, smooth)

    def ico(self, radius, loc, mat, scale=(1, 1, 1), rot=(0, 0, 0), subdivisions=1, smooth=False, jitter=0.0):
        part = bmesh.new()
        bmesh.ops.create_icosphere(part, subdivisions=subdivisions, radius=radius)
        self._add(part, mat, loc, rot, scale, smooth, jitter)

    def box(self, size, loc, mat, rot=(0, 0, 0), bevel=0.0, smooth=False):
        part = bmesh.new()
        bmesh.ops.create_cube(part, size=1.0)
        bmesh.ops.scale(part, vec=Vector(size), verts=part.verts)
        if bevel:
            bmesh.ops.bevel(part, geom=part.edges[:], offset=bevel, segments=4, profile=0.5, affect="EDGES")
        self._add(part, mat, loc, rot, (1, 1, 1), smooth or bool(bevel))

    def cone(self, r_bottom, r_top, depth, loc, mat, rot=(0, 0, 0), segments=14, smooth=True, jitter=0.0):
        """A cylinder when both radii match; its base sits at loc."""
        part = bmesh.new()
        bmesh.ops.create_cone(
            part, cap_ends=True, segments=segments, radius1=r_bottom, radius2=r_top, depth=depth,
            matrix=Matrix.Translation((0, 0, depth / 2)),
        )
        self._add(part, mat, loc, rot, (1, 1, 1), smooth, jitter)

    def torus(self, major, minor, loc, mat, rot=(0, 0, 0), scale=(1, 1, 1), major_segments=24, minor_segments=8, sweep=1.0):
        """A ring, or an open arc of it when sweep < 1 (a fraction of the full turn, starting along +X)."""
        part = bmesh.new()
        closed = sweep >= 1.0
        rings = []
        for i in range(major_segments + (0 if closed else 1)):
            a = 2 * math.pi * sweep * i / major_segments
            ring = []
            for j in range(minor_segments):
                b = 2 * math.pi * j / minor_segments
                r = major + minor * math.cos(b)
                ring.append(part.verts.new((r * math.cos(a), r * math.sin(a), minor * math.sin(b))))
            rings.append(ring)
        for i in range(major_segments):
            for j in range(minor_segments):
                ni, nj = (i + 1) % len(rings), (j + 1) % minor_segments
                part.faces.new((rings[i][j], rings[ni][j], rings[ni][nj], rings[i][nj]))
        if not closed:
            # Capped so the arc stays a closed shell under backface culling.
            part.faces.new(rings[0])
            part.faces.new(rings[-1])
        self._add(part, mat, loc, rot, scale, True)

    def prism(self, outline, depth, loc, mat, rot=(0, 0, 0)):
        """An (x, z) outline extruded along Y, for flat shapes no primitive gives."""
        part = bmesh.new()
        front = [part.verts.new((x, -depth / 2, z)) for x, z in outline]
        back = [part.verts.new((x, depth / 2, z)) for x, z in outline]
        part.faces.new(front)
        part.faces.new(back[::-1])
        for i in range(len(outline)):
            j = (i + 1) % len(outline)
            part.faces.new((front[i], front[j], back[j], back[i]))
        self._add(part, mat, loc, rot, (1, 1, 1), False)

    def sheet(self, columns, thickness, mat):
        """A thin closed shell through columns of (x, y, z) points, for cloth with a ripple baked in."""
        part = bmesh.new()
        front = [[part.verts.new((x, y - thickness / 2, z)) for x, y, z in col] for col in columns]
        back = [[part.verts.new((x, y + thickness / 2, z)) for x, y, z in col] for col in columns]
        rows = len(columns[0])
        for i in range(len(columns) - 1):
            for j in range(rows - 1):
                part.faces.new((front[i][j], front[i + 1][j], front[i + 1][j + 1], front[i][j + 1]))
                part.faces.new((back[i][j + 1], back[i + 1][j + 1], back[i + 1][j], back[i][j]))
            for j in (0, rows - 1):
                part.faces.new((front[i][j], back[i][j], back[i + 1][j], front[i + 1][j]))
        for i in (0, len(columns) - 1):
            for j in range(rows - 1):
                part.faces.new((front[i][j], front[i][j + 1], back[i][j + 1], back[i][j]))
        self._add(part, mat, (0, 0, 0), (0, 0, 0), (1, 1, 1), False)

    def build(self, parent=None, loc=(0, 0, 0)):
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces[:])
        mesh = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        for mat in self.slots:
            mesh.materials.append(mat)
        obj = bpy.data.objects.new(self.name, mesh)
        bpy.context.scene.collection.objects.link(obj)
        obj.location = loc
        if parent:
            obj.parent = parent
        return obj


# ---------------------------------------------------------------- palette

CORAL = material("coral", "#e0805a")
CORAL_DARK = material("coral_dark", "#c4623f")
CREAM = material("cream", "#f6e9d4")
MINT = material("mint", "#7fd6ba")
MINT_DARK = material("mint_dark", "#4fa58c")
SLATE = material("slate", "#3a4250")
SLATE_DARK = material("slate_dark", "#262c36")
SCREEN = material("screen", "#1d2530", roughness=0.3)
GLOW_CYAN = material("glow_cyan", "#8ff3ff", emission=2.5)
GLOW_YELLOW = material("glow_yellow", "#ffe28a", emission=2.5)
GLOW_BLUE = material("glow_blue", "#7fb0ff", emission=2.5)
GLOW_GREEN = material("glow_green", "#8dffb0", emission=2.0)
GEM = material("gem", "#7d9bff", roughness=0.35)
GEM_DARK = material("gem_dark", "#5a74d6", roughness=0.35)
WHITE = material("white", "#fbfbff")
LILAC = material("lilac", "#b9b3d6")
PINK = material("pink", "#ff9fae")
INK = material("ink", "#1b1b22", roughness=0.4)
GOLD = material("gold", "#f2c14e", roughness=0.4)
BROWN = material("brown", "#7a5238")
WOOD = material("wood", "#a9764a")
WOOD_DARK = material("wood_dark", "#7d5433")
GRASS = material("grass", "#8fd16a")
GRASS_DARK = material("grass_dark", "#6fb552")
LEAF = material("leaf", "#5fae5a")
LEAF_DARK = material("leaf_dark", "#4a9550")
LEAF_LIGHT = material("leaf_light", "#86cc6a")
PETAL = material("petal", "#ff8fb1")
POLLEN = material("pollen", "#ffd84a")
WATER = material("water", "#7fc8f0", emission=0.25, roughness=0.2)
CACTUS = material("cactus", "#5aa469")
CAP = material("cap", "#e0564f")
SNOW = material("snow", "#fbfdff")
CARROT = material("carrot", "#ff9a3c")
CRYSTAL = material("crystal", "#8ff3ff", emission=1.6, roughness=0.3)
LAMP = material("lamp", "#ffd98a", emission=2.4)
DIRT = material("dirt", "#9a6b46")
ROCK = material("rock", "#8c8794")
ROCK_DARK = material("rock_dark", "#6f6a78")
STONE = material("stone", "#b9b6c2")
IRON = material("iron", "#565b66", roughness=0.45)
COPPER = material("copper", "#c98250", roughness=0.45)
COPPER_DARK = material("copper_dark", "#94563a", roughness=0.5)
GLASS = material("glass", "#e4f6ff", roughness=0.1, alpha=0.26)
WATER_DEEP = material("water_deep", "#4f9fd6", emission=0.2, roughness=0.2)
FIRE = material("fire", "#ff8a3c", emission=3.0)
FIRE_CORE = material("fire_core", "#ffd76a", emission=3.5)
SUN = material("sun", "#ffd66b", emission=0.75, roughness=0.9)
SUN_RAY = material("sun_ray", "#ffc46b", emission=0.6, roughness=0.9)
MOON = material("moon", "#eef1ff", emission=0.55, roughness=0.9)
MOON_CRATER = material("moon_crater", "#d5daf2", emission=0.45, roughness=0.9)
BOOK_COLORS = [
    material("book_red", "#d9534f"),
    material("book_blue", "#4f8fd9"),
    material("book_yellow", "#e8c14a"),
    material("book_green", "#5fb37a"),
    material("book_purple", "#9a6fd0"),
]

# ---------------------------------------------------------------- characters
# Front of a character is -Y in Blender, which becomes +Z in glTF.

HEAD_CENTER_Z = 0.40


EYE = material("eye", "#ffffff", roughness=0.35)
# Eye object name -> how many leading vertices form the eyeball, which bake_ao paints ink.
EYE_INK = {}


def eyes(parent, name, mat, front_y, spacing=0.15, z=HEAD_CENTER_Z + 0.02, size=(0.055, 0.035, 0.075), glint=False):
    """Eyes stay separate objects so the app can blink them."""
    for side, x in (("l", -spacing), ("r", spacing)):
        eye = Asset(f"{name}_eye_{side}")
        eye.sphere(1.0, (0, 0, 0), EYE if glint else mat, scale=size, segments=12, rings=8)
        if glint:
            # Catchlights share the eyeball's white material, so they cost no extra draw call and blink with it;
            # the ink comes from the vertex colours instead.
            EYE_INK[eye.name] = len(eye.bm.verts)
            sx, sy, sz = size
            eye.sphere(0.36 * sx, (-0.3 * sx, -0.86 * sy, 0.38 * sz), EYE, scale=(1, 0.5, 1), segments=8, rings=6)
            eye.sphere(0.16 * sx, (0.3 * sx, -0.9 * sy, -0.3 * sz), EYE, scale=(1, 0.5, 1), segments=6, rings=4)
        eye.build(parent=parent, loc=(x, front_y, z))


def cheeks(asset, front_y, spacing=0.26, z=HEAD_CENTER_Z - 0.08):
    for x in (-spacing, spacing):
        asset.sphere(0.06, (x, front_y, z), PINK, scale=(1, 0.35, 0.7), segments=12, rings=8)


def head_claude():
    a = Asset("head_claude")
    a.sphere(0.42, (0, 0, HEAD_CENTER_Z), CORAL, scale=(1, 0.95, 0.92))
    for x, lean, height in ((-0.1, 0.5, 0.2), (0.0, 0.0, 0.27), (0.1, -0.5, 0.2)):
        a.cone(0.06, 0.012, height, (x, 0, 0.74), CORAL_DARK, rot=(0, -lean, 0), segments=10)
    cheeks(a, -0.33)
    head = a.build()
    eyes(head, "head_claude", INK, -0.385, glint=True)
    return head


def head_gpt():
    a = Asset("head_gpt")
    a.box((0.74, 0.62, 0.62), (0, 0, HEAD_CENTER_Z), MINT, bevel=0.15)
    a.box((0.54, 0.06, 0.34), (0, -0.30, HEAD_CENTER_Z), SCREEN, bevel=0.025)
    a.cone(0.018, 0.018, 0.2, (0, 0, 0.70), MINT_DARK, segments=8)
    a.sphere(0.055, (0, 0, 0.93), GLOW_YELLOW, segments=12, rings=8)
    for x in (-0.39, 0.39):
        a.cone(0.09, 0.09, 0.06, (x, 0, HEAD_CENTER_Z), MINT_DARK, rot=(0, math.copysign(math.pi / 2, x), 0))
    head = a.build()
    eyes(head, "head_gpt", GLOW_CYAN, -0.335, spacing=0.13, z=HEAD_CENTER_Z, size=(0.05, 0.02, 0.07))
    return head


def head_gemini():
    a = Asset("head_gemini")
    a.ico(0.45, (0, 0, HEAD_CENTER_Z), GEM, subdivisions=2, smooth=False, scale=(1, 0.95, 0.95))
    # A four-point sparkle hovering above the gem.
    for scale in ((0.05, 0.05, 0.2), (0.2, 0.05, 0.05)):
        a.ico(1.0, (0, 0, 1.03), GLOW_YELLOW, subdivisions=1, scale=scale)
    cheeks(a, -0.36)
    head = a.build()
    eyes(head, "head_gemini", INK, -0.41, glint=True)
    return head


def head_other():
    a = Asset("head_other")
    a.sphere(0.42, (0, 0, HEAD_CENTER_Z), LILAC, scale=(1, 0.95, 0.92))
    a.cone(0.014, 0.014, 0.13, (0, 0, 0.76), LEAF, segments=6)
    a.sphere(0.09, (0.07, 0, 0.92), LEAF, scale=(1, 0.3, 0.55), rot=(0, 0.6, 0), segments=12, rings=8)
    cheeks(a, -0.33)
    head = a.build()
    eyes(head, "head_other", INK, -0.385, glint=True)
    return head


def body_claude():
    a = Asset("body_claude")
    a.sphere(1.0, (0, 0, 0.40), CREAM, scale=(0.30, 0.27, 0.34))
    a.torus(0.2, 0.065, (0, 0, 0.66), CORAL, scale=(1, 1, 0.8))
    a.sphere(0.07, (0.16, -0.2, 0.6), CORAL, scale=(1, 0.6, 1.5), rot=(0.3, 0, 0.3), segments=10, rings=8)
    for x in (-0.31, 0.31):
        a.sphere(0.085, (x, 0, 0.42), CREAM, scale=(0.8, 0.8, 1.3), segments=12, rings=8)
    for x in (-0.13, 0.13):
        a.sphere(0.11, (x, -0.03, 0.07), BROWN, scale=(1, 1.3, 0.65), segments=12, rings=8)
    return a.build()


def body_codex():
    a = Asset("body_codex")
    a.box((0.56, 0.46, 0.58), (0, 0, 0.42), SLATE, bevel=0.14)
    a.box((0.26, 0.04, 0.16), (0, -0.225, 0.46), SCREEN, bevel=0.02)
    a.sphere(0.035, (-0.05, -0.245, 0.46), GLOW_CYAN, segments=10, rings=6)
    a.sphere(0.035, (0.05, -0.245, 0.46), GLOW_GREEN, segments=10, rings=6)
    a.torus(0.19, 0.045, (0, 0, 0.70), MINT_DARK)
    for x in (-0.33, 0.33):
        a.box((0.12, 0.14, 0.3), (x, 0, 0.42), SLATE_DARK, bevel=0.045)
    for x in (-0.14, 0.14):
        a.box((0.2, 0.28, 0.14), (x, -0.03, 0.07), SLATE_DARK, bevel=0.05)
    return a.build()


def body_antigravity():
    """No feet: it floats above a glowing ring."""
    a = Asset("body_antigravity")
    a.sphere(1.0, (0, 0, 0.48), WHITE, scale=(0.29, 0.27, 0.27))
    a.cone(0.03, 0.262, 0.3, (0, 0, 0.2), WHITE, segments=20)
    a.torus(0.2, 0.06, (0, 0, 0.68), GEM, scale=(1, 1, 0.8))
    for x in (-0.3, 0.3):
        a.sphere(0.08, (x, 0, 0.5), WHITE, scale=(0.8, 0.8, 1.2), segments=12, rings=8)
    a.torus(0.24, 0.03, (0, 0, 0.06), GLOW_BLUE)
    return a.build()


def crown():
    a = Asset("crown")
    a.torus(0.13, 0.03, (0, 0, 0.03), GOLD, major_segments=16, minor_segments=6)
    for i in range(5):
        angle = 2 * math.pi * i / 5
        a.cone(0.04, 0.0, 0.12, (0.13 * math.cos(angle), 0.13 * math.sin(angle), 0.03), GOLD, segments=6, smooth=False)
    return a.build()


# Model accessories: each has its origin where it meets the top of the head.

HAT = material("hat", "#7a5bd6")
HAT_DARK = material("hat_dark", "#5a3fb0")
NAVY = material("navy", "#2f3f73")
NEON_PINK = material("neon_pink", "#ff5fd2", emission=2.6)
NEON_CYAN = material("neon_cyan", "#4ff0ff", emission=2.6)
RED = material("red", "#e0564f")


def wizard_hat():
    """Storyteller's hat for the Fable and Mythos models."""
    a = Asset("wizard_hat")
    a.torus(0.36, 0.05, (0, 0, 0.0), HAT_DARK, scale=(1, 1, 0.5), major_segments=18, minor_segments=6)
    a.cone(0.33, 0.12, 0.34, (0, 0, 0.0), HAT, segments=14)
    a.cone(0.12, 0.02, 0.3, (0.0, 0.03, 0.32), HAT, rot=(-0.5, 0, 0), segments=10)
    a.sphere(0.045, (0, 0.17, 0.58), GLOW_YELLOW, segments=8, rings=6)
    for scale in ((0.03, 0.02, 0.11), (0.11, 0.02, 0.03)):
        a.ico(1.0, (0, -0.3, 0.17), GLOW_YELLOW, subdivisions=1, scale=scale)
    return a.build()


def wreath():
    """Golden laurel for Opus, the maestro."""
    a = Asset("wreath")
    for i in range(12):
        angle = 2 * math.pi * i / 12
        # Leave the front open, as on a real laurel wreath.
        if abs(angle - 1.5 * math.pi) < 0.4:
            continue
        a.sphere(1.0, (0.33 * math.cos(angle), 0.33 * math.sin(angle), -0.04), GOLD,
                 scale=(0.1, 0.045, 0.06), rot=(0.5, 0, angle + math.pi / 2), segments=8, rings=4)
    return a.build()


def beret():
    """Poet's beret with a quill for Sonnet."""
    a = Asset("beret")
    # Raised and puffed so it covers the Claude head's tufts, which reach 0.22 above the head top.
    a.sphere(0.36, (0.07, 0.02, 0.06), NAVY, scale=(1, 1, 0.5), segments=14, rings=8)
    a.cone(0.02, 0.015, 0.07, (0.07, 0.02, 0.23), NAVY, segments=6)
    a.cone(0.012, 0.004, 0.5, (-0.3, 0.12, -0.12), CREAM, rot=(0.25, -0.5, 0), segments=5)
    a.sphere(1.0, (-0.44, 0.19, 0.2), WHITE, scale=(0.07, 0.02, 0.2), rot=(0.25, -0.5, 0), segments=8, rings=4)
    return a.build()


def sprout():
    """A single young shoot for Haiku: small and quick."""
    a = Asset("sprout")
    # Grows from the tip of the Claude head's centre tuft (0.22 up), which would otherwise swallow the stem.
    a.cone(0.022, 0.016, 0.08, (0, 0, 0.2), LEAF_DARK, segments=6)
    for side in (-1, 1):
        a.sphere(1.0, (side * 0.11, 0, 0.29), LEAF_LIGHT, scale=(0.12, 0.05, 0.035), rot=(0, -side * 0.5, 0), segments=8, rings=4)
    return a.build()


def headphones():
    """Coder's headset for the Codex models; the robot head is 0.74 wide."""
    a = Asset("headphones")
    a.torus(0.4, 0.035, (0, 0, -0.31), SLATE_DARK, rot=(math.pi / 2, 0, 0), major_segments=20, minor_segments=6)
    for side in (-1, 1):
        a.cone(0.13, 0.13, 0.1, (side * 0.36, 0, -0.31), SLATE, rot=(0, side * math.pi / 2, 0), segments=12)
        a.cone(0.08, 0.08, 0.02, (side * 0.46, 0, -0.31), GLOW_CYAN, rot=(0, side * math.pi / 2, 0), segments=10)
    a.cone(0.012, 0.012, 0.3, (0.4, -0.02, -0.4), SLATE_DARK, rot=(1.9, 0, 0.4), segments=5)
    a.sphere(0.035, (0.29, -0.29, -0.5), SLATE, segments=6, rings=4)
    return a.build()


def propeller():
    """Propeller beanie for the mini and nano models; the app spins it."""
    a = Asset("propeller")
    a.sphere(0.22, (0, 0, -0.02), RED, scale=(1, 1, 0.5), segments=12, rings=6)
    a.cone(0.018, 0.018, 0.12, (0, 0, 0.07), IRON, segments=6)
    for side, mat in ((-1, GLOW_YELLOW), (1, GLOW_CYAN)):
        a.sphere(1.0, (side * 0.15, 0, 0.19), mat, scale=(0.15, 0.05, 0.012), segments=8, rings=4)
    a.sphere(0.03, (0, 0, 0.19), IRON, segments=6, rings=4)
    return a.build()


def saturn_ring():
    """A tilted planetary ring for the Pro tier of the gem models; the gem's centre is 0.43 below."""
    a = Asset("saturn_ring")
    a.torus(0.62, 0.045, (0, 0, -0.43), GOLD, rot=(0.35, 0.2, 0), scale=(1, 1, 0.35), major_segments=28, minor_segments=6)
    a.sphere(0.06, (0.6, 0.05, -0.36), GLOW_YELLOW, segments=8, rings=6)
    return a.build()


def bolt():
    """Lightning for the Flash models."""
    a = Asset("bolt")
    # Off to the side: the gem head already carries a sparkle of the same colour on top.
    outline = ((-0.02, 0.42), (0.1, 0.42), (0.03, 0.25), (0.1, 0.25), (-0.06, 0.0), (-0.01, 0.19), (-0.08, 0.19))
    a.prism(outline, 0.05, (0.3, 0, -0.05), GLOW_YELLOW, rot=(0, 0.35, 0))
    return a.build()


def neon_rings():
    """Two crossed light tubes for the Neon models."""
    a = Asset("neon_rings")
    a.torus(0.58, 0.028, (0, 0, -0.43), NEON_PINK, rot=(0.5, 0.35, 0), major_segments=28, minor_segments=6)
    a.torus(0.58, 0.028, (0, 0, -0.43), NEON_CYAN, rot=(-0.45, -0.4, 0), major_segments=28, minor_segments=6)
    return a.build()


def mini():
    """Crowd stand-in: the body is white so the app can tint each instance."""
    a = Asset("mini")
    a.sphere(1.0, (0, 0, 0.2), WHITE, scale=(0.2, 0.19, 0.2), segments=12, rings=8)
    a.sphere(0.05, (0, 0, 0.42), WHITE, scale=(0.6, 0.6, 1.2), segments=8, rings=6)
    for x in (-0.07, 0.07):
        a.sphere(1.0, (x, -0.175, 0.23), INK, scale=(0.028, 0.02, 0.04), segments=8, rings=6)
        a.sphere(0.05, (x * 1.4, -0.02, 0.03), INK, scale=(1, 1.3, 0.6), segments=8, rings=6)
    return a.build()


def parachute():
    """Dandelion-seed canopy; its origin is where the passenger hangs."""
    a = Asset("parachute")
    a.cone(0.012, 0.012, 0.75, (0, 0, 0), WOOD, segments=6)
    a.sphere(0.07, (0, 0, 0.75), CREAM, segments=10, rings=6)
    for i in range(10):
        angle = 2 * math.pi * i / 10
        tip = (0.5 * math.cos(angle), 0.5 * math.sin(angle), 0.98)
        a.cone(0.008, 0.008, 0.56, (0, 0, 0.75), WHITE, rot=(0, 1.1, angle), segments=5)
        a.sphere(0.075, tip, WHITE, segments=8, rings=6)
    a.sphere(0.09, (0, 0, 1.08), WHITE, segments=8, rings=6)
    return a.build()


def jar():
    """Open frame of a usage gauge; the liquid is a separate asset the app scales."""
    a = Asset("jar")
    a.cone(0.32, 0.3, 0.1, (0, 0, 0), STONE, segments=12, smooth=False)
    for i in range(4):
        angle = math.pi / 4 + i * math.pi / 2
        a.cone(0.022, 0.022, 1.06, (0.27 * math.cos(angle), 0.27 * math.sin(angle), 0.1), IRON, segments=6)
    # Fits between the liquid (r 0.22) and the posts, so the app's liquid reads as sitting in glass.
    a.cone(0.24, 0.24, 1.06, (0, 0, 0.1), GLASS, segments=14)
    a.cone(0.3, 0.32, 0.08, (0, 0, 1.16), STONE, segments=12, smooth=False)
    a.sphere(0.08, (0, 0, 1.28), GOLD, segments=10, rings=6)
    return a.build()


def liquid():
    """One unit tall with its origin at the bottom, white so the app can colour it."""
    a = Asset("liquid")
    a.cone(0.22, 0.22, 1.0, (0, 0, 0), WHITE, segments=14)
    return a.build()


def sun():
    """Same soft, rounded volumes as the clouds: a warm ball ringed by small puffs instead of spikes."""
    a = Asset("sun")
    a.ico(1.0, (0, 0, 0), SUN, subdivisions=3, smooth=True)
    # An even count, so big and small puffs alternate all the way round.
    for i in range(10):
        angle = 2 * math.pi * i / 10
        radius = 0.3 if i % 2 else 0.22
        a.ico(radius, (1.5 * math.cos(angle), 0, 1.5 * math.sin(angle)), SUN_RAY, subdivisions=2, smooth=True)
    return a.build()


def moon():
    a = Asset("moon")
    a.ico(1.0, (0, 0, 0), MOON, subdivisions=3, smooth=True)
    # Shallow craters that barely break the silhouette, on the side facing the viewer.
    for x, z, r in ((0.42, 0.38, 0.26), (-0.48, 0.45, 0.17), (0.12, -0.55, 0.21), (-0.55, -0.3, 0.13)):
        y = -math.sqrt(max(0.0, 1 - x * x - z * z)) * 0.93
        a.ico(r, (x, y, z), MOON_CRATER, subdivisions=2, smooth=True, scale=(1, 0.45, 1))
    return a.build()


# ---------------------------------------------------------------- world


def island_top(a, sides, keep_clear=()):
    """The part every island shares: a flat walkable disc of radius 5 on a wedge of grass and dirt.

    The grass slab is wider than the dirt below it, so its lip overhangs and shades the cliff.
    keep_clear lists headings (radians) where something else hangs off the side, so no root or vine goes there.
    """
    a.cone(5.05, 5.3, 0.3, (0, 0, -0.3), GRASS, segments=sides, smooth=False, jitter=0.07)
    a.cone(4.95, 5.1, 0.12, (0, 0, -0.38), GRASS_DARK, segments=sides, smooth=False, jitter=0.05)
    a.cone(4.3, 4.7, 0.8, (0, 0, -1.12), DIRT, segments=sides, smooth=False, jitter=0.1)
    # Jitter can lift the slab caps above the walkable disc and bury the station footings and pond.
    for vert in a.bm.verts:
        vert.co.z = min(vert.co.z, -0.005)
    a.cone(5.0, 5.0, 0.02, (0, 0, -0.02), GRASS, segments=sides, smooth=False)
    a.cone(1.5, 1.5, 0.03, (0, 0, -0.015), GRASS_DARK, segments=14, smooth=False)
    underside_trims(a, sides, keep_clear)


def underside_trims(a, sides, keep_clear):
    """Grass drips over the lip, and roots and vines hanging off the dirt band, so the slab edge isn't clean.

    Everything comes from hashed() with no jitter: either RNG stream would reshuffle the strata, footings and books.
    """
    count = int(sides * 1.5)
    for i in range(count):
        angle = 2 * math.pi * (i + 0.6 * hashed(i, 3, sides) - 0.3) / count
        r = 4.98 + 0.08 * hashed(i, 2, sides)
        # Flattened and stretched along the lip: rounded drips read as grass, where cones read as teeth.
        a.ico(0.11 + 0.06 * hashed(i, 1, sides), (r * math.cos(angle), r * math.sin(angle), -0.3), GRASS_DARK,
              scale=(1.4, 1, 0.55), rot=(0, 0, angle + math.pi / 2), subdivisions=1)
    for i in range(8):
        angle = 2 * math.pi * (i + 0.6 * hashed(i, 4, sides)) / 8
        if any(abs((angle - heading + math.pi) % (2 * math.pi) - math.pi) < 0.35 for heading in keep_clear):
            continue
        r = 4.72 + 0.1 * hashed(i, 5, sides)
        top = Vector((r * math.cos(angle), r * math.sin(angle), -0.3))
        length = 1.0 + 0.9 * hashed(i, 6, sides)
        vine = i % 3 == 0
        mat, (r0, r1, r2) = (LEAF_DARK, (0.06, 0.035, 0.006)) if vine else (DIRT, (0.07, 0.04, 0.008))
        a.cone(r0, r1, length * 0.55, top, mat, rot=(math.pi, 0, 0), segments=5, smooth=False)
        # The tip bends back toward the cliff, as if the root still clings to it.
        bend = top - Vector((0, 0, length * 0.53))
        a.cone(r1, r2, length * 0.5, bend, mat, rot=(math.pi + 0.35, 0, angle + math.pi / 2), segments=5, smooth=False)
        if vine:
            for k in range(3):
                z = top.z - (0.25 + 0.3 * k) * length * 0.55
                a.ico(0.06, (top.x * 1.008, top.y * 1.008, z), LEAF_DARK, scale=(1, 1, 0.6), subdivisions=1)


def strata(a, r_bottom, r_top, depth, loc, segments, jitter, bands=5):
    """A tapering rock column stacked from bands: thick pale layers split by thin, recessed dark seams."""
    x, y, z = loc
    # Thick and thin layers alternate, starting and ending on a thick one.
    weights = [1.0 if i % 2 == 0 else 0.45 for i in range(bands)]
    total = sum(weights)
    start = 0.0
    for i, weight in enumerate(weights):
        t0, t1 = start / total, (start + weight) / total
        start += weight
        seam = i % 2 == 1
        inset = 0.88 if seam else 1.0
        r0 = (r_bottom + (r_top - r_bottom) * t0) * inset
        r1 = (r_bottom + (r_top - r_bottom) * t1) * inset
        # Overlap the next band a little so jitter never opens a gap between layers.
        overlap = 0.0 if i == bands - 1 else 0.08
        a.cone(r0, r1, depth * (t1 - t0) + overlap, (x, y, z + depth * t0), ROCK_DARK if seam else ROCK,
               rot=(0, 0, details.uniform(0, math.pi)), segments=segments, smooth=False, jitter=jitter)


def floating_rocks(a, spots):
    """Pebbles hanging free just below the island, in the same mesh so they cost no extra draw call."""
    for i, (x, y, z, r) in enumerate(spots):
        a.ico(r, (x, y, z), ROCK_DARK if i % 2 else ROCK, subdivisions=1, scale=(1, 1, 0.8),
              rot=(0, 0, details.uniform(0, math.pi)), jitter=r * 0.15)


def island_a():
    """Classic: one tapering root of rock."""
    a = Asset("island_a")
    island_top(a, 11)
    strata(a, 0.5, 4.5, 4.2, (0, 0, -5.3), segments=9, jitter=0.18)
    for x, y, z, r in ((2.6, 1.4, -2.4, 0.9), (-2.2, -1.9, -2.9, 1.1), (-1.0, 2.6, -2.0, 0.7), (1.2, -2.8, -3.4, 0.6)):
        a.ico(r, (x, y, z), ROCK_DARK, subdivisions=1, scale=(1, 1, 1.4), jitter=0.12)
    floating_rocks(a, ((2.5, -0.6, -4.5, 0.32), (-1.9, 1.5, -5.3, 0.24), (0.7, 1.9, -6.3, 0.18), (-0.4, -1.4, -6.0, 0.14)))
    return a.build()


def island_b():
    """Chunky: a shallow bowl packed with boulders."""
    a = Asset("island_b")
    island_top(a, 9)
    strata(a, 2.6, 4.5, 2.1, (0, 0, -3.2), segments=8, jitter=0.2, bands=3)
    a.cone(0.9, 2.7, 1.3, (0.2, -0.1, -4.4), ROCK_DARK, segments=7, smooth=False, jitter=0.2)
    floating_rocks(a, ((2.2, 1.0, -4.6, 0.3), (-1.6, -1.8, -4.9, 0.22), (0.4, 0.3, -5.4, 0.2)))
    for i in range(7):
        angle = 2 * math.pi * i / 7 + 0.3
        radius = 2.4 + (i % 3) * 0.5
        a.ico(0.8 + (i % 2) * 0.35, (radius * math.cos(angle), radius * math.sin(angle), -2.2 - (i % 3) * 0.5),
              ROCK_DARK if i % 2 else ROCK, subdivisions=1, scale=(1, 1, 1.2), jitter=0.14)
    return a.build()


def island_c():
    """Spire: a long needle with two smaller ones, and crystals caught in the rock."""
    a = Asset("island_c")
    island_top(a, 13)
    strata(a, 1.6, 4.5, 2.0, (0, 0, -3.1), segments=10, jitter=0.16, bands=3)
    strata(a, 0.08, 1.7, 5.4, (0.1, 0, -8.4), segments=7, jitter=0.1)
    a.cone(0.06, 0.9, 3.0, (1.9, 0.8, -5.6), ROCK_DARK, segments=6, smooth=False, jitter=0.1)
    a.cone(0.06, 0.8, 2.4, (-1.7, -1.2, -5.1), ROCK_DARK, segments=6, smooth=False, jitter=0.1)
    for x, y, z, tilt in ((2.9, -1.0, -2.2, 0.5), (-2.6, 1.6, -2.4, -0.6), (0.6, 2.9, -2.6, 0.3)):
        a.ico(0.3, (x, y, z), CRYSTAL, subdivisions=1, scale=(0.6, 0.6, 2.0), rot=(tilt, tilt * 0.7, 0))
    floating_rocks(a, ((-1.2, 1.8, -4.3, 0.26), (2.6, -0.6, -4.0, 0.2), (-0.9, -0.6, -7.2, 0.16)))
    return a.build()


def island_d():
    """Twin: a smaller rock rides alongside, joined by a ledge."""
    a = Asset("island_d")
    island_top(a, 10, keep_clear=(math.atan2(-2.15, 4.95),))
    strata(a, 0.7, 4.5, 3.6, (0, 0, -4.7), segments=8, jitter=0.18)
    for x, y, z, r in ((-2.4, 1.8, -2.5, 1.0), (1.6, 2.4, -2.9, 0.8)):
        a.ico(r, (x, y, z), ROCK_DARK, subdivisions=1, scale=(1, 1, 1.4), jitter=0.12)
    floating_rocks(a, ((-1.8, -1.2, -4.4, 0.28), (0.6, 1.6, -5.3, 0.2), (-0.5, -0.3, -5.6, 0.15)))
    # The satellite sits beyond the rim, below the walkable disc, so nothing walks into it.
    cx, cy = 5.9, -2.6
    a.cone(1.25, 1.45, 0.35, (cx, cy, -1.05), GRASS, segments=7, smooth=False, jitter=0.06)
    a.cone(0.15, 1.2, 1.9, (cx, cy, -2.95), ROCK, segments=6, smooth=False, jitter=0.12)
    a.box((1.6, 0.5, 0.16), (4.95, -2.15, -0.75), WOOD, rot=(0, 0.28, -0.42))
    return a.build()


def footing(a, size, center=(0, 0), round_base=False, path_from=0.9):
    """A low stone plinth and stepping stones toward the island centre (local -Y).

    They live in the station rather than the island top because the app spins each island base at random
    while the stations stay on fixed axes; tops stay below 0.06 so walkers don't visibly float.
    """
    if round_base:
        a.cone(size[0] / 2 + 0.05, size[0] / 2, 0.05, (*center, 0), STONE, segments=14, smooth=False)
    else:
        a.box((size[0], size[1], 0.05), (center[0], center[1], 0.025), STONE, bevel=0.015)
    for i in range(3):
        r = 0.2 - i * 0.025
        x = details.uniform(-0.12, 0.12)
        a.cone(r, r * 0.9, 0.04, (x, -path_from - i * 0.5, -0.005), STONE, rot=(0, 0, details.uniform(0, 1)),
               segments=7, smooth=False, jitter=0.012)


def library():
    a = Asset("library")
    footing(a, (2.0, 0.8), center=(0, 0.05), path_from=1.45)
    a.box((1.7, 0.5, 1.7), (0, 0.05, 0.85), WOOD_DARK, bevel=0.03)
    for row in range(3):
        z = 0.2 + row * 0.52
        a.box((1.5, 0.42, 0.42), (0, -0.04, z + 0.21), WOOD)
        x = -0.68
        while x < 0.62:
            width = random.uniform(0.07, 0.13)
            height = random.uniform(0.26, 0.38)
            a.box((width, 0.3, height), (x + width / 2, -0.14, z + height / 2), random.choice(BOOK_COLORS))
            x += width + 0.012
    a.box((1.8, 0.58, 0.08), (0, 0.05, 1.73), WOOD, bevel=0.02)
    # An open book on a small lectern invites the reader.
    a.cone(0.06, 0.06, 0.6, (0.0, -1.0, 0), WOOD_DARK, segments=8)
    a.box((0.5, 0.36, 0.05), (0, -1.0, 0.63), WOOD, rot=(0.35, 0, 0))
    lectern = Matrix.Rotation(0.35, 3, "X")
    for side in (-1, 1):
        # Each page rises toward its outer edge, so the book reads as open; lifted so the spine clears the lectern.
        page = lectern @ Matrix.Rotation(-side * 0.12, 3, "Y")
        a.box((0.2, 0.28, 0.025), Vector((0, -1.01, 0.67)) + lectern @ Vector((side * 0.105, 0, 0.009)), CREAM,
              rot=page.to_euler())
    # The bookmark ribbon slips out under the pages and drops off the lectern's front edge.
    a.box((0.015, 0.045, 0.006), Vector((0, -1.0, 0.63)) + lectern @ Vector((0.01, -0.16, 0.028)), BOOK_COLORS[0],
          rot=(0.35, 0, 0))
    a.box((0.015, 0.01, 0.12), (0.01, -1.184, 0.535), BOOK_COLORS[0])
    # A small reading lamp on top of the shelves.
    a.cone(0.07, 0.06, 0.04, (0.6, 0.02, 1.77), COPPER_DARK, segments=8)
    a.sphere(0.06, (0.6, 0.02, 1.87), LAMP, scale=(1, 1, 1.25), segments=10, rings=6)
    a.cone(0.05, 0.0, 0.06, (0.6, 0.02, 1.93), COPPER_DARK, segments=8)
    return a.build()


def workshop():
    a = Asset("workshop")
    footing(a, (1.9, 1.0))
    a.box((1.6, 0.7, 0.1), (0, 0, 0.72), WOOD, bevel=0.02)
    for x in (-0.7, 0.7):
        for y in (-0.26, 0.26):
            a.box((0.1, 0.1, 0.68), (x, y, 0.34), WOOD_DARK)
    a.box((1.4, 0.06, 0.5), (0, 0.33, 1.05), WOOD_DARK)
    a.box((0.36, 0.2, 0.1), (-0.35, 0, 0.82), IRON, bevel=0.02)
    a.box((0.2, 0.14, 0.1), (-0.35, 0, 0.92), IRON)
    a.box((0.5, 0.2, 0.08), (-0.35, 0, 1.01), IRON, bevel=0.02)
    a.cone(0.022, 0.022, 0.4, (0.25, -0.05, 0.8), WOOD_DARK, rot=(0, 1.2, 0.4), segments=8)
    a.box((0.16, 0.1, 0.1), (0.42, 0.03, 0.93), IRON, rot=(0, 1.2, 0.4), bevel=0.015)
    for x, color in ((0.1, GLOW_YELLOW), (0.3, GLOW_CYAN), (0.5, CORAL)):
        a.box((0.12, 0.03, 0.26), (x, 0.29, 1.08), color)
    a.cone(0.16, 0.2, 0.22, (0.62, -0.1, 0.77), IRON, segments=10)
    # Desk lamp: the arm leans over the work so the bulb hangs under its shade.
    a.cone(0.07, 0.06, 0.03, (-0.72, 0.18, 0.77), IRON, segments=8)
    a.cone(0.014, 0.014, 0.34, (-0.72, 0.18, 0.79), IRON, rot=(0.45, 0, 0), segments=6)
    a.cone(0.1, 0.035, 0.1, (-0.72, 0.02, 1.0), COPPER, segments=10)
    a.sphere(0.04, (-0.72, 0.02, 1.0), LAMP, segments=8, rings=6)
    return a.build()


def console():
    a = Asset("console")
    footing(a, (2.3, 1.0), center=(0.22, 0.03))
    a.box((1.5, 0.7, 0.08), (0, 0, 0.7), SLATE, bevel=0.02)
    for x in (-0.65, 0.65):
        a.box((0.08, 0.6, 0.68), (x, 0, 0.34), SLATE_DARK)
    a.box((1.0, 0.08, 0.62), (0, 0.18, 1.15), SLATE_DARK, bevel=0.03)
    a.box((0.9, 0.02, 0.52), (0, 0.135, 1.15), GLOW_GREEN)
    # Lines of code on the monitor. They sink into the glow's front face (y 0.125) rather than float on it,
    # so no face is coplanar with it and nothing z-fights.
    for z, width in ((1.3, 0.5), (1.2, 0.32), (1.1, 0.6), (1.0, 0.25)):
        a.box((width, 0.006, 0.025), (-0.36 + width / 2, 0.1245, z), SCREEN)
    a.box((0.12, 0.1, 0.16), (0, 0.2, 0.8), SLATE_DARK)
    a.box((0.6, 0.2, 0.03), (0, -0.15, 0.755), SCREEN, bevel=0.01)
    a.box((0.34, 0.6, 0.9), (1.05, 0.05, 0.45), SLATE_DARK, bevel=0.04)
    for i, color in enumerate((GLOW_GREEN, GLOW_CYAN, GLOW_YELLOW)):
        a.sphere(0.03, (1.0 + i * 0.06, -0.255, 0.75), color, segments=8, rings=6)
    return a.build()


def observatory():
    a = Asset("observatory")
    footing(a, (2.1, 2.1), round_base=True, path_from=1.3)
    # Half a segment of turn puts a flat face, not a corner, behind the door and each window.
    a.cone(0.85, 0.8, 0.8, (0, 0, 0), STONE, rot=(0, 0, math.pi / 12), segments=12, smooth=False)
    # Slightly narrower than the drum's flat faces, so the hidden lower half can't poke through them.
    a.sphere(0.77, (0, 0, 0.8), COPPER, scale=(1, 1, 0.88), segments=16, rings=10)
    a.torus(0.8, 0.05, (0, 0, 0.8), COPPER_DARK, major_segments=16, minor_segments=6)
    for angle in (0.0, math.pi / 4, math.pi / 2, 3 * math.pi / 4):
        a.torus(0.77, 0.022, (0, 0, 0.8), COPPER_DARK, rot=(math.pi / 2, 0, angle), scale=(1, 0.88, 1),
                major_segments=10, minor_segments=5, sweep=0.5)
    # Warm windows: one in the dome, two in the drum on either side of the door.
    elevation, heading = 0.55, -math.pi / 2 + 0.75
    a.sphere(0.11, (0.77 * math.cos(elevation) * math.cos(heading), 0.77 * math.cos(elevation) * math.sin(heading),
                    0.8 + 0.68 * math.sin(elevation)), LAMP, scale=(0.3, 1, 1), rot=(0, -elevation, heading),
             segments=10, rings=6)
    for heading in (-math.pi / 2 - 1.1, -math.pi / 2 + 1.1):
        x, y = math.cos(heading), math.sin(heading)
        a.box((0.04, 0.24, 0.3), (0.81 * x, 0.81 * y, 0.45), WOOD_DARK, rot=(0, 0, heading))
        a.box((0.05, 0.17, 0.22), (0.82 * x, 0.82 * y, 0.45), LAMP, rot=(0, 0, heading))
    a.box((0.3, 0.06, 0.5), (0, -0.8, 0.32), WOOD_DARK, bevel=0.02)
    a.sphere(0.025, (0.08, -0.84, 0.32), GOLD, segments=6, rings=4)
    a.cone(0.13, 0.17, 1.1, (0, 0.1, 1.2), GEM_DARK, rot=(0.7, 0, 0), segments=12)
    a.torus(0.17, 0.03, (0, -0.61, 2.04), GOLD, rot=(0.7, 0, 0), major_segments=12, minor_segments=6)
    return a.build()


def campfire():
    a = Asset("campfire")
    for i in range(8):
        angle = 2 * math.pi * i / 8
        a.ico(0.14, (0.5 * math.cos(angle), 0.5 * math.sin(angle), 0.07), STONE, subdivisions=1, scale=(1, 1, 0.7), jitter=0.02)
    for angle in (0.0, 1.05, 2.1):
        a.cone(0.07, 0.07, 0.7, (-0.33 * math.cos(angle), -0.33 * math.sin(angle), 0.07), WOOD_DARK,
               rot=(0, math.pi / 2 - 0.25, angle), segments=8)
    return a.build()


def flame():
    a = Asset("flame")
    a.cone(0.24, 0.0, 0.62, (0, 0, 0.12), FIRE, rot=(0.06, -0.08, 0), segments=7, smooth=False)
    # Side tongues licking outward give the fire a hand-drawn silhouette.
    for angle, height, tilt in ((0.4, 0.42, 0.42), (2.5, 0.36, 0.5), (4.3, 0.3, 0.55)):
        x, y = 0.12 * math.cos(angle), 0.12 * math.sin(angle)
        a.cone(0.12, 0.0, height, (x, y, 0.1), FIRE, rot=(-tilt * math.sin(angle), tilt * math.cos(angle), 0), segments=6,
               smooth=False)
    a.cone(0.14, 0.0, 0.38, (0.03, -0.02, 0.14), FIRE_CORE, segments=6, smooth=False)
    return a.build()


def tree():
    a = Asset("tree")
    a.cone(0.16, 0.1, 0.9, (0, 0, 0), WOOD_DARK, segments=7, smooth=False)
    a.ico(0.62, (0, 0, 1.25), LEAF, subdivisions=1, jitter=0.05)
    a.ico(0.45, (0.35, 0.1, 0.95), LEAF_DARK, subdivisions=1, jitter=0.04)
    a.ico(0.4, (-0.32, -0.12, 1.0), LEAF_DARK, subdivisions=1, jitter=0.04)
    a.ico(0.36, (0.05, 0.05, 1.75), LEAF_LIGHT, subdivisions=1, jitter=0.04)
    # Fruit or blossoms in the biome accent (the petal role), at fixed spots on the crown lobes: (centre, radius,
    # azimuth, elevation).
    for cx, cy, cz, r, az, el in ((0, 0, 1.25, 0.62, -1.9, 0.3), (0, 0, 1.25, 0.62, -0.6, 0.55), (0, 0, 1.25, 0.62, 2.4, 0.2),
                                  (0.35, 0.1, 0.95, 0.45, -0.9, -0.1), (-0.32, -0.12, 1.0, 0.4, -2.6, 0.15),
                                  (0.05, 0.05, 1.75, 0.36, -1.4, 0.5), (0, 0, 1.25, 0.62, 1.0, 0.45)):
        d = Vector((math.cos(el) * math.cos(az), math.cos(el) * math.sin(az), math.sin(el)))
        a.ico(0.065, Vector((cx, cy, cz)) + d * r * 0.98, PETAL, subdivisions=1)
    return a.build()


def pine():
    a = Asset("pine")
    a.cone(0.13, 0.09, 0.5, (0, 0, 0), WOOD_DARK, segments=7, smooth=False)
    for i, (radius, height, z) in enumerate(((0.62, 0.8, 0.4), (0.48, 0.75, 0.95), (0.33, 0.7, 1.5))):
        a.cone(radius, 0.0, height, (0, 0, z), LEAF_DARK if i % 2 else LEAF, segments=8, smooth=False, jitter=0.02)
    return a.build()


def cactus():
    a = Asset("cactus")
    a.cone(0.2, 0.18, 1.1, (0, 0, 0), CACTUS, segments=9)
    a.sphere(0.18, (0, 0, 1.1), CACTUS, segments=10, rings=6)
    for side, z, length in ((1, 0.45, 0.42), (-1, 0.62, 0.34)):
        a.cone(0.1, 0.1, 0.3, (side * 0.17, 0, z), CACTUS, rot=(0, side * math.pi / 2, 0), segments=8)
        a.cone(0.1, 0.09, length, (side * 0.44, 0, z - 0.02), CACTUS, segments=8)
        a.sphere(0.09, (side * 0.44, 0, z - 0.02 + length), CACTUS, segments=8, rings=6)
    a.sphere(0.08, (0.05, -0.05, 1.3), PETAL, scale=(1, 1, 0.6), segments=8, rings=6)
    return a.build()


def mushroom():
    a = Asset("mushroom")
    a.cone(0.16, 0.11, 0.55, (0, 0, 0), CREAM, segments=9)
    a.sphere(0.5, (0, 0, 0.55), CAP, scale=(1, 1, 0.62), segments=14, rings=8)
    for x, y, z, r in ((0.2, -0.2, 0.78, 0.08), (-0.25, 0.05, 0.76, 0.07), (0.05, 0.3, 0.75, 0.06), (-0.05, -0.05, 0.85, 0.06)):
        a.sphere(r, (x, y, z), WHITE, scale=(1, 1, 0.5), segments=8, rings=6)
    a.cone(0.07, 0.05, 0.22, (0.5, 0.25, 0), CREAM, segments=7)
    a.sphere(0.2, (0.5, 0.25, 0.22), CAP, scale=(1, 1, 0.62), segments=10, rings=6)
    return a.build()


def bush():
    a = Asset("bush")
    a.ico(0.36, (0, 0, 0.26), LEAF, subdivisions=1, jitter=0.04)
    a.ico(0.27, (0.3, 0.08, 0.2), LEAF_DARK, subdivisions=1, jitter=0.03)
    a.ico(0.24, (-0.27, -0.1, 0.18), LEAF_LIGHT, subdivisions=1, jitter=0.03)
    return a.build()


def flowers():
    a = Asset("flowers")
    for x, y, height in ((0, 0, 0.3), (0.22, 0.1, 0.24), (-0.18, 0.16, 0.27), (0.08, -0.22, 0.21), (-0.2, -0.14, 0.25)):
        a.cone(0.014, 0.014, height, (x, y, 0), LEAF_DARK, segments=5)
        a.sphere(0.075, (x, y, height), PETAL, scale=(1, 1, 0.55), segments=8, rings=6)
        a.sphere(0.03, (x, y, height + 0.03), POLLEN, segments=6, rings=4)
    return a.build()


def pond():
    a = Asset("pond")
    # The island top is one opaque slab the pond is merely dropped on, so the hollow is faked: a raised
    # bank, water sitting below its crest and a darker middle that reads as depth.
    a.torus(0.8, 0.13, (0, 0, 0.0), DIRT, scale=(1, 1, 0.45), major_segments=16, minor_segments=6)
    a.cone(0.76, 0.76, 0.03, (0, 0, -0.005), WATER, segments=14, smooth=False)
    a.cone(0.42, 0.42, 0.03, (0.05, 0.03, 0.005), WATER_DEEP, segments=10, smooth=False)
    for i in range(7):
        angle = 2 * math.pi * i / 7
        a.ico(0.13 + (i % 2) * 0.04, (0.86 * math.cos(angle), 0.86 * math.sin(angle), 0.06), STONE,
              subdivisions=1, scale=(1, 1, 0.6), jitter=0.02)
    a.sphere(0.13, (0.25, -0.2, 0.03), LEAF, scale=(1, 1, 0.12), segments=8, rings=4)
    # A flower on the lily pad and a clump of cattails on the far bank: (offset, height, lean).
    a.cone(0.05, 0.0, 0.06, (0.25, -0.2, 0.04), PETAL, segments=5, smooth=False)
    for dx, dy, h, lean in ((0.0, 0.0, 0.62, 0.05), (0.09, 0.05, 0.5, 0.18), (-0.07, 0.06, 0.45, -0.15)):
        x, y = -0.62 + dx, 0.5 + dy
        a.cone(0.014, 0.01, h, (x, y, 0.0), LEAF, rot=(0, lean, 0), segments=5, smooth=False)
        tx, tz = x + math.sin(lean) * h * 0.82, math.cos(lean) * h * 0.82
        a.cone(0.032, 0.032, 0.13, (tx, y, tz), DIRT, rot=(0, lean, 0), segments=6)
    return a.build()


def lantern():
    a = Asset("lantern")
    a.cone(0.13, 0.1, 0.12, (0, 0, 0), STONE, segments=6, smooth=False)
    a.cone(0.04, 0.04, 0.75, (0, 0, 0.12), IRON, segments=6)
    a.box((0.22, 0.22, 0.26), (0, 0, 1.0), LAMP, bevel=0.03)
    # An iron cage around the light: corner bars, a tray under it and a finial on the roof.
    for x in (-0.115, 0.115):
        for y in (-0.115, 0.115):
            a.box((0.03, 0.03, 0.28), (x, y, 1.0), IRON)
    a.box((0.27, 0.27, 0.03), (0, 0, 0.86), IRON)
    # Turned square to the box so its eaves cover the cage's corner bars.
    a.cone(0.2, 0.0, 0.16, (0, 0, 1.13), IRON, rot=(0, 0, math.pi / 4), segments=4, smooth=False)
    a.sphere(0.03, (0, 0, 1.31), IRON, segments=6, rings=4)
    return a.build()


def crystal():
    a = Asset("crystal")
    for x, y, height, tilt in ((0, 0, 0.75, 0.0), (0.22, 0.08, 0.5, 0.35), (-0.2, 0.1, 0.42, -0.4), (0.03, -0.2, 0.34, 0.2)):
        a.ico(0.16, (x, y, height / 2), CRYSTAL, subdivisions=1, scale=(0.8, 0.8, height / 0.32), rot=(tilt * 0.6, tilt, 0))
    return a.build()


def snowman():
    a = Asset("snowman")
    a.sphere(0.34, (0, 0, 0.3), SNOW, segments=14, rings=8)
    a.sphere(0.25, (0, 0, 0.76), SNOW, segments=12, rings=8)
    a.cone(0.045, 0.0, 0.22, (0, -0.24, 0.78), CARROT, rot=(math.pi / 2, 0, 0), segments=6)
    for x in (-0.09, 0.09):
        a.sphere(0.03, (x, -0.21, 0.86), INK, segments=6, rings=4)
    a.torus(0.19, 0.045, (0, 0, 0.58), PETAL, major_segments=14, minor_segments=6)
    return a.build()


def palm():
    a = Asset("palm")
    for i in range(4):
        a.cone(0.11 - i * 0.012, 0.1 - i * 0.012, 0.42, (i * 0.06, 0, i * 0.4), WOOD, rot=(0, 0.15, 0), segments=7, smooth=False)
    top = (0.26, 0, 1.62)
    for i in range(6):
        angle = 2 * math.pi * i / 6
        a.sphere(1.0, (top[0] + 0.42 * math.cos(angle), 0.42 * math.sin(angle), top[2] - 0.08), LEAF,
                 scale=(0.5, 0.14, 0.05), rot=(0, 0.45, angle), segments=8, rings=4)
    for x, y in ((0.08, 0.06), (-0.07, 0.05), (0.0, -0.09)):
        a.sphere(0.07, (top[0] + x, y, top[2] - 0.12), WOOD_DARK, segments=6, rings=4)
    return a.build()


def pumpkin():
    a = Asset("pumpkin")
    for x, y, r in ((0, 0, 0.24), (0.36, 0.1, 0.17), (-0.1, 0.34, 0.14)):
        # A ring of overlapping lobes gives the ribs; the core fills the gaps between them. Centred low
        # enough that the lobes' bottoms reach the ground.
        a.sphere(r * 0.7, (x, y, r * 0.74), CARROT, segments=10, rings=6)
        for k in range(8):
            th = 2 * math.pi * k / 8
            a.sphere(r * 0.55, (x + 0.42 * r * math.cos(th), y + 0.42 * r * math.sin(th), r * 0.74), CARROT,
                     scale=(1.0, 0.7, 1.35), rot=(0, 0, th), segments=8, rings=6)
        a.cone(0.025, 0.02, 0.08, (x, y, r * 1.4), LEAF_DARK, segments=5)
    return a.build()


def cairn():
    a = Asset("cairn")
    for z, r in ((0.12, 0.3), (0.38, 0.23), (0.58, 0.17), (0.73, 0.11)):
        a.ico(r, (0.02 * z, -0.02 * z, z), STONE, subdivisions=1, scale=(1, 1, 0.6), jitter=0.02)
    return a.build()


def flag():
    """The cloth is white so the app can dye it in the colour of the CLI running the session."""
    a = Asset("flag")
    a.cone(0.035, 0.03, 1.7, (0, 0, 0), WOOD_DARK, segments=6)
    a.sphere(0.06, (0, 0, 1.72), GOLD, segments=8, rings=6)
    # A swallowtail pennant drooping slightly from the pole. The baked ripple stays small and every column is kept:
    # the app's flutter bends the cloth along x on top of it.
    steps, notch = 7, 0.16
    tip = 0.03 + 0.74
    cols = []
    for i in range(steps + 1):
        u = i / steps
        x = 0.03 + 0.74 * u
        y = 0.02 * math.sin(u * 7.5) * u
        sag = 0.03 * u
        # The notch is deeper than one column, so the middle row of the columns before it steps back too and
        # no quad folds over itself.
        middle = min(x, tip - notch - 0.01 * (steps - i))
        cols.append([(x, y, 1.27 + sag), (middle, y, 1.45 + sag * 0.5), (x, y, 1.63)])
    a.sheet(cols, 0.025, material("cloth", "#ffffff"))
    return a.build()


def stump():
    a = Asset("stump")
    a.cone(0.3, 0.25, 0.3, (0, 0, 0), WOOD_DARK, segments=9, smooth=False, jitter=0.02)
    a.cone(0.22, 0.22, 0.02, (0, 0, 0.3), WOOD, segments=9, smooth=False)
    a.ico(0.1, (0.3, 0.1, 0.06), CAP, subdivisions=1, scale=(1, 1, 0.7))
    return a.build()


def rock():
    a = Asset("rock")
    a.ico(0.38, (0, 0, 0.2), ROCK, subdivisions=1, scale=(1.2, 1, 0.75), jitter=0.05)
    a.ico(0.22, (0.36, 0.1, 0.12), ROCK_DARK, subdivisions=1, jitter=0.04)
    return a.build()


def cloud():
    a = Asset("cloud")
    for x, y, z, r in ((0, 0, 0, 1.0), (1.0, 0.1, -0.1, 0.75), (-1.0, -0.1, -0.15, 0.7), (0.4, 0.2, 0.45, 0.65), (1.7, 0, -0.25, 0.45)):
        a.ico(r, (x, y, z), WHITE, subdivisions=2, smooth=True, scale=(1, 0.8, 0.7))
    return a.build()


def puffs(name, layout):
    """Another cloud from the same soft puffs, so the sky is not one shape copied over and over."""
    a = Asset(name)
    for x, y, z, r in layout:
        a.ico(r, (x, y, z), WHITE, subdivisions=2, smooth=True, scale=(1, 0.8, 0.7))
    return a.build()


def cloud_long():
    # A thin streak, low and stretched.
    return puffs("cloud_long", ((0, 0, 0, 0.7), (1.0, 0.05, -0.05, 0.6), (-1.0, 0, 0.05, 0.62), (1.9, 0.1, -0.1, 0.45),
                                (-1.9, -0.05, 0, 0.42), (2.6, 0.05, -0.15, 0.3), (0.4, -0.1, 0.25, 0.5)))


def cloud_tall():
    # A heaped cumulus with a second tier on top.
    return puffs("cloud_tall", ((0, 0, 0, 1.0), (0.9, 0, -0.1, 0.75), (-0.85, -0.05, 0.05, 0.7), (0.2, 0, 0.6, 0.85),
                                (-0.3, 0, 1.15, 0.6), (0.45, 0.05, 1.05, 0.5)))


def cloud_small():
    # A lone tuft of two or three puffs.
    return puffs("cloud_small", ((0, 0, 0, 0.6), (0.6, 0.05, -0.05, 0.45), (-0.45, -0.05, -0.1, 0.4)))


def cloud_wide():
    # Broad and lumpy, two rows deep.
    return puffs("cloud_wide", ((0, 0, 0, 0.85), (1.1, 0.3, -0.05, 0.7), (-1.1, -0.2, -0.05, 0.75), (0.5, -0.6, 0.1, 0.6),
                                (-0.6, 0.55, 0.15, 0.55), (1.9, 0, -0.2, 0.45), (-1.8, 0.2, -0.2, 0.4), (0.1, 0.2, 0.55, 0.55)))


# ---------------------------------------------------------------- ambient occlusion
# Baked into a colour attribute that three.js multiplies into the base colour (GLTFLoader turns on
# vertexColors for any primitive carrying COLOR_0). Every mesh gets the attribute, white where no AO is
# wanted: the app's dye() shares one recoloured material per name across meshes, and a vertex-colour
# material on geometry without colours renders black.

UNLIT_AO = {"sun", "moon", "cloud", "cloud_long", "cloud_tall", "cloud_small", "cloud_wide", "flame", "liquid"}
AIRBORNE = {"crown", "wizard_hat", "wreath", "beret", "sprout", "headphones", "propeller", "saturn_ring", "bolt",
            "neon_rings", "parachute"}
AO_FLOOR = 0.55
AO_RAYS = 24
# Below this height the island rock darkens and cools toward its tip, so islands read as hanging in deep air.
GRADIENT_TOP = -1.0
GRADIENT_DEPTH = 0.4
GRADIENT_TINT = (0.92, 0.94, 1.0)
# Flat facets of these materials each get a slightly different value: the hand-painted low-poly look.
FACET_TINT = {"rock", "rock_dark", "stone", "leaf", "leaf_dark", "leaf_light", "wood_dark", "dirt", "cactus"}
FACET_DEPTH = 0.06
# Foliage crowns are darker underneath, as if lit by the sky.
CROWNS = {"tree", "pine", "bush", "palm"}
CROWN_LEAVES = {"leaf", "leaf_dark", "leaf_light"}
CROWN_BASE = 0.86


def _hemisphere(count):
    """Fixed cosine-weighted directions around +Z, so the bake is deterministic and needs no weighting."""
    golden = math.pi * (3 - math.sqrt(5))
    dirs = []
    for i in range(count):
        u = (i + 0.5) / count
        r = math.sqrt(u)
        dirs.append(Vector((r * math.cos(i * golden), r * math.sin(i * golden), math.sqrt(1 - u))))
    return dirs


def bake_ao(obj):
    from mathutils.bvhtree import BVHTree

    mesh = obj.data
    attr = mesh.color_attributes.new("Color", "FLOAT_COLOR", "CORNER")
    mesh.color_attributes.active_color = attr
    values = [1.0] * (len(mesh.loops) * 4)
    name = obj.name
    if name in UNLIT_AO or not mesh.polygons:
        attr.data.foreach_set("color", values)
        return
    if name in EYE_INK:
        # bmesh keeps vertex order through to_mesh, so the eyeball is the leading vertices; the catchlights stay white.
        ink = INK.diffuse_color[:3]
        for li, loop in enumerate(mesh.loops):
            if loop.vertex_index < EYE_INK[name]:
                values[li * 4 : li * 4 + 3] = ink
        attr.data.foreach_set("color", values)
        return

    zs = [v.co.z for v in mesh.vertices]
    span = max(max(v.co[i] for v in mesh.vertices) - min(v.co[i] for v in mesh.vertices) for i in range(3))
    reach = min(max(span * 0.2, 0.08), 0.9)
    # Props stand on the island top, so an invisible floor at z=0 darkens their feet.
    grounded = not (name.startswith(("island", "head_")) or name in AIRBORNE) and min(zs) > -0.05
    tree = BVHTree.FromPolygons([v.co for v in mesh.vertices], [p.vertices for p in mesh.polygons])
    hemisphere = _hemisphere(AO_RAYS)
    eps = reach * 0.01 + 1e-4

    def occlusion(origin, normal):
        turn = normal.to_track_quat("Z", "Y")
        blocked = 0.0
        for d in hemisphere:
            direction = turn @ d
            hit = tree.ray_cast(origin, direction, reach)
            dist = hit[3] if hit[0] is not None else None
            if grounded and direction.z < -1e-4 and origin.z > 0:
                floor = -origin.z / direction.z
                if floor < reach and (dist is None or floor < dist):
                    dist = floor
            if dist is not None:
                blocked += 1.0 - dist / reach
        return blocked / len(hemisphere)

    island = name.startswith("island_")
    bottom = min(zs)
    # Characters keep clean flat colours: provider hues must stay exact.
    facets = not (name.startswith(("head_", "body_")) or name in AIRBORNE)
    materials = [mat.name if mat else "" for mat in mesh.materials]
    crown = None
    if name in CROWNS:
        leaf_z = [mesh.vertices[mesh.loops[li].vertex_index].co.z for poly in mesh.polygons
                  if materials[poly.material_index] in CROWN_LEAVES for li in poly.loop_indices]
        crown = (min(leaf_z), max(max(leaf_z) - min(leaf_z), 1e-6))

    smooth_cache = {}
    for poly in mesh.polygons:
        center = poly.center
        mat = materials[poly.material_index]
        # Hashed from the face centre, so every corner of a facet gets the same factor; rounded so float noise
        # between builds can't reshuffle the facets.
        facet = 1.0
        if facets and not poly.use_smooth and mat in FACET_TINT:
            facet = 1.0 - FACET_DEPTH * hashed(*(round(c, 3) for c in center))
        for li in poly.loop_indices:
            vi = mesh.loops[li].vertex_index
            co = mesh.vertices[vi].co
            if poly.use_smooth:
                if vi not in smooth_cache:
                    n = mesh.vertices[vi].normal
                    smooth_cache[vi] = occlusion(co + n * eps, n)
                occ = smooth_cache[vi]
            else:
                # Pull the origin slightly into its face so rays don't graze the neighbouring faces.
                n = poly.normal
                occ = occlusion(co.lerp(center, 0.05) + n * eps, n)
            shade = (1.0 - (1.0 - AO_FLOOR) * min(1.0, occ * 1.6)) * facet
            if crown and mat in CROWN_LEAVES:
                shade *= CROWN_BASE + (1.0 - CROWN_BASE) * min(1.0, max(0.0, (co.z - crown[0]) / crown[1]))
            rgb = (shade, shade, shade)
            if island and co.z < GRADIENT_TOP:
                k = min(1.0, (GRADIENT_TOP - co.z) / max(GRADIENT_TOP - bottom, 1e-6)) ** 0.8
                rgb = tuple(shade * (1.0 - GRADIENT_DEPTH * k) * (1.0 + (tint - 1.0) * k) for tint in GRADIENT_TINT)
            values[li * 4 : li * 4 + 3] = rgb
    attr.data.foreach_set("color", values)


def show_vertex_colors():
    """Preview only: multiplies the baked AO into each material, as three.js does. The export stays untouched."""
    for mat in bpy.data.materials:
        if not mat.node_tree:
            continue
        nodes, links = mat.node_tree.nodes, mat.node_tree.links
        bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            continue
        ao = nodes.new("ShaderNodeVertexColor")
        ao.layer_name = "Color"
        multiply = nodes.new("ShaderNodeVectorMath")
        multiply.operation = "MULTIPLY"
        multiply.inputs[1].default_value = bsdf.inputs["Base Color"].default_value[:3]
        links.new(ao.outputs["Color"], multiply.inputs[0])
        links.new(multiply.outputs[0], bsdf.inputs["Base Color"])


# ---------------------------------------------------------------- scene


def render_preview(name, location, target, ortho_scale):
    scene = bpy.context.scene
    cam_data = bpy.data.cameras.new(name)
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = ortho_scale
    cam = bpy.data.objects.new(name, cam_data)
    scene.collection.objects.link(cam)
    cam.location = location
    cam.rotation_euler = (Vector(target) - Vector(location)).to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam
    scene.render.filepath = str(PREVIEW_DIR / f"{name}.png")
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(cam)


def setup_preview_lighting():
    scene = bpy.context.scene
    for engine in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT", "BLENDER_WORKBENCH"):
        try:
            scene.render.engine = engine
            break
        except TypeError:
            continue
    scene.render.resolution_x = 1400
    scene.render.resolution_y = 800
    world = bpy.data.worlds.new("sky")
    try:
        world.use_nodes = True
    except Exception:
        pass
    background = world.node_tree.nodes.get("Background")
    background.inputs["Color"].default_value = srgb("#bfe3ff")
    background.inputs["Strength"].default_value = 1.0
    scene.world = world
    sun_data = bpy.data.lights.new("sun", "SUN")
    sun_data.energy = 3.0
    sun = bpy.data.objects.new("sun", sun_data)
    sun.rotation_euler = (0.9, 0.0, 0.6)
    scene.collection.objects.link(sun)
    return sun


def main():
    builders = [
        head_claude, head_gpt, head_gemini, head_other,
        body_claude, body_codex, body_antigravity, crown, mini, parachute, jar, liquid, sun, moon,
        wizard_hat, wreath, beret, sprout, headphones, propeller, saturn_ring, bolt, neon_rings,
        island_a, island_b, island_c, island_d, library, workshop, console, observatory, campfire, flame,
        tree, pine, cactus, mushroom, bush, flowers, pond, lantern, crystal, snowman, stump, palm, pumpkin, cairn, flag, rock, cloud,
        cloud_long, cloud_tall, cloud_small, cloud_wide,
    ]
    objects = {fn.__name__: fn() for fn in builders}
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH":
            bake_ao(obj)

    GLB_PATH.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(GLB_PATH), export_format="GLB", export_apply=True, export_yup=True,
        export_cameras=False, export_lights=False, export_animations=False,
        export_vertex_color="ACTIVE", export_all_vertex_colors=False,
    )
    print(f"Exported {len(objects)} assets to {GLB_PATH}")

    if "--preview" not in sys.argv:
        return

    # Lay the assets out as they appear in the app; done after export so the GLB keeps clean origins.
    lineup = [("body_claude", "head_claude"), ("body_codex", "head_gpt"), ("body_antigravity", "head_gemini"), ("body_claude", "head_other")]
    for i, (body, head) in enumerate(lineup):
        x = (i - 1.5) * 1.3
        if i == 3:
            copy = objects[body].copy()
            bpy.context.scene.collection.objects.link(copy)
            copy.location = (x, -20, 0)
        else:
            objects[body].location = (x, -20, 0)
        objects[head].location = (x, -20, 0.70)
    objects["mini"].location = (3.4, -20, 0)
    objects["jar"].location = (5, -20, 0)
    objects["sun"].location = (30, -20, 0)
    objects["moon"].location = (34, -20, 0)
    objects["liquid"].location = (6, -20, 0)
    objects["parachute"].location = (-1.95, -20, 1.6)

    for i, name in enumerate(("island_b", "island_c", "island_d")):
        objects[name].location = (-30 - i * 14, 30, 0)
    for i, name in enumerate(("pine", "cactus", "mushroom", "bush", "flowers", "pond", "lantern", "crystal", "snowman", "stump", "palm", "pumpkin", "cairn", "flag")):
        objects[name].location = (-4.5 + i * 1.0, -24, 0)
    objects["library"].location = (0, 3.4, 0)
    objects["workshop"].location = (3.4, 0, 0)
    objects["workshop"].rotation_euler = (0, 0, -math.pi / 2)
    objects["console"].location = (-3.4, 0, 0)
    objects["console"].rotation_euler = (0, 0, math.pi / 2)
    objects["observatory"].location = (0, -3.3, 0)
    objects["observatory"].rotation_euler = (0, 0, math.pi)
    objects["flame"].location = (0, 0, 0)
    objects["tree"].location = (3.0, 3.0, 0)
    objects["rock"].location = (-3.0, 2.9, 0)
    objects["cloud"].location = (-7, 2, 2)
    for i, name in enumerate(("cloud_long", "cloud_tall", "cloud_small", "cloud_wide")):
        objects[name].location = (-7 - (i + 1) * 5, 2, 2)

    lineup_models = [
        ("body_claude", "head_claude", "wizard_hat", 0.79), ("body_claude", "head_claude", "wreath", 0.79),
        ("body_claude", "head_claude", "beret", 0.79), ("body_claude", "head_claude", "sprout", 0.79),
        ("body_codex", "head_gpt", "crown", 0.71), ("body_codex", "head_gpt", "headphones", 0.71),
        ("body_codex", "head_gpt", "propeller", 0.71),
        ("body_antigravity", "head_gemini", "saturn_ring", 0.83), ("body_antigravity", "head_gemini", "bolt", 0.83),
        ("body_antigravity", "head_gemini", "neon_rings", 0.83),
    ]
    for i, (body, head, accessory, top) in enumerate(lineup_models):
        x = (i - 4.5) * 1.25
        for name, z in ((body, 0), (head, 0.70)):
            copy = objects[name].copy()
            bpy.context.scene.collection.objects.link(copy)
            copy.location = (x, -60, z)
            for child in objects[name].children:
                eye = child.copy()
                bpy.context.scene.collection.objects.link(eye)
                eye.parent = copy
        objects[accessory].location = (x, -60, 0.70 + top)

    show_vertex_colors()
    setup_preview_lighting()
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    render_preview("islands", (-44.0, 0.0, -7.0), (-44, 30, -3.5), 46.0)
    render_preview("stations", (3.0, 1.0, 3.2), (0, -3.3, 0.8), 6.0)
    render_preview("lamps", (-1.0, -1.0, 3.5), (2.0, 2.0, 1.0), 6.5)
    render_preview("characters", (3.0, -27.0, 3.0), (0, -20, 0.6), 6.0)
    render_preview("world", (11.0, -13.0, 10.0), (0, 0, -1.2), 16.0)
    render_preview("decor", (2.0, -32.0, 4.0), (2.0, -24, 0.6), 15.5)
    render_preview("models", (2.5, -70.0, 3.2), (0, -60, 0.8), 13.5)
    bpy.ops.wm.save_as_mainfile(filepath=str(BLEND_PATH))


main()
