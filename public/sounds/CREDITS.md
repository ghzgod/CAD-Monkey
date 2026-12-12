# Sound credits

Every sound here is a real recording under **Creative Commons 0** (https://creativecommons.org/publicdomain/zero/1.0/).
The licence was read on each sound's own Freesound page before its high-quality preview was downloaded. Nothing is
synthesised; the countdown voice is a real recorded voice, so no text-to-speech was used.

Processing (offline, not shipped): slice, mono, remove DC, 5 ms pre-onset trim, 5 ms fade in, 20 ms fade out, level
matching, Opus in Ogg (64 kb/s) plus AAC m4a fallback. Loops have equal-power crossfaded ends.

| File | Use | Source | Author | Licence | Cut |
| --- | --- | --- | --- | --- | --- |
| `ui/launch_press` | the Launch press: one soft rubber-button press | [rubber button on electric device](https://freesound.org/people/ShJafari/sounds/747199/) | ShJafari | CC0 1.0 | 0.12 to 0.42 s |
| `ui/three, two, one` | the countdown voice (a real recorded voice, no synthesis, no Kokoro); each word sliced and band-passed 300 Hz to 3.4 kHz | [One Two Three Countdown Voice](https://freesound.org/people/EminYILDIRIM/sounds/608894/) | EminYILDIRIM | CC0 1.0 | 0.42-1.05, 1.50-2.15, 2.54-3.28 s |
| `ui/liftoff` | the liftoff cue: a radio key-up double click in the same comms band | [Walkie-talkie end of transmission](https://freesound.org/people/LukaCafuka/sounds/760245/) | LukaCafuka | CC0 1.0 | whole file, band-passed 300 Hz to 3.4 kHz |
| `flight/roar_start, roar_loop, roar_tail` | one motor burn: ignition, a 16 s plateau of random 0.8 to 1.3 s grains of the flattened recording (0.3 s equal-power crossfades), tail-off | [hobby rocket blastoff](https://freesound.org/people/reg7783/sounds/730041/) | reg7783 | CC0 1.0 | start 3.97-4.55 s, grains 5.45-7.80 s, tail 7.55-8.70 s |
| `flight/igniter` | igniter crackle | [Match Sizzle 02](https://freesound.org/people/squareal/sounds/237407/) | squareal | CC0 1.0 | 0 to 1.4 s |
| `flight/poof` | ejection charge poof, low-passed 3.2 kHz | [Poof.wav](https://freesound.org/people/ryansitz/sounds/387834/) | ryansitz | CC0 1.0 | 0.44 to 1.1 s |
| `flight/chute` | canopy rustle (camera within 5 m only) | [Cloth flaps](https://freesound.org/people/Maraboop/sounds/844390/) | Maraboop | CC0 1.0 | 1.3 to 4.7 s |
| `flight/land_soft` | soft landing: grass thump plus light plastic tap | [object falling on grass](https://freesound.org/people/F3ather/sounds/711443/) and [Soft Button/Switch Press](https://freesound.org/people/SirBagel/sounds/732816/) | F3ather, SirBagel | CC0 1.0 | thump whole, tap from the click |
| `flight/crash` | crash: plastic crack (high-passed 300 Hz) plus dull soil thud (low-passed 700 Hz) | [Breaking Plastic Hollow Crunching Crackling Break Snap - Slow & Soft](https://freesound.org/people/ChristopherJngs/sounds/868278/) and [HEAVY BAG DROP DIRT.wav](https://freesound.org/people/burbujafilms/sounds/392008/) | ChristopherJngs, burbujafilms | CC0 1.0 | crack 0.30-0.80 s, thud 12.85-13.9 s |
| `ambience/wind` | soft wind bed, 23 s loop, filtered 50 Hz to 1.4 kHz, low-passed again at runtime | [wind light calm soft breeze deep big gusty](https://freesound.org/people/kyles/sounds/454360/) | kyles | CC0 1.0 | 3 to 29 s |
| `ambience/rain` | light rain, 12 s loop, only when the rain flag is on | [Light rain.wav](https://freesound.org/people/Ryding/sounds/96729/) | Ryding | CC0 1.0 | 10 to 24 s |
| `ambience/skylark_1 to 3` | skylark phrases | [skylark.wav](https://freesound.org/people/squashy555/sounds/244357/) | squashy555 | CC0 1.0 | 1.0-4.2, 7.0-10.0, 13.0-16.4 s, high-passed 1.2 kHz |
| `ambience/skylark_4, 5` | skylark phrases | [lark-eq.wav](https://freesound.org/people/echobones/sounds/276536/) | echobones | CC0 1.0 | 5-8.3, 21-24.2 s, high-passed 1.2 kHz |
| `ambience/insects` | distant grasshopper, warm summer days only, rare | [Grasshopper](https://freesound.org/people/lauris3722/sounds/161720/) | lauris3722 | CC0 1.0 | 0.8 to 9.6 s, low-passed 9.5 kHz |

`manifest.json` lists every file; `src/audio/ui.js` loads from it. `buddy/` holds no audio (see `buddy/LICENSE.md`).

## Design

Routine interface sounds are gone. Only the Launch press and the countdown voice sound. The motor is one continuous
burn. Distance gives the speed-of-sound delay, inverse-distance level, a low-pass that falls with distance (air
absorption) and a slew-limited delay for a gentle doppler (at most 5 %). Master bus: gain, gentle compressor (-22 dB,
2.5:1), fast limiter (-4 dB, 20:1), soft ceiling at -1.6 dBFS (output stays under -1 dBFS).

## Shipped files, decoded

| File | Peak dBFS | DC | Clipped runs | Mains-hum bump dB |
| --- | --- | --- | --- | --- |
| `ambience/insects` | -20.3 | -2e-06 | 0 | 2.0 |
| `ambience/rain` | -6.0 | 5e-06 | 0 | 1.3 |
| `ambience/skylark_1` | -18.7 | -0.0 | 0 | 0.1 |
| `ambience/skylark_2` | -18.0 | -0.0 | 0 | 1.3 |
| `ambience/skylark_3` | -17.9 | -0.0 | 0 | 0.6 |
| `ambience/skylark_4` | -17.3 | -0.0 | 0 | 2.0 |
| `ambience/skylark_5` | -16.0 | 1e-06 | 0 | 1.2 |
| `ambience/wind` | -15.8 | 3e-06 | 0 | 0.5 |
| `flight/chute` | -0.8 | -7.5e-05 | 0 | 1.2 |
| `flight/crash` | -3.9 | 8.6e-05 | 0 | 2.0 |
| `flight/igniter` | -0.9 | -1e-06 | 0 | 0.0 |
| `flight/land_soft` | -5.8 | 0.000497 | 0 | 1.5 |
| `flight/poof` | -4.0 | -0.000245 | 0 | 0 |
| `flight/roar_loop` | -2.6 | 1.2e-05 | 0 | 0 |
| `flight/roar_start` | -6.7 | -6e-06 | 0 | 0.1 |
| `flight/roar_tail` | -3.3 | 4.8e-05 | 0 | 1.4 |
| `ui/launch_press` | -6.1 | -4e-06 | 0 | 7.4 |
| `ui/liftoff` | -8.6 | -1e-06 | 0 | 1.0 |
| `ui/one` | -11.9 | 1.3e-05 | 0 | 1.9 |
| `ui/three` | -6.9 | 1.6e-05 | 0 | 1.3 |
| `ui/two` | -7.2 | 1.7e-05 | 0 | 2.0 |

Spectrograms of every file are in `test/.shots/sounds/` (viewed). No clipping, no mains hum, no broadband hiss bed.
`ambience/insects` is a continuous 7 to 10 kHz band, kept only because it plays very quietly, rarely, in warm daylight.

## Measured at the master output, at in-app distances

K-weighted loudness at the output node (`test/sounds.drive.mjs`); momentary = loudest 400 ms; crest = peak over RMS in the
50 ms after onset. Separation = motor at the pad camera (5 m) minus the event.

| Event | Momentary LUFS | Peak dBFS | Onset crest dB | Under motor at 5 m |
| --- | --- | --- | --- | --- |
| press | -38.6 | -14.4 | 13.9 | 21.5 |
| three | -38.3 | -20.7 | 10.6 | 21.2 |
| two | -38 | -19.8 | 16.2 | 20.9 |
| one | -38.5 | -24.4 | 9 | 21.4 |
| liftoff | -38.5 | -20.6 | 11 | 21.4 |
| motor, rocketcam 1 m | -12.7 | -1.6 | 12.212936859083008 |  |
| motor, pad camera 5 m | -17.1 | -2.4 | 10.82908715556066 |  |
| motor, ground 40 m | -32 | -13.7 | 10.291512170155613 |  |
| igniter, pad 5 m | -45.7 | -16.9 | 25 | 28.6 |
| poof from altitude, 60 m | -37.1 | -16 | 8.6 |  |
| chute rustle, 3 m | -38.2 | -16.8 | 12.1 | 21.1 |
| soft landing, 40 m | -45.2 | -20.7 | 18.9 | 28.1 |
| crash, 40 m | -33.9 | -11.8 | 9.7 |  |
| skylark | -51.2 | -42.9 | 15.2 | 34.1 |
| insects | -57 | -44.6 | 13.2 | 39.9 |
| wind bed at 4 m/s | -51.8 | -38.6 | n/a | 34.7 |
| rain | -49.1 | -24.8 | n/a | 32 |

Motor plateau envelope periodicity (max normalised autocorrelation of the detrended 50 ms envelope, lags 0.25 to 2 s;
under 0.3 means none): recorded plateau 0.160; captured at 1 m 0.194, 5 m 0.188, 40 m 0.234.

## Rejected candidates

| Candidate | Why |
| --- | --- |
| Freesound 67628 (qubodup radio countdown) | built-in radio hiss bed |
| Freesound 403034 (Dragunnitum deep voice) | broadband processed trailer voice |
| Freesound 627798 (Leonardmedia.nl "3-2-1-liftoff") | word content and order not verifiable |
| Freesound 262551, 400719 | countdown voices with music or heavy processing |
| Freesound 774270, 774245 (TheLittleCrow) | steady, designed-looking beds |
| Freesound 515123, 318688, 203264, 617902, 404435 | band-limited bed, limiter snap, periodic comb, pulsed, bottle-rocket events |
| Freesound 343959, 471204 (poof) | synthetic harmonic tones, flat broadband |
| Freesound 578702 (grasshopper singing) | tonal pulse train, looks synthetic |
| Earlier set | tropical birds, cap-gun pop, body collapse, 1 s loop buzz, spring thunk: removed by design |
