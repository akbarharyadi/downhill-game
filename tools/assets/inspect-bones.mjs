// Print world positions (bind pose) of the named nodes of a glTF file.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(process.argv[2]);
const want = process.argv[3] ? new RegExp(process.argv[3]) : /./;
for (const n of doc.getRoot().listNodes()) if (want.test(n.getName())) console.log(n.getName().padEnd(14), n.getWorldTranslation().map((v) => v.toFixed(3)).join(', '), ' s', n.getScale().map((v) => v.toFixed(2)).join(','), ' r', n.getRotation().map((v) => v.toFixed(2)).join(','));
