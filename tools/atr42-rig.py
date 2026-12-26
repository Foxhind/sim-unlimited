"""
Rig the ATR 42-600. Run after atr42-build.py, or rerun this text in the saved
file to restore the base hull and rebuild its rig. See atr42-build.py for CLI.
"""
import os
import sys

import bmesh
import bpy
from mathutils import Vector

here = os.path.dirname(os.path.abspath(__file__)) if os.path.isfile(globals().get('__file__', '')) else None
if here:
    for name in ('aircraft_rig.py', 'atr42-build.py', 'atr42-rig.py'):
        key = name.replace('-', '_')
        text = bpy.data.texts.get(key) or bpy.data.texts.new(key)
        with open(os.path.join(here, name)) as src:
            text.clear()
            text.write(src.read())
model = bpy.data.texts['atr42_build.py'].as_module()
ar = bpy.data.texts['aircraft_rig.py'].as_module()
P = model.P
rig = ar.Rig(model.NAME, 'ATR42', model.CG, -model.HEIGHT, model.PAINT[model.NAVY])
up, right = Vector((0, 0, 1)), Vector((-1, 0, 0))
comp = rig.hbm.faces.layers.int['comp']


def extract(kind, sg=0, span=None):
    return rig.extract([f for f in rig.hbm.faces if f[comp] == kind and
                        (not sg or sg*f.calc_center_median().x > 0) and
                        (not span or span[0] < abs(f.calc_center_median().x) < span[1])])


for side, sg in ar.SIDES:
    def surface(name, kind, span, signal, gain, direction, limits):
        tail = kind == model.ELEVATOR
        brake = kind == model.SPOILER
        root, tip = (model.STAB_ROOT, model.STAB_TIP) if tail else (model.WING_ROOT, model.WING_TIP)
        rows = [model.section(root, tip, w) for w in span]
        a, b = [model.point(row, sg, model.BRAKE, 0.39) if brake else
                model.point(row, sg, model.HINGE) for row in rows]
        sample = model.point(rows[0], sg, 0.71 if brake else 1)
        rig.joint(name + '_' + side, extract(kind, sg, span), a, b-a, up, sample, direction,
                  {signal: gain}, lim=limits, part=('stab' if tail else 'wing') + side)

    surface('Aileron', model.AILERON, model.AIL_SPAN, 'roll', sg*20, -up, (-20, 20))
    surface('Flap', model.FLAP, model.FLAP_SPAN, 'flaps', 30, -up, (0, 30))
    surface('OuterFlap', model.FLAP, model.OUTER_SPAN, 'flaps', 30, -up, (0, 30))
    surface('Spoiler', model.SPOILER, model.OUTER_SPAN, 'speedbrake', 50, up, (0, 50))
    surface('Elevator', model.ELEVATOR, model.ELEV_SPAN, 'pitch', 24, up, (-24, 24))

a, b = [P(s+0.68*c, 0, h) for h, s, c, _, _ in (model.FIN_ROOT, model.FIN_TIP)]
rig.joint('Rudder', extract(model.RUDDER), a, b-a, right, P(21.8, 0, 4.7), right,
          {'yaw': 25}, lim=(-25, 25))
rig.finish_hull()
bpy.context.view_layer.update()


def gear(name, s, x, h, radius, spacing, sg=0):
    pivot, axle = P(s, x, h), P(s, x, radius)
    bm = bmesh.new()
    axis = Vector((0, 1, 0)) if sg else right
    inward = right*sg if sg else Vector((0, -1, 0))
    knee = pivot.lerp(axle, 0.57)
    ar.prism(bm, pivot, knee, 0.082 if sg else 0.055, 0)
    ar.prism(bm, knee, axle, 0.048, 0)
    ar.prism(bm, knee, pivot + inward*0.4, 0.035, 0)
    ar.prism(bm, axle - right*spacing, axle + right*spacing, 0.045, 0)
    for sign in (-1, 1):
        c = axle + right*sign*spacing
        ar.wheel(bm, c, right, radius, spacing*1.3, 12, 1, 1)
        ar.wheel(bm, c, right, radius*0.53, spacing*1.38, 12, 0, 0)
    ob = rig.joint(name, bm, pivot, axis, up, axle, inward, ar.STOW, bias=90, lim=(0, 90),
                   show=('gear_leg', 0.02), mats=rig.gear_mats)
    return ob, pivot, axle


nose = gear('NoseGear', 1.95, 0, 0.91, 0.241, 0.12)
for side, sg in ar.SIDES:
    gear('MainGear_' + side, 10.73, 1.84*sg, 1.25, 0.365, 0.16, sg)
    rig.door('NoseDoor_' + side, 1.02, 2.2, 0.004, 0.21, sg, {'gear_door': 87})
    rig.door('MainDoor_' + side, 10.3, 11.16, 1.07, 2.06, sg, {'gear_door': 83})
    light = rig.light('NavLight_' + side, 'nav', P(9.75, sg*12.285, 3.78),
                      'FF2A1A' if sg > 0 else '22FF55', 'nav', 20)
    light['su_part'] = 'wing' + side
rig.light('NavLight_Tail', 'nav', P(22.56, 0, 2.75), 'FFFFFF', 'nav', 20)
rig.light('Beacon_Top', 'beacon', P(21.87, 0, 7.61), 'FF2200', 'beacon', 60, blink=(1, 0.12, 0))
rig.light('Beacon_Bottom', 'beacon', P(8.12, 0, 0.68), 'FF2200', 'beacon', 60, blink=(1, 0.12, 0.5))
rig.landing_light(*nose)

# The nacelles leave with the wings. All three legs stay with the fuselage.
me = rig.hull.data
for pid in ar.PART_IDS:
    me.attributes.new('part_' + pid, 'BOOLEAN', 'FACE')
rig.counts = {}
for poly in me.polygons:
    kind = me.attributes['comp'].data[poly.index].value
    if kind in (model.WING, model.ENGINE, model.STAB):
        pid = ('stab' if kind == model.STAB else 'wing') + ('L' if poly.center.x > 0 else 'R')
        me.attributes['part_' + pid].data[poly.index].value = True
        rig.counts[pid] = rig.counts.get(pid, 0) + 1
rig.breaks({kind+side: ((-sg*x, h-model.HEIGHT, s-model.CG), load)
            for side, sg in ar.SIDES for kind, x, h, s, load in
            [('wing', 12.285, 3.76, 9.97, 305000), ('stab', 3.65, 6.94, 22.01, 44000)]})

bpy.ops.object.select_all(action='DESELECT')
rig.ctrl.select_set(True)
bpy.context.view_layer.objects.active = rig.ctrl
for area in bpy.context.screen.areas:
    if area.type == 'VIEW_3D':
        view = area.spaces.active
        view.shading.color_type = 'MATERIAL'
        view.overlay.show_overlays = False
        view.region_3d.view_rotation = Vector((1, -0.72, 0.43)).to_track_quat('Z', 'Y')
        view.region_3d.view_distance = 27
        view.region_3d.view_perspective = 'ORTHO'
    elif area.type == 'PROPERTIES':
        area.spaces.active.context = 'OBJECT'
bpy.context.scene.view_settings.view_transform = 'Standard'
print('RESULT', rig.result())
if '--save' in sys.argv:
    bpy.context.preferences.filepaths.save_version = 0
    args = sys.argv[sys.argv.index('--save') + 1:]
    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(args[0]) if args else bpy.data.filepath, compress=True)
