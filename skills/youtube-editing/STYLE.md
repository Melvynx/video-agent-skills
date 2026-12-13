# The YouTube style of the free pack

One look for every long video made with `youtube-editing`. It is fixed on purpose: simple, clean, the same every time. The values live at the top of `scripts/youtube.mjs` (`LOOK`, `VIEWS`, `MODES`) and in `templates/card.html`. Reference: `examples/canva/` (the plan of a real video and its contact sheet) and [the finished video](https://www.tella.com/video/vid_cmx7a2ksg016i08lad2y6goeu/view).

## The look

- **Background**: plain white (`#F5F5F4`), nothing else on it.
- **Cards**: the screen and the face are rounded cards (26 px corners) with a soft shadow. A card that fills the frame has square corners and no white border.
- **Accent**: one color only, blue `#2F6BFF` by default (`"accent"` in `plan.json` changes it for one video). It colors the `*word*` that matters, the step numbers and nothing else.
- **Type**: Inter, bold for titles, semibold for steps. Ink `#14161B` on white, white with a soft shadow on a blurred camera.
- **Real things on white surfaces**: a page, a post or a picture sits on a white card with a 2 px light border, 18 px corners and a contact + ambient shadow. Logos sit on white rounded tiles.
- **No captions, no music, no zoom, no whoosh.**

## The three views (what fills the frame)

| view | what it shows | when |
|---|---|---|
| `screen` | the screen edge to edge, the face in a small rounded square bottom left | they show something: a demo, a click, a result on screen |
| `split` | the screen on the left, the face on the right, on white | the screen still matters but they talk about it |
| `cam` | the face edge to edge | the intro, the outro, a new part, a story, an opinion, a call to action |

Every change glides: size, position and corners eased over 0.6 s, starting 0.15 s before the word.

## The visuals (one per beat, four modes)

A YouTube video needs something to look at from the first seconds. Each idea said out loud with nothing on screen gets ONE visual, in one of four modes:

| mode | what it does | for |
|---|---|---|
| `float` | the camera stays full, blurred and darkened; ONE thing floats over it, then the face comes back sharp | a quick reference: a logo, a name, a number, a punch line, a link |
| `side` | the face slides to the right, the visual sits straight on the white background on the left (no box around it) | a page, logos, a claim or a step they explain while they stay on screen |
| `board` | the white background takes the whole frame, one big illustration on it | a longer, precise explanation: this → that, a real page, a short list |
| `bottom` | the camera stays sharp, a frosted band at the bottom hugs 1 to 4 steps, each on its word, the previous one dimming | a list or a sequence they say out loud |

The motion is the same everywhere: each thing arrives in 0.5 s (fades in from a blur, rises 26 px), the whole visual leaves together in 0.3 s, a float drifts very slowly (3 % bigger, 20 px up over its length), a row (logos, a flow) stays centred on what has already arrived, a number counts up in 0.8 s.

## The rules

1. **Real things first.** Show the real thing they name: the real logo (svgl), the real web page (`shot`), a real frame of their screen or camera (`grab`). Never an invented interface, never a stock or AI picture.
2. **The hook is lively.** The face for the first second or two, then a visual within the first 5 s, then one every 5 to 10 s for the first 30 s (the logo of what they name, the real page, the key word).
3. **One thing at a time, big.** No grid of small cards, no decoration, no badge. 2 to 5 words a line, what they SAY, never a sentence copied whole.
4. **Back to the face between two visuals.** About half of the video stays plain face or screen demo.
5. **Never the same mode twice in a row** when another fits, and never `board` everywhere.
6. **On the word.** Each thing arrives on the word that says it (`find` gives the time). 3 s at least per visual.
7. **Never over a demo.** When the screen shows the real thing, the screen wins (`screen` view).
8. **Spacing.** Everything is centred in its zone (`side`: the left 1080 px, centred on the face card's height; `float`: the middle of the frame; `board`: the whole frame with 100 to 120 px margins). A row (logos, a flow) wider than its zone shrinks as a whole to fit it, never cut at the edges: up to 4 logos on a `side`, 5 on a `float` or a `board`, 3 flow steps stay readable. A logo in a flow tile sits in its middle like on a logo tile. The bottom band hugs its steps with 40 px on each side, 68 px above the bottom edge.
9. **Sound.** Only when something appears, about 22 dB under the voice, made in code: a pop for a thing, a soft one when a float or a board opens, one note higher per bottom step. Nothing on exits or view changes.

## The cut (what never stays)

- Before the first word and after the last one (fixing the mic, reaching for the stop button), and any sound with no word in it.
- Silences (from the sound itself, no pause over about 0.3 s), filler words, retakes, false starts, repeated words, asides that lead nowhere, dead "bam bam".
- Never the content: explanations, demos, results, calls to action.
