# Capuchin model

capuchin.glb, fur_map.png and fur_dir.png were built for this project from scratch in Blender
(tools/monkey/build_monkey.py and tools/monkey/author_actions.py): a skin-modifier body from a joint graph,
an armature, heat-map weights, procedural colour, fur and normal bakes, and procedurally keyed actions.
No third-party mesh, texture, rig or animation is included, so there is no upstream licence to carry.

The project's own licence applies to these files.

## Sources searched and not used

A rigged, licensed capuchin was looked for first in the Objaverse mirror of Sketchfab models
(https://huggingface.co/datasets/allenai/objaverse, metadata shards 000-000 to 000-159; filtered on
capuchin, monkey, chimp, primate, macaque, baboon, lemur, ape, gibbon, orangutan; licence by or cc0;
animationCount above 0). Seven candidates were downloaded to a scratch folder and rendered:

| Uid | Name | Author | Licence | Why not used |
| --- | --- | --- | --- | --- |
| 8955fb5b9c9b4e169456ccbae7c465f7 | MONKEY | dinesdiabolik | by | 34k tris, 28 MB, humanoid deity rig, scale off by 100x |
| 3ba199e0a78546598f868e86d78495a0 | Simio Monkey dancing | pepetrincado | by | dark upright chimp, no tail, one dance clip, 24k tris |
| 31b6fe0b092d4608b69a51b6b51f9ded | Monkey Low Poly Rigged | Henrique.Fregona | by | stylised, not realistic |
| c2f52afa064f44a6a8aa1e73bf92b4ae | Monkey | tomkranis | by | cartoon |
| 2a4d2840fc904211bab65e2c4a9f52a0 | Monkey_Animated | evanbuuuuu | by | prop on a dynamite stick, 7 bones |
| 240e658c3aeb4cc4aac754083ced806a | Monkey Idle | Davy Chang | by | cartoon proportions |
| 270e0fd4de2342329c7d5c82a77f4f37 | Monkey 2 8 | chaos918 | by | mixamo-derived rig, stylised |

None is a realistic, rigged capuchin, so none was incorporated. The licence field is the Objaverse metadata
value ("by" is Creative Commons Attribution); the per-model licence text was not copied because no model
ships.

## Round 2: head and hands rebuilt (route taken)

1. Objaverse searched again with the animation filter removed (all 160 metadata shards; licence by or cc0;
   660 primate candidates, 48 thumbnails checked). Only cartoons, plush toys, statues, skulls and one T-pose
   chimpanzee (Free Base Chimp, 112k faces); no realistic capuchin, so nothing was incorporated.
2. Local image-to-3D through the ComfyUI gateway: no Hunyuan3D, TRELLIS or TripoSR model or nodes are
   installed, so it was not run.
3. Used: the head, eyes, ears and five-digit hands and feet were re-sculpted in Blender
   (tools/monkey/build_monkey.py). The shipped files remain original work with no upstream licence.
