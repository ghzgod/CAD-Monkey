# Sound credits

Every sound in this folder is a real recording, released under **Creative Commons 0** (public domain dedication,
https://creativecommons.org/publicdomain/zero/1.0/). The licence was read on each sound's own Freesound page before its
preview was downloaded. Nothing is synthesised. The source for each file is the Freesound high-quality preview stream
(the original uploads need a login), or, for the birds, the CC0 Opus files in the Tidewater project's audio folder, which
are themselves Freesound previews.

Processing (an offline script, not shipped): slice, mono, remove DC offset (and a 20 Hz high-pass on files over 0.4 s),
trim to 5 ms before the onset, 5 ms fade in and 20 ms fade out, loudness normalisation, then Opus in Ogg (64 kb/s,
48 kHz) plus AAC in m4a (64 kb/s) as the fallback. Loops carry no fades: their ends are an equal-power crossfade.

| File | Use | Source | Author | Licence | Cut |
| --- | --- | --- | --- | --- | --- |
| `ui/click_on` | toggle on: first click of the recording | [Toggle switch On Off](https://freesound.org/people/cookies+policy/sounds/556636/) | cookies+policy | CC0 1.0 | 0.05 to 0.30 s |
| `ui/click_off` | toggle off: second click of the recording | [Toggle switch On Off](https://freesound.org/people/cookies+policy/sounds/556636/) | cookies+policy | CC0 1.0 | 0.44 to 0.60 s |
| `ui/tick` | light detent | [Switch-090](https://freesound.org/people/Moulaythami/sounds/842480/) | Moulaythami | CC0 1.0 | 0 to 0.29 s |
| `ui/thunk` | solid press, heavy switch body (played with launch_button by thunk()) | [Industrial Switch With Spring](https://freesound.org/people/cookies+policy/sounds/556635/) | cookies+policy | CC0 1.0 | 0 to 1.6 s |
| `ui/launch_button` | chunky arcade button press (first press) | [Classic Arcade Button with Cherry Game Switch - Multiple Presses](https://freesound.org/people/reolbox/sounds/869751/) | reolbox | CC0 1.0 | 0.30 to 1.0 s |
| `ui/key_armed` | key turning in a lock, ratchet (armed) | [lock_turn_right.wav](https://freesound.org/people/fractionalist/sounds/649108/) | fractionalist | CC0 1.0 | whole file |
| `ui/key_disarmed` | key turning back, single clack (disarmed) | [Key Turn without Ignition](https://freesound.org/people/microman502/sounds/818298/) | microman502 | CC0 1.0 | 1.40 to 2.3 s |
| `ui/cover_open` | plastic lid snapping open | [open plastic lid quiet.WAV](https://freesound.org/people/rpew1/sounds/108479/) | rpew1 | CC0 1.0 | 2.9 to 3.65 s |
| `ui/cover_close` | plastic lid snapping shut | [close plastic lid.WAV](https://freesound.org/people/rpew1/sounds/108473/) | rpew1 | CC0 1.0 | 1.8 to 2.6 s |
| `flight/igniter` | match sizzle, the igniter fizz | [Match Sizzle 02](https://freesound.org/people/squareal/sounds/237407/) | squareal | CC0 1.0 | whole file |
| `flight/pop` | cap gun crack, the ejection charge | [Cap Gun Bang](https://freesound.org/people/Fission9/sounds/452815/) | Fission9 | CC0 1.0 | 0 to 0.7 s |
| `flight/thud` | a body collapsing into grass, the landing | [Collapsing in grass.MP3](https://freesound.org/people/SoundsForHim/sounds/395567/) | SoundsForHim | CC0 1.0 | 0.6 to 1.5 s |
| `flight/chute` | cloth flapping, the chute rustle | [Cloth flaps](https://freesound.org/people/Maraboop/sounds/844390/) | Maraboop | CC0 1.0 | 1.3 to 4.7 s |
| `flight/roar_start, roar_loop, roar_tail` | real hobby rocket motor launch: ignition (3.97 to 4.52 s), plateau (5.40 to 6.70 s, level-flattened and crossfaded into a seamless 1.0 s loop), tail-off (6.70 to 8.20 s). The clipped peak at 4.5 to 5.3 s is not used | [hobby rocket blastoff](https://freesound.org/people/reg7783/sounds/730041/) | reg7783 | CC0 1.0 | see text |
| `ambience/gust` | single wind gust | [WindGust](https://freesound.org/people/phuonglamb/sounds/738085/) | phuonglamb | CC0 1.0 | whole file |
| `ambience/rain` | light rain, 12 s loop with a 2 s equal-power crossfade, high-passed at 200 Hz | [Light rain.wav](https://freesound.org/people/Ryding/sounds/96729/) | Ryding | CC0 1.0 | 10 to 24 s |
| `ambience/bird_1` to `bird_4` | four songbird calls, one-shots | [Birds in Rainforest - Volcanoes National Park (Hawaii) 2](https://freesound.org/people/coalcon/sounds/636071/), [... 1](https://freesound.org/people/coalcon/sounds/636072/), [Tropical Birds.wav](https://freesound.org/people/dubminister/sounds/214676/) (slices of the Tidewater project's `bird_forest.ogg`, which does not record which slice came from which) | coalcon, dubminister | CC0 1.0 | slices 1, 3, 5, 8 |
| `ambience/bird_5`, `bird_6` | two dove coo phrases, one-shots | [mourning_dove _2017-06-06.wav](https://freesound.org/people/nathankwright/sounds/456930/) (slices of the Tidewater project's `bird_dove.ogg`) | nathankwright | CC0 1.0 | phrases 1 and 4 |

`manifest.json` lists every file by name; `src/audio/ui.js` loads them from it. `buddy/` holds no audio (see
`buddy/LICENSE.md`).

## Loudness

Short transients (under 0.4 s) are peak-normalised; everything else to an integrated loudness target, with a cap of
-1 dBFS peak. Where a peaky sound hits the cap first (the plastic-lid snaps, the igniter crackle, the chute), it sits
below its target. Flight sounds were targeted relative to each other by how loud the real thing is: roar loop
-16 LUFS, igniter -26, chute -28, gust and rain about -30; pop -3 dBFS peak, thud -6 dBFS peak, birds -24 dBFS peak
(doves -20). `roar_start` and `roar_tail` carry the same gain as `roar_loop`, matched by RMS at the junction, so the
three join without a step. Measured on the shipped Ogg files (decoded):

| File | Seconds | Peak dBFS | Integrated LUFS |
| --- | --- | --- | --- |
| `ambience/bird_1` | 1.46s | -24.2 | -38.3 |
| `ambience/bird_2` | 1.22s | -23.9 | -35.5 |
| `ambience/bird_3` | 1.54s | -23.7 | -36.7 |
| `ambience/bird_4` | 1.29s | -23.7 | -37.5 |
| `ambience/bird_5` | 3.10s | -20.0 | -29.1 |
| `ambience/bird_6` | 3.34s | -20.0 | -30.8 |
| `ambience/gust` | 3.76s | -16.5 | -29.6 |
| `ambience/rain` | 12.00s | -6.0 | -32.0 |
| `flight/chute` | 3.35s | -0.8 | -28.6 |
| `flight/igniter` | 2.02s | -0.9 | -30.6 |
| `flight/pop` | 0.55s | -3.3 | -27.1 |
| `flight/roar_loop` | 1.00s | -4.2 | -16.0 |
| `flight/roar_start` | 0.55s | -6.7 | -28.9 |
| `flight/roar_tail` | 1.50s | -2.7 | -19.5 |
| `flight/thud` | 0.82s | -5.8 | -25.4 |
| `ui/click_off` | 0.14s | -3.0 | n/a (under 0.4 s) |
| `ui/click_on` | 0.22s | -3.1 | n/a (under 0.4 s) |
| `ui/cover_close` | 0.78s | -1.1 | -27.6 |
| `ui/cover_open` | 0.53s | -1.1 | -23.7 |
| `ui/key_armed` | 1.23s | -5.3 | -17.9 |
| `ui/key_disarmed` | 0.75s | -1.1 | -24.0 |
| `ui/launch_button` | 0.70s | -2.9 | -29.1 |
| `ui/thunk` | 1.60s | -0.7 | -19.2 |
| `ui/tick` | 0.29s | -3.1 | n/a (under 0.4 s) |

All files: DC offset under 0.0001 of full scale, no run of three or more samples within 0.15 dB of full scale, no mains
hum (the strongest 50, 60, 100 or 120 Hz line stands under 10 dB above its neighbours on every file).

## Spectrogram check

A spectrogram and waveform of every shipped file is in `test/.shots/sounds/`. Candidates rejected on the way:

| Candidate | Reason |
| --- | --- |
| [road flare ignite burns](https://freesound.org/people/frankelmedico/sounds/348767/) (frankelmedico, CC0) | an unbroken broadband hiss bed for 6 s |
| [firecracker sparkler ignite, burn, fizzle out3](https://freesound.org/people/kyles/sounds/637527/) (kyles, CC0) | 70 s of flat broadband hiss, no events |
| [Cap_Gunshot](https://freesound.org/people/SunBanana/sounds/860182/) (SunBanana, CC0) | a constant band-limited noise floor under the shot, and the preview overshoots full scale by 5 dB |
| [Button 1.mp3](https://freesound.org/people/MultiMax2121/sounds/156859/) (MultiMax2121, CC0) | a 0.16 s full-band noise burst with no click character |
| [RocketThrustMaxx.wav](https://freesound.org/people/Maxx222/sounds/446764/) (Maxx222, CC0) | a flat, steady band-limited bed (a hiss bed), not clearly a motor |
| [Large Rocket Engine](https://freesound.org/people/Zovex/sounds/237974/), [Huge rocket motor startup](https://freesound.org/people/Not_Danny2462/sounds/321899/) | full-size engines: a smooth rumble or a dense broadband bed, not a hobby motor |
| [parachute_woosh1](https://freesound.org/people/malatestinic.com/sounds/723850/) (malatestinic.com, CC0) | a low rumble with no cloth flap |
| [Rain light 2 (rural)](https://freesound.org/people/jmbphilmes/sounds/200273/), [Light Rain](https://freesound.org/people/cubilon/sounds/408277/) | one is -27 dBFS peak and nearly empty, the other a flat hiss bed to 16 kHz with no drops |
| `hobby rocket blastoff`, 4.5 to 5.3 s | the preview overshoots full scale there (about 800 samples at or over 0.98), so that stretch is not used |
