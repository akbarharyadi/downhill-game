"""Close-up trail detail baked in Blender (5.x, headless, Cycles on the CPU):

    blender -b --python tools/blender/trail_detail.py -- <polyhaven-textures-dir> <out-dir> [variants]

1. Trail rocks: four stones as they sit in a worn trail (a flat slab, a rounded stone, an angular chunk, a long ridge).
   Each is a dense sculpt (an icosphere with Voronoi and noise displacement, the top worn flat by the tyres) textured
   with the Poly Haven `rock_face_03` maps (box projection), baked onto a low-poly copy (about 400 triangles) as an
   albedo, a tangent-space normal map and a roughness map. Output: trail_rocks.glb (meshes TrailRock0..3, one 1024 px
   atlas set for all four) plus the PNG maps.
2. Root bark: a tileable texture set for the code-made roots across the trail: a cylinder with deep bark ridges
   (wave and noise displacement) textured with the Poly Haven `bark` colours of the dead tree trunk is baked onto a plain
   cylinder (u along the root, v around it). Output: root_bark_albedo.png, root_bark_normal.png, root_bark_rough.png.

All inputs are CC0 (Poly Haven); the outputs are CC0 (our own work). The script is deterministic (fixed seeds).
"""
import bpy, bmesh, os, sys, math, random
from mathutils import Vector, noise

argv = sys.argv[sys.argv.index('--') + 1:]
TEX, OUT = argv[0], argv[1]
os.makedirs(OUT, exist_ok=True)
random.seed(4242)

bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = 'CYCLES'
sc.cycles.device = 'CPU'
sc.cycles.samples = 8
sc.render.bake.margin = 6
# Several bakes write into one atlas: do not clear the image between them.
sc.render.bake.use_clear = False


def log(*a):
    print('[trail]', *a, flush=True)


def img(path, non_color=False):
    im = bpy.data.images.load(path, check_existing=True)
    if non_color:
        im.colorspace_settings.name = 'Non-Color'
    return im


def rock_material(name, prefix, scale):
    """Principled material with the Poly Haven maps in box projection (object space)."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        if n.type != 'OUTPUT_MATERIAL':
            nt.nodes.remove(n)
    out = nt.nodes['Material Output']
    bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
    nt.links.new(bsdf.outputs[0], out.inputs[0])
    tc = nt.nodes.new('ShaderNodeTexCoord')
    mp = nt.nodes.new('ShaderNodeMapping')
    mp.inputs['Scale'].default_value = (scale, scale, scale)
    nt.links.new(tc.outputs['Object'], mp.inputs[0])

    def tex(file, nc):
        t = nt.nodes.new('ShaderNodeTexImage')
        t.image = img(os.path.join(TEX, file), nc)
        t.projection = 'BOX'
        t.projection_blend = 0.3
        nt.links.new(mp.outputs[0], t.inputs[0])
        return t

    diff = tex(f'{prefix}_diff_2k.jpg', False)
    nt.links.new(diff.outputs[0], bsdf.inputs['Base Color'])
    rough = tex(f'{prefix}_rough_2k.jpg', True)
    nt.links.new(rough.outputs[0], bsdf.inputs['Roughness'])
    nor = tex(f'{prefix}_nor_gl_2k.jpg', True)
    nm = nt.nodes.new('ShaderNodeNormalMap')
    nm.inputs['Strength'].default_value = 1.2
    nt.links.new(nor.outputs[0], nm.inputs['Color'])
    nt.links.new(nm.outputs[0], bsdf.inputs['Normal'])
    return m


def bake_target(name, size):
    """A material with one image node (active) for each bake target."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    images = {}
    for kind in ('albedo', 'normal', 'rough'):
        im = bpy.data.images.new(f'{name}_{kind}', size, size, alpha=False)
        if kind != 'albedo':
            im.colorspace_settings.name = 'Non-Color'
        n = nt.nodes.new('ShaderNodeTexImage')
        n.image = im
        n.name = kind
        images[kind] = (im, n)
    return m, images


def bake(high, low, mat, images, extrusion):
    bpy.ops.object.select_all(action='DESELECT')
    high.select_set(True)
    low.select_set(True)
    bpy.context.view_layer.objects.active = low
    nt = mat.node_tree
    for kind, btype, extra in (('albedo', 'DIFFUSE', {'pass_filter': {'COLOR'}}), ('normal', 'NORMAL', {'normal_space': 'TANGENT'}), ('rough', 'ROUGHNESS', {})):
        im, node = images[kind]
        nt.nodes.active = node
        for n in nt.nodes:
            n.select = n == node
        bpy.ops.object.bake(type=btype, use_selected_to_active=True, cage_extrusion=extrusion, max_ray_distance=extrusion * 3, margin=6, **extra)
        log('baked', low.name, kind)


def save(im, path):
    im.filepath_raw = path
    im.file_format = 'PNG'
    im.save()


# ---------------------------------------------------------------- trail rocks
VARIANTS = [
    # name, scale (x, y up, z), voronoi strength, noise strength, flat top (fraction of the height)
    ('slab', (1.0, 0.36, 0.78), 0.07, 0.05, 0.72),
    ('round', (0.9, 0.62, 0.86), 0.05, 0.06, 0.85),
    ('chunk', (0.86, 0.58, 1.0), 0.13, 0.04, 0.8),
    ('ridge', (1.35, 0.42, 0.55), 0.08, 0.05, 0.78),
]


def sculpt(i, spec):
    name, (sx, sy, sz), vor, nz, flat = spec
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=6, radius=0.5)
    o = bpy.context.active_object
    o.name = f'High{i}'
    me = o.data
    seed = Vector((i * 17.3, i * 5.1, i * 9.7))
    for v in me.vertices:
        p = v.co.copy()
        d = p.normalized()
        # Voronoi cells give broken faces and edges; noise gives the small relief.
        cell = noise.voronoi(p * 3.1 + seed, distance_metric='DISTANCE', exponent=2.5)[0][0]
        n1 = noise.noise(p * 7 + seed)
        n2 = noise.noise(p * 19 + seed * 2)
        r = 1 + vor * (cell * 2 - 1) + nz * n1 + nz * 0.4 * n2
        v.co = Vector((d.x * sx * r, d.y * sy * r, d.z * sz * r)) * 1.0
    # Worn top: the highest part is pressed flat (tyres and boots), with a soft edge.
    top = max(v.co.z for v in me.vertices)
    for v in me.vertices:
        cut = top * flat
        if v.co.z > cut:
            v.co.z = cut + (v.co.z - cut) * 0.18
    # Blender is z-up; the game is y-up: the glTF exporter turns it.
    me.update()
    bpy.ops.object.shade_smooth()
    return o


def lowpoly(high, i, target_tris=420):
    low = high.copy()
    low.data = high.data.copy()
    low.name = f'TrailRock{i}'
    sc.collection.objects.link(low)
    bpy.context.view_layer.objects.active = low
    dec = low.modifiers.new('dec', 'DECIMATE')
    dec.ratio = target_tris / max(1, len(high.data.polygons))
    bpy.ops.object.select_all(action='DESELECT')
    low.select_set(True)
    bpy.ops.object.modifier_apply(modifier='dec')
    bpy.ops.object.shade_smooth()
    return low


def trail_rocks():
    rock = rock_material('RockHigh', 'rock_face_03', 2.2)
    lows = []
    highs = []
    for i, spec in enumerate(VARIANTS):
        h = sculpt(i, spec)
        h.data.materials.append(rock)
        h.location.x = i * 3
        lo = lowpoly(h, i)
        lo.location.x = i * 3
        highs.append(h)
        lows.append(lo)
    # One atlas for the four: join the low-poly rocks for the unwrap, bake, then split again.
    bpy.ops.object.select_all(action='DESELECT')
    for lo in lows:
        lo.select_set(True)
    bpy.context.view_layer.objects.active = lows[0]
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(55), island_margin=0.01)
    bpy.ops.object.mode_set(mode='OBJECT')
    # The unwrap of several objects packs them together into one UV square.
    mat, images = bake_target('TrailRock', 1024)
    for lo in lows:
        lo.data.materials.clear()
        lo.data.materials.append(mat)
    for h, lo in zip(highs, lows):
        bake(h, lo, mat, images, 0.06)
    for kind, (im, _) in images.items():
        save(im, os.path.join(OUT, f'trail_rock_{kind}.png'))
    # Export the low-poly rocks with a simple material that uses the baked maps.
    out = bpy.data.materials.new('M_TrailRock')
    out.use_nodes = True
    nt = out.node_tree
    bsdf = nt.nodes['Principled BSDF']
    ta = nt.nodes.new('ShaderNodeTexImage')
    ta.image = images['albedo'][0]
    tn = nt.nodes.new('ShaderNodeTexImage')
    tn.image = images['normal'][0]
    tr = nt.nodes.new('ShaderNodeTexImage')
    tr.image = images['rough'][0]
    nm = nt.nodes.new('ShaderNodeNormalMap')
    nt.links.new(ta.outputs[0], bsdf.inputs['Base Color'])
    nt.links.new(tr.outputs[0], bsdf.inputs['Roughness'])
    nt.links.new(tn.outputs[0], nm.inputs['Color'])
    nt.links.new(nm.outputs[0], bsdf.inputs['Normal'])
    for lo in lows:
        lo.data.materials.clear()
        lo.data.materials.append(out)
        lo.location = (0, 0, 0)
    for h in highs:
        bpy.data.objects.remove(h, do_unlink=True)
    bpy.ops.object.select_all(action='DESELECT')
    for lo in lows:
        lo.select_set(True)
        log(lo.name, 'tris', sum(len(p.vertices) - 2 for p in lo.data.polygons))
    bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, 'trail_rocks.glb'), export_format='GLB', use_selection=True, export_apply=True, export_tangents=True, export_image_format='AUTO')
    for lo in lows:
        bpy.data.objects.remove(lo, do_unlink=True)


# ---------------------------------------------------------------- root bark (tileable)
def root_bark():
    L = 1.2  # one texture repeat along the root (m)
    R = 0.06
    # High: a dense cylinder along x with bark ridges (they run along the root and wrap seamlessly around it).
    # The cylinders run along z (mesh space): u = z / L, v = the angle around.
    bpy.ops.mesh.primitive_cylinder_add(vertices=256, radius=R, depth=L, end_fill_type='NOTHING')
    high = bpy.context.active_object
    high.name = 'BarkHigh'
    bm = bmesh.new()
    bm.from_mesh(high.data)
    bmesh.ops.subdivide_edges(bm, edges=[e for e in bm.edges if abs((e.verts[0].co - e.verts[1].co).normalized().z) > 0.9], cuts=180, use_grid_fill=False)
    for v in bm.verts:
        x = v.co.z
        a = math.atan2(v.co.y, v.co.x)
        # Ridges along the root: periodic around (24 ridges) and along (wavy, period L) so the texture tiles.
        u = (x / L + 0.5) * 2 * math.pi
        ridge = math.sin(a * 24 + 0.8 * math.sin(u * 2) + 0.5 * math.sin(u * 5 + a * 3))
        ridge = abs(ridge) ** 0.6
        crack = 0.5 + 0.5 * math.sin(a * 7 + u * 3)
        k = 1 + 0.07 * ridge - 0.05 * (crack ** 6) + 0.015 * math.sin(u * 11 + a * 13)
        v.co.x *= k
        v.co.y *= k
    bm.to_mesh(high.data)
    bm.free()
    bpy.ops.object.shade_smooth()
    # Bark colours from the dead tree trunk (Poly Haven, CC0), cylindrical along the root.
    root = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(TEX.rstrip('/\\')))), 'models', 'dead_tree_trunk', '2k')
    cands = []
    for dp, _, fs in os.walk(root):
        cands += [os.path.join(dp, f) for f in fs if f.lower().endswith(('.jpg', '.png'))]
    diff = next((f for f in cands if 'diff' in os.path.basename(f).lower()), None)
    log('bark colours', diff)
    mat = bpy.data.materials.new('BarkHigh')
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes['Principled BSDF']
    bsdf.inputs['Roughness'].default_value = 0.85
    if diff:
        t = nt.nodes.new('ShaderNodeTexImage')
        t.image = img(diff)
        t.extension = 'REPEAT'
        tc = nt.nodes.new('ShaderNodeTexCoord')
        mp = nt.nodes.new('ShaderNodeMapping')
        mp.inputs['Scale'].default_value = (1.6, 1.6, 1.6)
        nt.links.new(tc.outputs['UV'], mp.inputs[0])
        nt.links.new(mp.outputs[0], t.inputs[0])
        # Darker and redder than the trunk: damp roots.
        hsv = nt.nodes.new('ShaderNodeHueSaturation')
        hsv.inputs['Value'].default_value = 0.75
        nt.links.new(t.outputs[0], hsv.inputs['Color'])
        nt.links.new(hsv.outputs[0], bsdf.inputs['Base Color'])
    else:
        bsdf.inputs['Base Color'].default_value = (0.18, 0.12, 0.08, 1)
    high.data.materials.append(mat)
    # Low: a plain cylinder with u along the root and v once around.
    bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=R, depth=L, end_fill_type='NOTHING')
    low = bpy.context.active_object
    low.name = 'BarkLow'
    me = low.data
    uv = me.uv_layers.new(name='UVMap')
    for poly in me.polygons:
        for li in poly.loop_indices:
            co = me.vertices[me.loops[li].vertex_index].co
            a = math.atan2(co.y, co.x)
            uv.data[li].uv = ((co.z / L) + 0.5, (a / (2 * math.pi)) % 1.0)
    # Fix the seam: faces that span the wrap get v + 1 on the low side.
    for poly in me.polygons:
        vs = [uv.data[li].uv.y for li in poly.loop_indices]
        if max(vs) - min(vs) > 0.5:
            for li in poly.loop_indices:
                if uv.data[li].uv.y < 0.5:
                    uv.data[li].uv.y += 1.0
    # The high mesh's UV for the bark colours (cylindrical as well).
    hu = high.data.uv_layers.new(name='UVMap')
    for poly in high.data.polygons:
        for li in poly.loop_indices:
            co = high.data.vertices[high.data.loops[li].vertex_index].co
            hu.data[li].uv = ((co.z / L) + 0.5, (math.atan2(co.y, co.x) / (2 * math.pi)) % 1.0)
    bmat, images = bake_target('RootBark', 512)
    low.data.materials.append(bmat)
    bake(high, low, bmat, images, 0.02)
    for kind, (im, _) in images.items():
        save(im, os.path.join(OUT, f'root_bark_{kind}.png'))
    bpy.data.objects.remove(high, do_unlink=True)
    bpy.data.objects.remove(low, do_unlink=True)


trail_rocks()
root_bark()
log('done', OUT)
