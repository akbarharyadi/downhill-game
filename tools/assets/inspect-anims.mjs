// List the animation clips of a glTF file with their duration and channel count.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(process.argv[2]);
for (const a of doc.getRoot().listAnimations()) {
  let max = 0;
  for (const s of a.listSamplers()) max = Math.max(max, s.getInput()?.getMax([0])[0] ?? 0);
  console.log(a.getName().padEnd(36), max.toFixed(2) + 's', a.listChannels().length + ' ch');
}
console.log('skins', doc.getRoot().listSkins().map((s) => s.listJoints().length), 'meshes', doc.getRoot().listMeshes().length);
