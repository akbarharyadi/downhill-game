"""Get-up clips for the crash: key poses on the Quaternius rig, blended frame by frame (Blender 5.x, headless).

    blender -b --python tools/blender/getup_clips.py -- <UAL1_Standard.glb> <out.glb> [<render-dir>]

The Universal Animation Library has no get-up from the ground, so we build two clips from its own poses, keyed here:
- GetUp (lying face down, head forward): prone -> hands and knees -> kneeling -> crouch -> standing.
- GetUp_Back (lying on the back, head backward): flat on the back -> curled on the back -> rolling onto the feet ->
  crouch -> standing (the second half of the UAL forward roll).
Each frame is a slerp between the key poses with an ease, and the pelvis height is corrected so that the lowest
body point follows the key poses (no limb through the ground). The output holds the five UAL clips the game used
before plus the two new ones; tools/assets/models.mjs turns it into public/assets/models/rider_anims.glb.
The character faces -Y in Blender (+Z in glTF); up is +Z.
"""
import bpy, os, sys, math
from mathutils import Matrix, Quaternion, Vector

argv = sys.argv[sys.argv.index('--') + 1:]
SRC, OUT = argv[0], argv[1]
RENDER = argv[2] if len(argv) > 2 else None
FPS = 24  # the UAL clips are keyed at 24 fps (the importer keeps their times at the scene rate)
KEEP = ['Driving_Loop', 'Sitting_Idle_Loop', 'Death01', 'Sitting_Exit', 'Hit_Chest']

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
sc = bpy.context.scene
sc.render.fps = FPS
arm = [o for o in bpy.data.objects if o.type == 'ARMATURE'][0]
bones = arm.pose.bones


def use(action):
    arm.animation_data.action = action
    try:
        arm.animation_data.action_slot = action.slots[0]
    except Exception:
        pass


def pose_of(action_name, frame):
    """Local pose (location, rotation) of every bone at a frame of a UAL clip."""
    use(bpy.data.actions[action_name])
    sc.frame_set(frame)
    bpy.context.view_layer.update()
    return {pb.name: (pb.location.copy(), pb.rotation_quaternion.copy()) for pb in bones}


def apply(pose):
    for pb in bones:
        loc, rot = pose[pb.name]
        pb.location = loc
        pb.rotation_quaternion = rot
    bpy.context.view_layer.update()


def read():
    return {pb.name: (pb.location.copy(), pb.rotation_quaternion.copy()) for pb in bones}


def turn_pelvis(pose, axis, angle, lift=0.0):
    """The pose turned about a horizontal axis through the pelvis (armature space), then lifted."""
    arm.animation_data.action = None
    apply(pose)
    pb = bones['pelvis']
    m = pb.matrix.copy()
    p = m.translation.copy()
    r = Matrix.Rotation(angle, 4, axis)
    m2 = Matrix.Translation(p + Vector((0, 0, lift))) @ r @ Matrix.Translation(-p) @ m
    pb.matrix = m2
    bpy.context.view_layer.update()
    return read()


LOW = ['foot_l', 'foot_r', 'ball_l', 'ball_r', 'calf_l', 'calf_r', 'hand_l', 'hand_r', 'lowerarm_l', 'lowerarm_r', 'Head', 'pelvis', 'spine_02', 'thigh_l', 'thigh_r']


def lowest():
    bpy.context.view_layer.update()
    zs = []
    for n in LOW:
        pb = bones[n]
        zs.append((arm.matrix_world @ pb.head).z)
        zs.append((arm.matrix_world @ pb.tail).z)
    return min(zs)


def blend(a, b, t):
    out = {}
    for n in a:
        la, ra = a[n]
        lb, rb = b[n]
        if ra.dot(rb) < 0:
            rb = -rb
        out[n] = (la.lerp(lb, t), ra.slerp(rb, t))
    return out


def ease(t):
    return t * t * (3 - 2 * t)


def build(name, keys):
    """keys: list of (frame, pose). Every frame is baked (slerp with an ease), with the pelvis height corrected."""
    arm.animation_data.action = None
    floors = []
    for _, pose in keys:
        apply(pose)
        floors.append(lowest())
    act = bpy.data.actions.new(name)
    use(act)
    arm.animation_data.action = act
    last = keys[-1][0]
    for f in range(0, last + 1):
        k = max(i for i in range(len(keys)) if keys[i][0] <= f)
        if k == len(keys) - 1:
            pose, floor = keys[k][1], floors[k]
        else:
            f0, p0 = keys[k]
            f1, p1 = keys[k + 1]
            t = ease((f - f0) / (f1 - f0))
            pose = blend(p0, p1, t)
            floor = floors[k] + (floors[k + 1] - floors[k]) * t
        arm.animation_data.action = None
        apply(pose)
        dz = floor - lowest()
        if abs(dz) > 1e-4:
            pb = bones['pelvis']
            m = pb.matrix.copy()
            m.translation.z += dz
            pb.matrix = m
            bpy.context.view_layer.update()
        arm.animation_data.action = act
        for pb in bones:
            pb.keyframe_insert('location', frame=f)
            pb.keyframe_insert('rotation_quaternion', frame=f)
    print('[getup] built', name, 'frames', last + 1, flush=True)
    return act


X = Vector((1, 0, 0))
idle = pose_of('Idle_Loop', 0)
crouch = pose_of('Crouch_Idle_Loop', 0)
kneel = pose_of('Fixing_Kneeling', 62)
dead = pose_of('Death01', 57)  # flat on the back, head toward +Y (backward)
roll_back = pose_of('Roll', 17)  # curled on the back, legs up
roll_up = pose_of('Roll', 25)  # rolling onto the feet
# Prone, head forward: the flat-on-the-back pose turned half a turn about the side axis.
prone = turn_pelvis(dead, X, math.pi)
# Hands and knees: the kneeling pose pitched forward a little more and lowered.
fours = turn_pelvis(kneel, X, math.radians(25), -0.06)

getup = build('GetUp', [(0, prone), (12, fours), (22, kneel), (34, crouch), (46, idle)])
getup_back = build('GetUp_Back', [(0, dead), (10, roll_back), (20, roll_up), (32, crouch), (44, idle)])

if RENDER:
    os.makedirs(RENDER, exist_ok=True)
    # Workbench side views of the mannequin at every 4th frame.
    sc.render.engine = 'BLENDER_WORKBENCH'
    sc.render.resolution_x = 360
    sc.render.resolution_y = 300
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    sc.collection.objects.link(cam)
    cam.data.type = 'ORTHO'
    cam.data.ortho_scale = 2.6
    cam.location = (4, 0, 0.75)
    cam.rotation_euler = (math.radians(90), 0, math.radians(90))
    sc.camera = cam
    bpy.ops.mesh.primitive_plane_add(size=6, location=(0, 0, 0))
    for act in (getup, getup_back):
        use(act)
        for f in range(0, 48, 4):
            sc.frame_set(min(f, int(act.frame_range[1])))
            sc.render.filepath = os.path.join(RENDER, f'{act.name}_{f:02d}.png')
            bpy.ops.render.render(write_still=True)

# Export: the armature with the clips the game uses (no meshes).
for o in list(bpy.data.objects):
    if o.type != 'ARMATURE':
        bpy.data.objects.remove(o, do_unlink=True)
for a in list(bpy.data.actions):
    if a.name not in KEEP + ['GetUp', 'GetUp_Back']:
        bpy.data.actions.remove(a)
arm.animation_data.action = None
for a in bpy.data.actions:
    a.use_fake_user = True
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_animations=True, export_animation_mode='ACTIONS', export_force_sampling=True, export_skins=True, export_def_bones=False)
print('[getup] wrote', OUT, [a.name for a in bpy.data.actions], flush=True)
