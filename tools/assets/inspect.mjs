import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/core';
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
for (const f of process.argv.slice(2)) {
  const doc = await io.read(f);
  const root = doc.getRoot();
  const scene = root.listScenes()[0];
  const b = getBounds(scene);
  console.log('==', f.split('/').pop(), 'size', b.max.map((v,i)=>(v-b.min[i]).toFixed(2)).join('x'), 'min', b.min.map(v=>v.toFixed(2)).join(','));
  for (const n of root.listNodes()) { const m = n.getMesh(); if (!m) continue;
    for (const p of m.listPrimitives()) { const idx = p.getIndices(); const tri = (idx ? idx.getCount() : p.getAttribute('POSITION').getCount())/3;
      console.log('  node', n.getName(), 'tris', tri, 'attrs', p.listSemantics().join(','), 'mat', p.getMaterial()?.getName(), p.getMaterial()?.getAlphaMode(), 't', n.getTranslation().map(v=>v.toFixed(2)).join(','), 's', n.getScale().map(v=>v.toFixed(2)).join(',')); } }
  console.log('  textures', root.listTextures().map(t=>t.getURI()+' '+t.getSize()?.join('x')).join(' | '));
}
