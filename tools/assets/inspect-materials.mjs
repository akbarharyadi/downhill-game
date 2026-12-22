// Print material slots, texture sizes and alpha info of a glTF file.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(process.argv[2]);
for (const m of doc.getRoot().listMaterials()) {
  console.log('mat', JSON.stringify(m.getName()), 'alpha', m.getAlphaMode(), m.getAlphaCutoff(), 'double', m.getDoubleSided(), 'base', m.getBaseColorFactor().map((v) => v.toFixed(2)).join(','), 'rough', m.getRoughnessFactor(), 'metal', m.getMetallicFactor());
  for (const [slot, t] of [['base', m.getBaseColorTexture()], ['mr', m.getMetallicRoughnessTexture()], ['normal', m.getNormalTexture()], ['occ', m.getOcclusionTexture()], ['emis', m.getEmissiveTexture()]])
    if (t) console.log('   ', slot, t.getMimeType(), t.getSize()?.join('x'), t.getURI());
  console.log('   exts', m.listExtensions().map((e) => e.extensionName).join(','));
}
const skins = doc.getRoot().listSkins();
console.log('skins', skins.length, skins.map((s) => s.listJoints().length));
console.log('anims', doc.getRoot().listAnimations().length);
for (const n of doc.getRoot().listNodes()) if (n.getMesh()) console.log('meshnode', n.getName(), n.getMesh().listPrimitives().map(p => (p.getIndices()?.getCount() ?? 0) / 3 + ' tris ' + p.listSemantics().join(',') + ' ' + p.getMaterial()?.getName()).join(' | '));
