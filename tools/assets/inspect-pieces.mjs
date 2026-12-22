// List the connected pieces of every mesh in a glTF/GLB (bounds and triangle count), to plan a split of a model.
//   node tools/assets/inspect-pieces.mjs <file> [mesh-name-regex] [min-tris]
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const [file, re = '.', minTris = '0'] = process.argv.slice(2);
const doc = await io.read(file);
const f = (a) => a.map((v) => v.toFixed(3).padStart(7)).join(' ');
for (const node of doc.getRoot().listNodes()) {
  const mesh = node.getMesh();
  console.log(`node ${node.getName()} t=[${f(node.getTranslation())}] mesh=${mesh?.getName() ?? '-'}`);
  if (!mesh || !new RegExp(re).test(mesh.getName())) continue;
  mesh.listPrimitives().forEach((prim, pi) => {
    const a = prim.getAttribute('POSITION');
    const pos = [];
    for (let i = 0; i < a.getCount(); i++) pos.push(a.getElement(i, [0, 0, 0]));
    const idx = prim.getIndices().getArray();
    const par = pos.map((_, i) => i);
    const find = (x) => {
      while (par[x] !== x) x = par[x] = par[par[x]];
      return x;
    };
    const seen = new Map();
    pos.forEach((v, i) => {
      const k = v.map((x) => Math.round(x * 4000)).join(',');
      if (seen.has(k)) par[find(i)] = find(seen.get(k));
      else seen.set(k, i);
    });
    for (let t = 0; t < idx.length; t += 3) {
      par[find(idx[t + 1])] = find(idx[t]);
      par[find(idx[t + 2])] = find(idx[t]);
    }
    const groups = new Map();
    for (let t = 0; t < idx.length; t += 3) {
      const r = find(idx[t]);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(t / 3);
    }
    console.log(`  prim ${pi} material=${prim.getMaterial()?.getName()} pieces=${groups.size}`);
    let k = 0;
    for (const tris of groups.values()) {
      if (tris.length < Number(minTris)) continue;
      const mn = [Infinity, Infinity, Infinity];
      const mx = [-Infinity, -Infinity, -Infinity];
      for (const t of tris)
        for (let c = 0; c < 3; c++) {
          const v = pos[idx[t * 3 + c]];
          for (let j = 0; j < 3; j++) {
            mn[j] = Math.min(mn[j], v[j]);
            mx[j] = Math.max(mx[j], v[j]);
          }
        }
      console.log(`    #${k++} tris ${String(tris.length).padStart(5)} min [${f(mn)}] max [${f(mx)}]`);
    }
  });
}
