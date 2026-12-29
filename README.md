# 🧸 3D Toy Studio

*From a single prompt to a customizable 3D collectible.*

`Generative AI` `Three.js` `Node.js` `Tripo API` `3D Printing`

**The angel is a showcase only.** The screenshots below show a design created with Tripo H3.5 in the original workbench. The angel model, its parts and the reference image are not included.

The **local mock demo** uses a ten-piece robot built with Three.js. Try the controls and export files without an API key, uploads or paid requests. Prompts and image previews demonstrate the input flow; they do not generate new geometry.

![Angel showcase in the original workbench](docs/workbench.png)

## Run locally

Use Node.js 20 or later and a desktop browser with WebGL enabled. Download and extract the repository, then run this command from the folder containing `server.mjs`:

```sh
node server.mjs
```

Open [http://127.0.0.1:4173/](http://127.0.0.1:4173/) and click **Enter** if prompted. No `npm install` is needed. Press `Ctrl+C` in the terminal to stop the server. The interface starts in English and remembers your language choice.

## Try the robot demo

1. Choose **Start creating**, type a prompt or preview a local image, and set a height such as **80 mm**. Every input opens the same robot.
2. Choose **One piece** → **Open robot**. Drag to rotate, zoom in, and switch between material and single-color views.
3. Use **Export model** to download STL geometry in millimeters or a GLB with materials in meters.
4. Return to **Create** and choose **Separate parts** → **Open robot**. Select **Exploded**, then drag **Explode gap** to inspect the ten pieces. Hide or isolate individual parts. **Auto joints** is experimental.

![Local robot demo in exploded view](docs/robot.png)

**Before printing:** The robot is a viewer example, not a print-ready assembly. Its components overlap. Check scale, intersections, wall thickness and joint clearances in your slicer before printing.

## Angel showcase · original workflow

These screenshots illustrate the original workflow, not the assets available in the demo. The live Tripo integration is not included.

![Original home screen with the angel design](docs/home.png)

![Angel split into ten color-coded parts](docs/parts.png)

### Rebuilding seams and adding alignment pins

**Auto joints** rebuilt all 17 seams and added three pin-and-socket pairs. The close-up shows joint #3: the orange pin on Part 0 aligns with the blue socket on Part 1. Green highlights the patched surfaces. The tool reported no remaining openings, but only checked the new geometry. Inspect all parts before printing.

![Close-up of joint 3 on the angel, with the orange pin aligned to the blue socket](docs/angel-joints.png)

## How it works

- `server.mjs` serves local files on loopback. There is no generation endpoint or cloud storage.
- `workshop/` contains the Three.js viewer, editing controls and browser-side exporters.
- `tasks/robot/` contains one original multi-mesh GLB, a manifest and two previews. Both viewing modes use the same file.

See [third-party notices](THIRD_PARTY.md) for dependency licenses. No general redistribution license is granted for the project code or artwork.
