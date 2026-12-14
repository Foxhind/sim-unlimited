"""
Build the Learjet 60 in metres. Run in a clean Blender session:
  Blender -b -t 4 --factory-startup -P tools/lj60-build.py -P tools/lj60-rig.py -- --save assets/models/lj60.blend
  Blender -b assets/models/lj60.blend -P tools/export-aircraft.py -- lj60 src/flight/models/lj60.json

Stations run aft from the nose, breadth is positive to port, height is above the
runway. Dimensions: https://en.wikipedia.org/wiki/Learjet_60
Planform reference: https://skybrary.aero/aircraft/lj60
"""
import math
import os
import sys

import bmesh
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

NAME = 'Learjet 60'
CG, HEIGHT = 9.22, 1.55
PAINT = ['Pearl_F5F6F5', 'Shade_D2DAE3', 'Navy_162F52', 'Gold_E8AD51', 'Glass_142332',
         'Sky_30516B', 'Alloy_9CAEBB', 'Titanium_546274', 'Core_101622']
WHITE, SHADE, NAVY, GOLD, GLASS, SKY, ALLOY, METAL, BLACK = range(len(PAINT))
BODY, WING, STAB, FIN, ENGINE, FLAP, AILERON, ELEVATOR, RUDDER, SPOILER = range(10)


def P(s, x, h):
    return Vector((x, s - CG, h - HEIGHT))


# Width, leading edge, chord, height and full thickness.
WING_ROOT = (0.86, 8.08, 2.92, 0.84, 0.31)
WING_TIP = (6.24, 9.98, 1.19, 1.13, 0.10)
STAB_ROOT = (0.035, 15.53, 1.87, 4.12, 0.16)
STAB_TIP = (2.25, 16.92, 0.96, 4.12, 0.065)
# On the fin the first coordinate is height and thickness runs across the body.
FIN_ROOT = (2.24, 14.72, 2.49, 0.0, 0.205)
FIN_TIP = (4.12, 16.01, 1.51, 0.0, 0.115)
HINGE, BRAKE = 0.735, 0.57
FLAP_SPAN, AIL_SPAN, ELEV_SPAN = (1.12, 3.98), (4.01, 6.02), (0.22, 2.13)


def section(root, tip, w):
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

    # The two cheatlines rise together over the aft fuselage. Keep them in
    # the skin so they still read at the game's low rendering resolution.
    # Station, bottom, crown, half-width, stripe centre (fraction of radius).
    stations = [
        (0, 0.99, 1.06, 0.04, -0.08), (0.16, 0.87, 1.23, 0.285, -0.13),
        (0.58, 0.78, 1.4, 0.48, -0.14), (1.37, 0.69, 1.62, 0.64, -0.12),
        (2.13, 0.64, 1.84, 0.77, -0.09), (2.93, 0.61, 2.36, 0.89, -0.12),
        (3.38, 0.6, 2.54, 0.96, -0.13), (3.96, 0.59, 2.59, 0.99, -0.12),
        (6.7, 0.59, 2.59, 0.99, -0.10), (8.2, 0.59, 2.59, 0.99, -0.14),
        (9.6, 0.59, 2.58, 0.985, -0.22), (11, 0.64, 2.57, 0.87, -0.28),
        (12.6, 0.89, 2.51, 0.695, -0.26), (14.4, 1.27, 2.41, 0.49, -0.04),
        (15.7, 1.59, 2.34, 0.31, 0.16), (17.22, 1.93, 2.22, 0.135, 0.23)]
    rings = []
    for s, low, top, width, stripe in stations:
        hc, r = (top + low) / 2, (top - low) / 2
        levels = [-1, -0.93, -0.71, -0.48, stripe - 0.115, stripe + 0.02,
                  stripe + 0.075, stripe + 0.12, max(0.19, stripe + 0.15), 0.45, 0.69, 0.87, 0.965, 1]
        half = [P(s, width * math.sqrt(1 - z*z), hc + r*z) for z in levels]
        rings.append(half + [Vector((-p.x, p.y, p.z)) for p in half[-2:0:-1]])
    bands = [SHADE, WHITE, WHITE, WHITE, NAVY, WHITE, GOLD] + [WHITE] * 6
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
            return skin.ray_cast(P(s, 0, 1.34) + 2*d, -d)[0] + 0.028*d

        columns = [(2.17, 3, 3.01, 2), (2.19, 31, 3.04, 17), (2.33, 51, 3.10, 30),
                   (2.57, 63, 3.21, 39), (2.86, 67, 3.38, 46), (3.21, 65, 3.57, 50),
                   (3.27, 65, 3.63, 50), (3.55, 63, 3.78, 51), (3.92, 61, 3.92, 52)]
        for i, (left, right) in enumerate(zip(columns, columns[1:])):
            if i == 5:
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

        for i in range(5):
            window(5.43 + 0.72*i, 1.85, 0.168, 0.205)

        # Port entry and starboard emergency exit, outlined over the curved shell.
        s, w, lo, hi = (4.53, 0.375, 0.88, 2.36) if sg > 0 else (9.03, 0.31, 1.23, 2.27)
        if sg < 0:
            window(s, 1.85, 0.157, 0.19)
        for sign in (-1, 1):
            x = s + sign*w
            heights = [lo + (hi-lo)*i/20 for i in range(21)]
            for a, b in zip(heights, heights[1:]):
                panel([side(x-0.01, a), side(x+0.01, a), side(x+0.01, b), side(x-0.01, b)], ALLOY)
            z = hi if sign > 0 else lo
            panel([side(s-w, z-0.01), side(s+w, z-0.01), side(s+w, z+0.01), side(s-w, z+0.01)], ALLOY)
        panel([side(s-0.12, 1.35), side(s+0.12, 1.35), side(s+0.12, 1.39), side(s-0.12, 1.39)], METAL)

        # Wing and tailplane. Split the solids at the actual hinge lines,
        # including a shallow step under each spoiler.
        for root, tip, kind, spans in [
                (WING_ROOT, WING_TIP, WING, [(FLAP_SPAN, FLAP), (AIL_SPAN, AILERON)]),
                (STAB_ROOT, STAB_TIP, STAB, [(ELEV_SPAN, ELEVATOR)])]:
            cuts = [root[0]] + [w for span, _ in spans for w in span] + [tip[0]]
            for a, b in zip(cuts, cuts[1:]):
                moving = next((k for span, k in spans if span == (a, b)), None)
                ends = [section(root, tip, w) for w in (a, b)]
                def foil(profile, cols, part):
                    solid([[point(row, sg, f, z) for f, z in profile] for row in ends], cols, part)
                upper = [(0, 0), (0.055, 0.32), (0.3, 0.55)]
                bottom = [(0.3, -0.45), (0.055, -0.29)]
                if moving == FLAP:
                    foil([(BRAKE, 0.39), (0.718, 0.27), (0.718, 0.14), (BRAKE, 0.26)],
                         [SHADE, METAL, METAL, ALLOY], SPOILER)
                    upper += [(BRAKE, 0.39), (BRAKE, 0.235), (0.718, 0.115), (0.718, 0.27)]
                if moving:
                    edge = [(HINGE, 0.25), (HINGE, -0.17)]
                    foil([(HINGE+0.003, 0.245), (1, 0), (HINGE+0.003, -0.165)], [WHITE, SHADE, ALLOY], moving)
                else:
                    edge = [(1, 0)]
                foil(upper + edge + bottom, [ALLOY, WHITE] + ([WHITE, ALLOY, METAL, ALLOY, WHITE]
                     if moving == FLAP else [WHITE]) + ([ALLOY] if moving else []) + [SHADE, SHADE, ALLOY], kind)

        # Blended wing roots and the turned-up, swept winglet with a gold flash.
        def blade(rows, kind, colours):
            solid([[P(s, sg*x, h), P(s+0.28*c, sg*(x+d), h), P(s+c, sg*x, h),
                    P(s+0.28*c, sg*(x-d), h)] for x, s, h, c, d in rows],
                  lambda i, j: colours[i], kind, (colours[0], colours[-1]))

        blade([(6.22, 9.98, 1.12, 1.19, 0.058), (6.34, 10.03, 1.22, 1.14, 0.05),
               (6.46, 10.39, 1.55, 0.94, 0.034), (6.49, 10.49, 1.64, 0.88, 0.032),
               (6.65, 11.12, 2.16, 0.53, 0.02)], WING, [WHITE, NAVY, GOLD, NAVY])
        solid([[P(s, sg*x, h+z*t) for s, z in [(le, 0), (le+0.85, 0.56), (te-0.48, 0.48),
                (te, 0), (te-0.58, -0.48), (le+0.95, -0.5)]] for x, le, te, h, t in
               [(0, 7.45, 11.87, 0.77, 0.57), (0.83, 7.86, 11.44, 0.82, 0.48),
                (1.19, 8.27, 10.88, 0.85, 0.27)]], [WHITE]*3 + [SHADE]*3)

        # Short engine pylons, rolled intake lips and inset fan and exhaust faces.
        solid([[P(s, sg*x, z) for s, z in [(le, 2.06), (le+0.38, 2.19), (te, 2.1), (le+0.4, 1.94)]]
               for x, le, te in [(0.48, 10.92, 13.85), (1.36, 11.35, 13.23)]], [WHITE, WHITE, SHADE, SHADE], ENGINE)
        cowling = [(11.1, 0.392, BLACK), (10.72, 0.423, METAL), (10.66, 0.46, ALLOY),
                   (10.71, 0.53, ALLOY), (10.88, 0.575, WHITE), (11.28, 0.612, WHITE),
                   (12.62, 0.595, WHITE), (13.11, 0.54, WHITE), (13.14, 0.428, ALLOY),
                   (13.85, 0.304, METAL), (13.87, 0.258, ALLOY), (13.62, 0.247, BLACK)]
        angles = [k*math.pi/8 for k in range(16)]
        def annulus(s, r):
            return [P(s, sg*1.39 + r*math.cos(a), 2.18 + r*math.sin(a)) for a in angles]
        solid([annulus(s, r) for s, r, _ in cowling], lambda i, j: cowling[i+1][2], ENGINE, (BLACK, BLACK))
        solid([annulus(10.9, 0.026), annulus(11.11, 0.115)], [METAL]*16, ENGINE, (ALLOY, METAL))
        solid([annulus(13.61, 0.14), annulus(14.12, 0.042)], [METAL]*16, ENGINE, (BLACK, BLACK))

        # Fictional registration, drawn on the flat facets of the cowling.
        def ink(x, z):
            y = 11.92 + sg*(x-9)*0.054
            r = 0.612 - (y-11.28)*0.017/1.34
            return P(y, sg*(1.39+r-abs(z)*0.199+0.012), 2.18+z)
        # Each digit indexes a 3 by 3 grid, split at the horizontal centreline.
        strokes = {'N': '6304852', '6': '2036853', '0': '2036852', 'S': '203586', 'U': '036852'}
        for i, letter in enumerate('N60SU'):
            path = [Vector((4*i + int(n)%3, 0.15 - int(n)//3*0.15)) for n in strokes[letter]]
            for start, end in zip(path, path[1:]):
                delta = end - start
                normal = Vector((-delta.y/0.054, delta.x)).normalized()
                n = Vector((normal.x*0.33, normal.y*0.018))
                patch([ink(*v) for v in (start-n, end-n, end+n, start+n)], NAVY)

        # Paired delta fins under the tail cone.
        blade([(0.074, 14.21, 2.055, 2.91, 0.04), (0.49, 15.61, 1.37, 1.62, 0.024)],
              BODY, [NAVY])

    # VHF antenna above the cabin.
    solid([[P(s, x, h) for s, h in [(8, 2.56), (8.18, 2.56), (8.27, 2.88), (8.16, 2.88)]]
           for x in (-0.019, 0.019)], [WHITE]*4)

    # Swept fin with dorsal fillet, rudder, and the fairing over the T-tail.
    def vertical(row, f, offset):
        h, s, c, _, t = row
        return P(s+c*f, t*offset, h)
    solid([[vertical(row, f, d) for f, d in [(0, 0), (0.27, 0.5), (0.68, 0.27),
           (0.68, -0.27), (0.27, -0.5)]] for row in [FIN_ROOT, FIN_TIP]], [NAVY]*5, FIN, (NAVY, NAVY))
    solid([[vertical(row, f, d) for f, d in [(0.683, 0.26), (1, 0), (0.683, -0.26)]]
           for row in [FIN_ROOT, FIN_TIP]], [NAVY, NAVY, METAL], RUDDER, (NAVY, NAVY))
    solid([[P(s, 0, h), P(s+0.5, d, h), P(te, 0, h), P(s+0.5, -d, h)]
           for s, h, te, d in [(12.82, 2.33, 17.19, 0.13), (14.36, 2.69, 16, 0.11),
                              (15.74, 3.76, 16.34, 0.055)]], [NAVY]*4, FIN, (NAVY, NAVY))
    solid([[P(s, w*math.cos(a), h+w*math.sin(a)) for a in angles[::2]]
           for s, h, w in [(15.48, 4.11, 0.055), (15.99, 4.25, 0.22), (16.43, 4.26, 0.198),
                           (17.66, 4.12, 0.075)]], [WHITE]*8, FIN)
    for sg in (1, -1):
        for a, b, col in [(0.14, 0.21, GOLD), (0.235, 0.265, WHITE)]:
            pts = [P(s, sg*x, h+u) for s, x, h, u in [(14.95, 0.118, 2.52, a), (15.81, 0.095, 2.98, a),
                   (16.69, 0.056, 3.77, a), (15.81, 0.095, 2.98, b)]]
            # Two tapered strokes on the fixed side of the fin.
            patch(pts if sg > 0 else pts[::-1], col, FIN)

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
