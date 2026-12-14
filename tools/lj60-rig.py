"""
Rig the Learjet 60. Run after lj60-build.py, or rerun this text in the saved
file to restore the base hull and rebuild its rig. See lj60-build.py for CLI.
"""
import os
import sys

import bmesh
import bpy
from mathutils import Vector

here = os.path.dirname(os.path.abspath(__file__)) if os.path.isfile(globals().get('__file__', '')) else None
if here:
    for name in ('aircraft_rig.py', 'lj60-build.py', 'lj60-rig.py'):
        key = name.replace('-', '_')
        text = bpy.data.texts.get(key) or bpy.data.texts.new(key)
        with open(os.path.join(here, name)) as src:
            text.clear()
            text.write(src.read())
model = bpy.data.texts['lj60_build.py'].as_module()
ar = bpy.data.texts['aircraft_rig.py'].as_module()
P = model.P
rig = ar.Rig(model.NAME, 'LJ60', model.CG, -model.HEIGHT, model.PAINT[model.SHADE])
up, right = Vector((0, 0, 1)), Vector((-1, 0, 0))
comp = rig.hbm.faces.layers.int['comp']


def extract(kind, sg=0):
    return rig.extract([f for f in rig.hbm.faces if f[comp] == kind and
                        (not sg or sg*f.calc_center_median().x > 0)])


for side, sg in ar.SIDES:
    def surface(name, kind, span, signal, gain, direction, limits):
        tail = kind == model.ELEVATOR
        brake = kind == model.SPOILER
        root, tip = (model.STAB_ROOT, model.STAB_TIP) if tail else (model.WING_ROOT, model.WING_TIP)
        rows = [model.section(root, tip, w) for w in span]
        a, b = [model.point(row, sg, model.BRAKE, 0.39) if brake else
                model.point(row, sg, model.HINGE) for row in rows]
        sample = model.point(rows[0], sg, 0.71 if brake else 1)
        rig.joint(name + '_' + side, extract(kind, sg), a, b-a, up, sample, direction,
                  {signal: gain}, lim=limits, part=('stab' if tail else 'wing') + side)

    surface('Aileron', model.AILERON, model.AIL_SPAN, 'roll', sg*20, -up, (-20, 20))
    surface('Flap', model.FLAP, model.FLAP_SPAN, 'flaps', 40, -up, (0, 40))
    surface('Spoiler', model.SPOILER, model.FLAP_SPAN, 'speedbrake', 50, up, (0, 50))
    surface('Elevator', model.ELEVATOR, model.ELEV_SPAN, 'pitch', 24, up, (-24, 24))

a, b = [P(s+0.68*c, 0, h) for h, s, c, _, _ in (model.FIN_ROOT, model.FIN_TIP)]
rig.joint('Rudder', extract(model.RUDDER), a, b-a, right, P(17.21, 0, 2.24), right,
          {'yaw': 25}, lim=(-25, 25))
rig.finish_hull()
bpy.context.view_layer.update()


def gear(name, s, x, h, radius, sg=0, part=None):
    pivot, axle = P(s, x, h), P(s, x, radius)
    bm = bmesh.new()
    axis = Vector((0, 1, 0)) if sg else right
    inward = right*sg if sg else Vector((0, -1, 0))
    knee = pivot.lerp(axle, 0.57)
    ar.prism(bm, pivot, knee, 0.061 if sg else 0.047, 0)
    ar.prism(bm, knee, axle, 0.036, 0)
    ar.prism(bm, knee, pivot + inward*0.34, 0.024, 0)
    ar.prism(bm, axle - right*0.105, axle + right*0.105, 0.035, 0)
    for i in ((-1, 1) if sg else (0,)):
        c = axle + right*i*0.115
        ar.wheel(bm, c, right, radius, 0.132, 12, 1, 1)
        ar.wheel(bm, c, right, radius*0.56, 0.141, 12, 0, 0)
    if sg:
        # Outboard strut fairing, carried by the main leg.
        q = [P(s+ds, x+sg*0.2, z) for ds, z in [(-0.19, 0.32), (0.19, 0.32), (0.24, h), (-0.24, h)]]
        bm.faces.new([bm.verts.new(p) for p in (q if sg > 0 else q[::-1])]).material_index = 3
    else:
        for sign in (-1, 1):
            ar.prism(bm, axle + right*sign*0.094, knee, 0.019, 0)
    ob = rig.joint(name, bm, pivot, axis, up, axle, inward, ar.STOW, bias=90, lim=(0, 90),
                   show=('gear_leg', 0.02), mats=rig.gear_mats, part=part)
    return ob, pivot, axle


nose = gear('NoseGear', 2.08, 0, 0.68, 0.206)
for side, sg in ar.SIDES:
    gear('MainGear_' + side, 9.8, 1.36*sg, 0.83, 0.246, sg, 'wing' + side)
    rig.door('NoseDoor_' + side, 1.31, 2.28, 0.004, 0.16, sg, {'gear_door': 87})
    rig.door('MainDoor_' + side, 9.51, 10.09, 0.56, 1.14, sg, {'gear_door': 83})
    rig.made['MainDoor_' + side]['su_part'] = 'wing' + side
    light = rig.light('NavLight_' + side, 'nav', P(10.14, sg*6.36, 1.27),
                      'FF2A1A' if sg > 0 else '22FF55', 'nav', 20)
    light['su_part'] = 'wing' + side
rig.light('NavLight_Tail', 'nav', P(17.25, 0, 2.07), 'FFFFFF', 'nav', 20)
rig.light('Beacon_Top', 'beacon', P(16, 0, 4.49), 'FF2200', 'beacon', 60, blink=(1, 0.12, 0))
rig.light('Beacon_Bottom', 'beacon', P(6.6, 0, 0.56), 'FF2200', 'beacon', 60, blink=(1, 0.12, 0.5))
rig.landing_light(*nose)

# Single fin and fuselage-mounted engines stay with the body. Each wing
# carries about 43% of the ultimate lift at 3.75 g and 10.66 tonnes.
me = rig.hull.data
for pid in ar.PART_IDS:
    me.attributes.new('part_' + pid, 'BOOLEAN', 'FACE')
rig.counts = {}
for poly in me.polygons:
    kind = me.attributes['comp'].data[poly.index].value
    if kind in (model.WING, model.STAB):
        pid = ('wing' if kind == model.WING else 'stab') + ('L' if poly.center.x > 0 else 'R')
        me.attributes['part_' + pid].data[poly.index].value = True
        rig.counts[pid] = rig.counts.get(pid, 0) + 1
rig.breaks({kind+side: ((-sg*x, h-model.HEIGHT, s-model.CG), load)
            for side, sg in ar.SIDES for kind, x, h, s, load in
            [('wing', 6.65, 2.16, 11.32, 169000), ('stab', 2.25, 4.12, 17.4, 23000)]})

bpy.ops.object.select_all(action='DESELECT')
rig.ctrl.select_set(True)
bpy.context.view_layer.objects.active = rig.ctrl
for area in bpy.context.screen.areas:
    if area.type == 'VIEW_3D':
        view = area.spaces.active
        view.shading.color_type = 'MATERIAL'
        view.overlay.show_overlays = False
        view.region_3d.view_rotation = Vector((1, -0.72, 0.43)).to_track_quat('Z', 'Y')
        view.region_3d.view_distance = 16
        view.region_3d.view_perspective = 'ORTHO'
    elif area.type == 'PROPERTIES':
        area.spaces.active.context = 'OBJECT'
bpy.context.scene.view_settings.view_transform = 'Standard'
print('RESULT', rig.result())
if '--save' in sys.argv:
    bpy.context.preferences.filepaths.save_version = 0
    args = sys.argv[sys.argv.index('--save') + 1:]
    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(args[0]) if args else bpy.data.filepath, compress=True)
