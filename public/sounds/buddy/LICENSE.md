# Buddy sounds

No audio files ship here. The monkey makes no sound.

The owner asked for genuine capuchin (Cebus or Sapajus) calls only, with a licence that allows redistribution. A
search of Freesound (CC0 filter) and Wikimedia Commons found none:

| Candidate | Why it was rejected |
| --- | --- |
| Freesound 733641, "Alien Capuchin Monkey Sound effect" (Mastersoundboy2005, CC0) | tagged Alien, Creature, Monster, Robot: a designed effect, not a recording of a capuchin |
| Freesound 7252, "Undokai.mp3" by the user "Capuchin" (CC0) | tagged children, field, japan: a recording of children, not of the animal; "Capuchin" is the uploader's name |
| Commons "Capuchins.ogg" (CC BY 3.0) | a spoken pronunciation for a play, and an attribution licence |
| Commons "Capuchin Crypt.ogg" (CC0) | a spoken reading of an article about a crypt |
| Earlier files (chirp_a, chirp_b, spider, alarm, chatter) | a spider monkey, a vervet alarm call, an effects-pack "alien" sound and an unidentified "monkey": other species or alarm sounds, removed |

`index.json` is an empty list, which `src/buddy/sounds.js` reads as "no calls". To add one later, put a verified
capuchin recording here as `<name>.ogg` (Opus) and `<name>.m4a` (AAC), list `<name>` in `index.json`, and record
its source page, author and licence in this file.
