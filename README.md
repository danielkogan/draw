# Dino Coloring

A 3D dinosaur you can paint with your finger, like the interactive panel at Naturalis.

## Open it

**https://danielkogan.github.io/draw/**

Open the link in Safari on the iPad, then tap Share → Add to Home Screen. It opens full screen like an app and keeps working offline after the first visit.

The site is served by GitHub Pages from the `main` branch, so anything merged into `main` goes live automatically.

## Controls

- drag a finger on the dinosaur to paint; drag on the empty background to rotate; pinch with two fingers to zoom
- the spray cans on the shelf are the colors, then the patterns (zebra, sand, rainbow, leopard and more), then a color of your own; swipe the shelf sideways if they don't all fit
- under the shelf: the width of the spray (3 sizes), and what your finger does: spray, fill an area, erase, or rotate without painting. Paint builds up softly with a speckled edge, and holding the finger still keeps spraying
- in the top right corner: undo, clear, and save a picture (on iPad, choose "Save Image" to put it in Photos). The palette button, for dinosaurs made from a model, paints the colors the model came with (undo brings your painting back). The "i" button shows who made the models
- each dinosaur's coloring is saved in the browser automatically

## How it works

- `dinos.js`: each dinosaur is a signed distance field (SDF) built from smoothly blended ellipsoids and cones (and cuts: mouth lines, nostrils). The mesh is built with surface nets.
- `tools/meshsdf.mjs`: dinos made from a model file (`model` in `dinos.js`). Reads a `.glb`, turns it into a signed distance field and meshes it with the same surface nets, so painting works the same way. Eyes, teeth and other separate pieces are merged into one body; the model's own eyeballs become the app's eyes. An animated model can be frozen in any moment of an animation (`pose`), and `inflate` thickens parts too thin for the grid, such as wings. `drop` and `body` leave out parts of the file that aren't the dinosaur, such as feathers on flat cards or other animals.
- `tools/relief.mjs`: for a model dino with `relief: true`, bakes the model's normal and occlusion maps (or, if it has no normal map, the folds sculpted in its surface) into `meshes/<id>-relief.png`, which has a patch for every quad like the paint atlas. The app draws the model's own wrinkles and folds from it in place of the scales. With `scales: true` it also takes the fine scales out of the model's colors, for models that only have them there (the T-rex), and the patches are finer than the paint's. `node tools/relief.mjs trex` bakes it against the mesh already in `meshes/` without touching the mesh (about 5 minutes for the T-rex); `bake.mjs` rebakes it with the mesh, as both must match.
- `tools/colors.mjs`: for a model dino with `colors: true`, bakes the model's own colors into `meshes/<id>-colors.png`, laid out like the paint atlas, for the palette button. With `scales: true` the colors leave out the shading that is already in the relief, so bake the relief first. `node tools/colors.mjs` bakes them against the meshes already in `meshes/` without touching the meshes; `bake.mjs` rebakes them with the mesh. JPEG textures are converted with macOS's `sips`.
- `meshes/`: the meshes, baked ahead of time on a computer so the iPad only loads them; `meshfile.js` is their format.
- `worker.js`: loads the mesh in the background (or builds it on the spot if its file is missing) and prepares it for painting.
- `paint.js`: paint is stored in a texture atlas rather than in vertex colors, so strokes can be finer than the mesh. Each quad of the mesh owns a small patch of texels whose borders line up with its neighbours, so there are no seams.
- `skin.js`: the dinosaur's skin. Scales are drawn in the shader on top of the paint, so they show through every color. Patterns are computed per pixel from the position on the body; a second atlas holds how much of each pattern covers a texel. The same code draws the labels of the patterned spray cans.
- `grid.js`: a spatial grid over triangles, so the brush only checks what is near the finger.
- `app.js`: the Three.js scene, painting, fill, undo and saving. A frame is drawn only when something changed, and the resolution drops automatically if the frame rate is low.
- `vendor/`: a local copy of three.js r160, so no CDN is needed. The import in `OrbitControls.js` is changed to a relative path because Safari before 16.4 has no import maps.
- `sw.js` and `manifest.json`: the service worker that caches files for offline use, and the home-screen app manifest.

## Changing the dinosaurs

After editing `dinos.js`, rebake the meshes:

```bash
node tools/bake.mjs
```

Dinos made from model files need the file in `models/` to rebake. The files are large, so git ignores them; download them again from the links below.

## Models by other people

- T-rex: ["Tyrannosaurus rex – Animated"](https://sketchfab.com/3d-models/tyrannosaurus-rex-animated-3f39bdd3b5ee4e9494700c6addf51c23) by [Animal Animator](https://animalanimator.com/free-3d-animated-t-rex-reference/), licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). Changed: remeshed into a single surface for painting, eyes replaced, colors baked onto the new surface, normal map and the scales in the colors baked into a relief for it, other textures and animations dropped. Save the glTF download as `models/trex-aa.glb`.
- Brachiosaurus: ["Brachiosaurus realistic"](https://sketchfab.com/3d-models/brachiosaurus-realistic-0846c18d1b0e4fdfba4e9c528ae5ecac) by [Nazar Striletskyj](https://sketchfab.com/Nazarstr), licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). Changed: remeshed into a single, slightly thicker surface for painting, eyes replaced, colors and sculpted folds baked onto the new surface. Save the GLB download (4k textures) as `models/brachiosaurus-ns.glb`.
- Triceratops: ["Triceratops dinosaur"](https://sketchfab.com/3d-models/triceratops-dinosaur-87527079bad44917ab1b98a456b46c7e) by [wojciechmiedziocha](https://sketchfab.com/wojciechmiedziocha), licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). Changed: remeshed into a single surface for painting, eyes added, colors baked onto the new surface, normal and occlusion maps baked into a relief for it. Save the glTF download as `models/triceratops-wm.glb`.
- Stegosaurus: ["Stegosaur dinosaur"](https://sketchfab.com/3d-models/stegosaur-dinosaur-34e641dcf62c437c844156d7ad2e68b8) by [wojciechmiedziocha](https://sketchfab.com/wojciechmiedziocha), licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). Changed: remeshed into a single, slightly thicker surface for painting, eyes replaced, colors baked onto the new surface, normal and occlusion maps baked into a relief for it. Save the GLB download (4k textures) as `models/stegosaurus-wm.glb`.
- Ankylosaurus: ["Ankylosaurus"](https://sketchfab.com/3d-models/ankylosaurus-163daf7cc0664671b017ea874766e809) by [InaLaAtzu](https://sketchfab.com/InaLaAtzu), licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). Changed: remeshed into a single surface for painting, eyes replaced, colors baked onto the new surface, normal maps baked into a relief for it. Save the GLB download (2k textures) as `models/ankylosaurus-ila.glb`.
- Pteranodon: ["Male Pteranodon - Natural Locomotion Rig"](https://sketchfab.com/3d-models/male-pteranodon-natural-locomotion-rig-cfc9ae11a807447dbcaece3753ded59f) by [Animal Animator](https://animalanimator.com/free-3d-animated-male-pteradon/), licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). Changed: frozen in one moment of its takeoff animation, remeshed into a single, slightly thicker surface for painting, eyes replaced, colors baked onto the new surface, normal and occlusion maps baked into a relief for it. Save the GLB download (4k textures) as `models/pteranodon-aa.glb`.
- Pachycephalosaurus: ["Pachycephalosaurus"](https://sketchfab.com/3d-models/pachycephalosaurus-e26e52b6194b499fa86361245919eb4a) by [seirogan](https://sketchfab.com/seirogan), licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). Changed: remeshed into a single surface for painting, eyes replaced, colors baked onto the new surface, normal map baked into a relief for it. Save the GLB download (2k textures) as `models/pachycephalosaurus-sg.glb`.
- Carnotaurus: ["Carnotaurus"](https://sketchfab.com/3d-models/carnotaurus-1e9631d0fa534b049b64e6e97f7d307b) by [PAndras](https://sketchfab.com/PusztaiAndras), licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). Changed: frozen in one moment of its animation, remeshed into a single, slightly thicker surface for painting, eyes replaced, colors baked onto the new surface, normal and occlusion maps baked into a relief for it. Save the GLB download (4k textures) as `models/carnotaurus-pa.glb`.
- Velociraptor: ["Velociraptor"](https://sketchfab.com/3d-models/velociraptor-b227da6c817043ab9a249dbbd127db67) by [Tomas Ibar](https://sketchfab.com/tomasibar), licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). Changed: remeshed into a single, slightly thicker surface for painting, eyes replaced, colors baked onto the new surface, normal and occlusion maps baked into a relief for it. Save the GLB download (4k textures) as `models/velociraptor-ti.glb`.
- Spinosaurus: ["Spinosaurus"](https://sketchfab.com/3d-models/spinosaurus-4f2332ee93874d59a55fb60ed2873ec2) by [Julian Johnson-Mortimer](https://sketchfab.com/FreddyFoxFreddy), licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). Changed: remeshed into a single, slightly thicker surface for painting, eyes replaced, colors baked onto the new surface, sculpted folds baked into a relief for it. Save the GLB download (4k textures) as `models/spinosaurus-jjm.glb`.
- Dilophosaurus: ["Dilophosaurus"](https://sketchfab.com/3d-models/dilophosaurus-d09b3aa874db4e1cbf29a14797ca351f) by [Marcel Schanz](https://sketchfab.com/mschanz), licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). Changed: remeshed into a single, slightly thicker surface for painting, eyes replaced, colors baked onto the new surface, normal and occlusion maps baked into a relief for it. Save the GLB download (4k textures) as `models/dilophosaurus-ms.glb`.
- Therizinosaurus: ["Therizinosaurus"](https://sketchfab.com/3d-models/therizinosaurus-1fa8b9e2dd4b40c9b8ffcaead0bd8e66) by [Julian Johnson-Mortimer](https://sketchfab.com/FreddyFoxFreddy), licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). Changed: feathers and young left out, remeshed into a single, slightly thicker surface for painting, eyes replaced, colors baked onto the new surface, sculpted folds baked into a relief for it. Save the GLB download (4k textures) as `models/therizinosaurus-jjm.glb`.
- Dimetrodon: ["Dimetrodon"](https://sketchfab.com/3d-models/dimetrodon-22bd8154e3c54d1887fec7d275fa4d1f) by [Jazz Vincent](https://sketchfab.com/JazzVincent), licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). Changed: remeshed into a single, slightly thicker surface for painting, eyes replaced, colors baked onto the new surface, normal maps baked into a relief for it. Save the GLB download (2k textures) as `models/dimetrodon-jv.glb`.
- Styxosaurus: ["styxosaurus snowii"](https://sketchfab.com/3d-models/styxosaurus-snowii-c0ee838a9345458b91ef2cca3ba94542) by [Julian Johnson-Mortimer](https://sketchfab.com/FreddyFoxFreddy), licensed under [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/). Changed: remeshed into a single, slightly thicker surface for painting, eyes replaced, colors baked onto the new surface, the shape of its surface baked into a relief for it. Save the GLB download (4k textures) as `models/styxosaurus-jjm.glb`.

A painting is tied to the mesh it was made on, so a dinosaur whose mesh changes loses the paintings already made on it. Only rebake the dinosaurs you changed (`node tools/bake.mjs trex`).

## Development

To try changes on the iPad before merging them into `main`, serve the folder from your Mac:

```bash
./serve.sh
```

It prints an address like `http://192.168.x.x:8000`. Open it in Safari on the iPad (the iPad and the Mac must be on the same Wi-Fi network). If macOS asks whether to allow incoming connections for `python3`, click Allow.
