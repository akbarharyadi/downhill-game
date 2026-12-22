// Print the vertex distribution of a glTF mesh by height slices (x/z extent per slice), to check orientation.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(process.argv[2]);
const axis = Number(process.argv[3] ?? 1);
for (const mesh of doc.getRoot().listMeshes()) {
  for (const p of mesh.listPrimitives()) {
    const pos = p.getAttribute('POSITION');
    const n = pos.getCount();
    const v = [0, 0, 0];
    let min = Infinity, max = -Infinity;
    for (let i = 0; i < n; i++) { pos.getElement(i, v); min = Math.min(min, v[axis]); max = Math.max(max, v[axis]); }
    const S = 10;
    const slices = Array.from({ length: S }, () => ({ n: 0, a: [Infinity, -Infinity], b: [Infinity, -Infinity] }));
    const o = [0, 1, 2].filter((k) => k !== axis);
    for (let i = 0; i < n; i++) {
      pos.getElement(i, v);
      const s = slices[Math.min(S - 1, Math.floor(((v[axis] - min) / (max - min)) * S))];
      s.n++;
      s.a = [Math.min(s.a[0], v[o[0]]), Math.max(s.a[1], v[o[0]])];
      s.b = [Math.min(s.b[0], v[o[1]]), Math.max(s.b[1], v[o[1]])];
    }
    console.log(mesh.getName(), 'axis', axis, 'range', min.toFixed(3), max.toFixed(3));
    slices.forEach((s, i) => console.log(`  ${i}: ${String(s.n).padStart(6)} verts  w1 ${(s.a[1] - s.a[0]).toFixed(2)}  w2 ${(s.b[1] - s.b[0]).toFixed(2)}`));
  }
}
