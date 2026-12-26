"""
Build the ATR 42-600 in metres. Run in a clean Blender session:
  Blender -b -t 4 --factory-startup -P tools/atr42-build.py -P tools/atr42-rig.py -- --save assets/models/atr42.blend
  Blender -b --factory-startup assets/models/atr42.blend -P tools/export-aircraft.py -- atr42 src/flight/models/atr42.json

Stations run aft from the nose, breadth is positive to port, height is above the
runway. Dimensions and three-view from the manufacturer's PW127M factsheet:
https://www.atr-aircraft.com/wp-content/uploads/2020/07/Factsheets_-_ATR_42-600.pdf
"""
import math
import os
import sys

import bmesh
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

NAME = 'ATR 42-600'
CG, HEIGHT = 9.6, 2.12
PAINT = ['Pearl_F5F6F5', 'Shade_D2DAE3', 'Navy_113356', 'Gold_F2C400', 'Glass_142332',
         'Sky_30516B', 'Alloy_9CAEBB', 'Titanium_546274', 'Core_17191C', 'Lagoon_00ADB1']
WHITE, SHADE, NAVY, GOLD, GLASS, SKY, ALLOY, METAL, BLACK, TEAL = range(len(PAINT))
BODY, WING, STAB, FIN, ENGINE, FLAP, AILERON, ELEVATOR, RUDDER, SPOILER = range(10)


def P(s, x, h):
    return Vector((x, s - CG, h - HEIGHT))


# Width, leading edge, chord, height and full thickness.
WING_ROOT = (0.45, 8.74, 2.74, 3.47, 0.42)
WING_KINK = (4.6, 8.74, 2.74, 3.47, 0.39)
WING_TIP = (12.285, 9.44, 1.13, 3.76, 0.12)
STAB_ROOT = (0.06, 20.13, 2.54, 6.94, 0.25)
STAB_TIP = (3.65, 21.22, 1.45, 6.94, 0.11)
FIN_ROOT = (2.75, 17.76, 3.62, 0, 0.42)
FIN_TIP = (7.59, 21.36, 1.31, 0, 0.16)
HINGE, BRAKE = 0.735, 0.57
FLAP_SPAN, OUTER_SPAN = (1.31, 4.57), (4.65, 8.93)
AIL_SPAN, ELEV_SPAN = (8.98, 12.01), (0.28, 3.56)
PROP_S, PROP_H, ENGINE_X = 6.65, 2.8, 4.05


def section(root, tip, w):
    if root == WING_ROOT:
        if w <= WING_KINK[0]:
            tip = WING_KINK
        else:
            root = WING_KINK
    u = (w - root[0]) / (tip[0] - root[0])
    return tuple(a + u * (b - a) for a, b in zip(root, tip))


def point(row, sg, fraction, offset=0):
    w, s, chord, h, thickness = row
    return P(s + fraction * chord, sg * w, h + offset * thickness)


def build(material):
    bm = bmesh.new()
    comp = bm.faces.layers.int.new('comp')

    def patch(points, colour, kind=BODY):
        f = bm.faces.new([bm.verts.new(v) for v in points])
        f.material_index, f[comp] = colour, kind

    def solid(rows, colours, kind=BODY, caps=(WHITE, WHITE)):
        """Closed loft with independent vertices at assembly seams."""
        rings = [[bm.verts.new(v) for v in row] for row in rows]
        faces = []
        for i, (a, b) in enumerate(zip(rings, rings[1:])):
            for j in range(len(a)):
                k = (j + 1) % len(a)
                f = bm.faces.new((a[j], a[k], b[k], b[j]))
                f.material_index = colours(i, j) if callable(colours) else colours[j]
                faces.append(f)
        for r, col in zip((rings[0], rings[-1]), caps):
            f = bm.faces.new(r)
            f.material_index = col
            faces.append(f)
        for f in faces:
            f[comp] = kind
        bmesh.ops.recalc_face_normals(bm, faces=faces)

    # The lagoon stripe rises over the navy belly towards the tail cone.
    # Station, keel, crown, half-width and waterline as a fraction of radius.
    stations = [
        (0, 1.49, 1.56, 0.045, -0.08), (0.16, 1.25, 1.77, 0.32, -0.13),
        (0.54, 1.04, 1.96, 0.62, -0.18), (1.27, 0.85, 2.19, 0.92, -0.26),
        (1.84, 0.75, 2.64, 1.13, -0.31), (2.4, 0.71, 3.11, 1.23, -0.35),
        (3.17, 0.7, 3.39, 1.285, -0.38), (6.3, 0.7, 3.39, 1.285, -0.42),
        (13.5, 0.7, 3.39, 1.285, -0.42), (15.55, 0.74, 3.38, 1.27, -0.31),
        (17.7, 1.13, 3.29, 1.05, -0.12), (19.9, 1.79, 3.12, 0.68, 0.13),
        (21.6, 2.29, 2.99, 0.36, 0.26), (22.54, 2.61, 2.88, 0.14, 0.33)]
    rings = []
    for s, low, top, width, stripe in stations:
        hc, r = (top + low) / 2, (top - low) / 2
        levels = [-1, -0.93, -0.72, stripe - 0.06, stripe, stripe + 0.12,
                  max(0, stripe + 0.15), max(0.29, stripe + 0.19), 0.65, 0.86, 0.966, 1]
        half = [P(s, width * math.sqrt(1 - z*z), hc + r*z) for z in levels]
        rings.append(half + [Vector((-p.x, p.y, p.z)) for p in half[-2:0:-1]])
    bands = [NAVY]*3 + [WHITE, TEAL] + [WHITE]*6
    solid(rings, bands + bands[::-1], caps=(WHITE, METAL))
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.normal_update()
    skin = BVHTree.FromBMesh(bm)

    for sg in (1, -1):
        def side(s, h, distance=0.014):
            p = skin.ray_cast(P(s, sg * 2, h), Vector((-sg, 0, 0)))[0]
            return p + Vector((sg * distance, 0, 0))

        def panel(points, col):
            patch(points if sg > 0 else points[::-1], col)

        # The windscreens wrap from the centre post to the side windows.
        # Each column runs from the sill to the brow, at an angle from vertical.
        def glass(s, angle):
            a = math.radians(angle)
            d = Vector((sg * math.sin(a), 0, math.cos(a)))
            return skin.ray_cast(P(s, 0, 1.6) + 2*d, -d)[0] + 0.028*d

        columns = [(1.32, 2, 1.94, 2), (1.36, 37, 1.96, 23), (1.52, 55, 2.04, 37),
                   (1.59, 57, 2.1, 39), (2.05, 68, 2.43, 51), (2.47, 71, 2.7, 57),
                   (2.53, 71, 2.76, 57), (3.08, 68, 3.02, 60)]
        for i, (left, right) in enumerate(zip(columns, columns[1:])):
            if i in (2, 5):
                continue
            rows = []
            for v in (0, 0.5, 1):
                s, a, t, b = [x + v*(y-x) for x, y in zip(left, right)]
                rows.append([glass(s + u*(t-s), a + u*(b-a)) for u in (0, 0.25, 0.5, 0.75, 1)])
            for a, b in zip(rows, rows[1:]):
                for j in range(4):
                    panel([a[j], b[j], b[j+1], a[j+1]], GLASS if j < 2 else SKY)

        def window(s, h, w, r):
            def loop(t):
                return [side(s + u*(w-t), h + v*(r-t), 0.014) for u, v in
                        [(-0.7, -1), (0.7, -1), (1, -0.72), (1, 0), (1, 0.72), (0.7, 1),
                         (-0.7, 1), (-1, 0.72), (-1, 0), (-1, -0.72)]]
            outer, inner = loop(0), loop(0.024)
            for j in range(len(outer)):
                panel([outer[j-1], outer[j], inner[j], inner[j-1]], ALLOY)
                panel([inner[j-1], inner[j], side(s, h+0.07, 0.027)], SKY if j in (5, 6, 7) else GLASS)

        for i in range(14):
            window(6.43 + 0.586*i, 2.33, 0.154, 0.208)

        # Large forward cargo hatch to port, exits and rear boarding door.
        doors = [(5.92, 0.29, 1.77, 2.75), (15.27, 0.39, 1.18, 2.86)]
        if sg > 0:
            doors.append((4.33, 0.82, 1.13, 2.83))
        for s, w, lo, hi in doors:
            for sign in (-1, 1):
                x = s + sign*w
                heights = [lo + (hi-lo)*i/12 for i in range(13)]
                for a, b in zip(heights, heights[1:]):
                    panel([side(x-0.012, a), side(x+0.012, a), side(x+0.012, b), side(x-0.012, b)], METAL)
                z = hi if sign > 0 else lo
                panel([side(s-w, z-0.012), side(s+w, z-0.012), side(s+w, z+0.012), side(s-w, z+0.012)], METAL)
            panel([side(s-0.1, 1.94), side(s+0.1, 1.94), side(s+0.1, 1.99), side(s-0.1, 1.99)], METAL)

        # Wing and tailplane. Split the solids at the actual hinge lines,
        # including a shallow step under each spoiler.
        for root, tip, kind, spans in [
                (WING_ROOT, WING_TIP, WING, [(FLAP_SPAN, FLAP), (OUTER_SPAN, FLAP), (AIL_SPAN, AILERON)]),
                (STAB_ROOT, STAB_TIP, STAB, [(ELEV_SPAN, ELEVATOR)])]:
            cuts = [root[0]] + [w for span, _ in spans for w in span] + [tip[0]]
            for a, b in zip(cuts, cuts[1:]):
                moving = next((k for span, k in spans if span == (a, b)), None)
                ends = [section(root, tip, w) for w in (a, b)]
                def foil(profile, cols, part):
                    solid([[point(row, sg, f, z) for f, z in profile] for row in ends], cols, part)
                upper = [(0, 0), (0.055, 0.32), (0.3, 0.55)]
                bottom = [(0.3, -0.45), (0.055, -0.29)]
                spoiler = (a, b) == OUTER_SPAN
                if spoiler:
                    foil([(BRAKE, 0.39), (0.718, 0.27), (0.718, 0.14), (BRAKE, 0.26)],
                         [SHADE, METAL, METAL, ALLOY], SPOILER)
                    upper += [(BRAKE, 0.39), (BRAKE, 0.235), (0.718, 0.115), (0.718, 0.27)]
                if moving:
                    edge = [(HINGE, 0.25), (HINGE, -0.17)]
                    foil([(HINGE+0.003, 0.245), (1, 0), (HINGE+0.003, -0.165)], [WHITE, SHADE, ALLOY], moving)
                else:
                    edge = [(1, 0)]
                foil(upper + edge + bottom, [BLACK, WHITE] + ([WHITE, ALLOY, METAL, ALLOY, WHITE]
                     if spoiler else [WHITE]) + ([ALLOY] if moving else []) + [SHADE, SHADE, ALLOY], kind)

        # Main gear sponsons, the wing centre fairing and flap track canoes.
        angles = [k*math.pi/6 for k in range(12)]

        def pod(x, stations, colours, kind=BODY, caps=(WHITE, WHITE)):
            solid([[P(s, sg*x + w*math.cos(a), h+r*math.sin(a)) for a in angles]
                   for s, h, w, r in stations], lambda i, j: colours[i], kind, caps)

        pod(1.25, [(7.1, 1.21, 0.18, 0.1), (8.44, 1.16, 0.53, 0.38),
                   (9.96, 1.14, 0.89, 0.5), (11.12, 1.14, 0.89, 0.5),
                   (12.68, 1.16, 0.52, 0.36), (14.4, 1.25, 0.12, 0.08)],
            [NAVY]*5, caps=(NAVY, NAVY))
        for w in (2.36, 5.89, 8.51):
            _, le, c, h, t = section(WING_ROOT, WING_TIP, w)
            pod(w, [(le+c*f, h-t*0.33, r, r*1.4) for f, r in
                    [(0.47, 0.05), (0.72, 0.1), (1.08, 0.023)]], [SHADE, SHADE], WING)

        # PW127M nacelle, recessed chin intake, exhaust and spinner.
        pod(ENGINE_X, [(6.87, 2.8, 0.34, 0.34), (7.04, 2.76, 0.49, 0.5),
                       (7.48, 2.83, 0.57, 0.7), (8.46, 2.96, 0.6, 0.73),
                       (9.78, 3.05, 0.55, 0.61), (10.66, 3.13, 0.42, 0.39),
                       (11.04, 3.17, 0.3, 0.24)],
            [ALLOY, TEAL, TEAL, WHITE, SHADE, METAL], ENGINE, (BLACK, BLACK))
        pod(ENGINE_X, [(7.18, 2.29, 0.266, 0.137), (7.04, 2.29, 0.29, 0.15),
                       (7, 2.29, 0.34, 0.2), (7.56, 2.37, 0.44, 0.24)],
            [BLACK, ALLOY, TEAL], ENGINE, (BLACK, TEAL))
        pod(ENGINE_X, [(6.09, 2.8, 0.04, 0.04), (6.26, 2.8, 0.19, 0.19),
                       (6.58, 2.8, 0.29, 0.29), (6.84, 2.8, 0.32, 0.32),
                       (6.91, 2.8, 0.3, 0.3)], [METAL, BLACK, BLACK, ALLOY], ENGINE, (METAL, BLACK))

        # Six swept blades, pitched at the root and washed out towards the yellow tips.
        for blade in range(6):
            a = blade*math.pi/3 + sg*0.14
            def blade_edge(r, sweep, chord, twist):
                return [P(PROP_S+d*twist, sg*ENGINE_X+r*math.sin(a)+(sweep+d*chord)*math.cos(a),
                          PROP_H+r*math.cos(a)-(sweep+d*chord)*math.sin(a)) for d in (-1, 1)]
            rows = [blade_edge(*row) for row in [(0.23, 0, 0.083, 0.084), (1.21, -0.055, 0.163, 0.071),
                                                  (1.75, 0.018, 0.106, 0.041), (1.96, 0.095, 0.038, 0.023)]]
            for i, (u, v) in enumerate(zip(rows, rows[1:])):
                face = u + v[::-1]
                for points in (face, face[::-1]):
                    patch(points, GOLD if i == 2 else BLACK, ENGINE)

    solid([[P(s, w*math.cos(a), h+r*math.sin(a)) for a in angles]
           for s, h, w, r in [(7.42, 3.22, 0.5, 0.12), (8.85, 3.35, 1.23, 0.39),
                              (10.34, 3.38, 1.18, 0.34), (12.69, 3.19, 0.55, 0.18)]], [WHITE]*12)

    # Dorsal fillet, fin, separate rudder and T-tail bullet.
    solid([[P(s, 0, h), P(s+0.63, d, h), P(te, 0, h), P(s+0.63, -d, h)]
           for s, h, te, d in [(13.55, 3.26, 21.1, 0.23), (17.7, 3.92, 20.8, 0.15),
                              (19.53, 5.29, 20.4, 0.053)]], [WHITE]*4, FIN)

    def vertical(row, f, offset):
        h, s, c, _, t = row
        return P(s+c*f, t*offset, h)

    # Carry the diagonal bands across the rudder and fin in the neutral pose.
    rows = [section(FIN_ROOT, FIN_TIP, h) for h in (2.75, 3.61, 4.09, 4.31, 7.59)]
    colours = [WHITE, TEAL, GOLD, NAVY]
    for kind, outline in [(FIN, [(0, 0), (0.27, 0.5), (0.68, 0.27), (0.68, -0.27), (0.27, -0.5)]),
                          (RUDDER, [(0.683, 0.26), (1, 0), (0.683, -0.26)])]:
        solid([[vertical(row, f, d) for f, d in outline] for row in rows],
              lambda i, j: colours[i], kind, (WHITE, NAVY))
    solid([[P(s, w*math.cos(a), h+w*math.sin(a)) for a in angles]
           for s, h, w in [(19.94, 6.94, 0.047), (20.63, 7, 0.21), (21.34, 7.02, 0.25),
                           (22.63, 6.98, 0.065)]], [NAVY]*12, FIN, (NAVY, NAVY))

    # A yellow sun over two breaking waves on each face of the fin.
    for sg in (-1, 1):
        def mark(s, h):
            row = section(FIN_ROOT, FIN_TIP, h)
            # Tangent plane at the thickest part of each section.
            return P(s, sg*(0.5*row[4] + 0.013), h)
        patch([mark(20.66 + 0.36*math.cos(sg*a), 5.79 + 0.36*math.sin(sg*a)) for a in angles], GOLD, FIN)
        for h, colour in [(5.41, WHITE), (5.12, TEAL)]:
            points = [mark(s, h+z) for s, z in [(19.65, -0.37), (20.2, -0.04), (20.71, -0.11),
                                                 (21.2, 0.19), (20.75, -0.32), (20.16, -0.26)]]
            patch(points if sg < 0 else points[::-1], colour, FIN)

    bm.normal_update()
    mesh = bpy.data.meshes.new(NAME)
    for name in PAINT:
        mesh.materials.append(material(name))
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    ob = bpy.data.objects.get(NAME)
    if ob:
        old = ob.data
        ob.data = mesh
        bpy.data.meshes.remove(old)
        mesh.name = NAME
    else:
        ob = bpy.data.objects.new(NAME, mesh)
        bpy.context.collection.objects.link(ob)
    ob['ground_z'] = -HEIGHT
    base = bpy.data.meshes.get(NAME + '_base')
    if base:
        bpy.data.meshes.remove(base)


if __name__ == '__main__':
    if '--save' in sys.argv:
        bpy.ops.wm.read_factory_settings(use_empty=True)
    if os.path.isfile(globals().get('__file__', '')):
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'aircraft_rig.py')
        text = bpy.data.texts.get('aircraft_rig.py') or bpy.data.texts.new('aircraft_rig.py')
        with open(path) as src:
            text.clear()
            text.write(src.read())
    build(bpy.data.texts['aircraft_rig.py'].as_module().material)
