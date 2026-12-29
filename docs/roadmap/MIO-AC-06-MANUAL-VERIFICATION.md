# AC-06 — Manual verification protocol

Everything AC-06a to AC-06g could establish without running MIO has been established. What is left needs the application running and a person looking at it: `pixelOutputVerified` and `appearanceVerified` are false in every one of those benchmarks, and no amount of further code changes that.

This protocol is what turns those two flags. **Expected results are written here before the run**, as the directive requires, so a result cannot be fitted to whatever the app happens to do.

Grade each case **PASS / FAIL / BLOCKED / NOT EXECUTED**, and record the platform. Nobody should fill the result column in advance — including me. The table below is deliberately empty.

## Test data

`docs/roadmap/fixtures/mio-ac06-placement.png` — 240×120, 444 bytes.

It is deliberately asymmetric, because "did the image appear" can be satisfied by almost any picture while "did the pixels land where they should" cannot. A square or symmetric image hides a flip, a transpose and a wrong aspect ratio. This one is twice as wide as it is tall and gives every corner its own colour:

```
┌──────────────────────────────┐
│ ████ dark band (top edge)    │
│   RED        │    GREEN      │
│──────────────┼───────────────│
│   BLUE       │    WHITE      │
└──────────────────────────────┘
```

Rebuild it with `node scripts/fixtures/make-ac06-placement-png.mjs` if it is ever lost. Its bytes are checked against the real import path in `mio-image-asset-import-check`, so the file cannot quietly stop being valid test data.

## Starting the app

The graphic workspace is renderer code, so the browser is enough and no Electron build is needed:

```powershell
npm run dev
```

Open the address Vite prints (normally `http://localhost:5173`) and go to the **GRAPHIC** workspace. Keep the activity log visible: several cases below are verified there.

No case needs Electron. `npm run electron:dev` would also work, but it builds the desktop shell for nothing.

---

## Cases

### 1 — The import button exists and is limited to images

Open the graphic workspace and find the **Image** button beside PNG and Bundle in the top bar.

**Expected:** the button is present; clicking it opens a file picker offering PNG, JPEG, GIF and WebP, not every file.

### 2 — An imported image appears, correctly placed

Click **Image** and pick the fixture.

**Expected:** a new layer named `mio-ac06-placement.png` appears in the layer list, **and the image is drawn on the canvas**: red top-left, green top-right, blue bottom-left, white bottom-right, with the dark band along the **top**.

This is the case that turns `pixelOutputVerified`. Check the corners specifically — if the colours are rotated or mirrored, the draw call has its geometry wrong and this is a **FAIL**, not a detail.

The layer is stretched to the document size by design, so the image will not keep its 2:1 shape. That is expected: nothing decodes the file, so its real dimensions are unknown and are not claimed. A stretch is a PASS; a rotation or mirror is not.

### 3 — The document does not carry the pixels

With the layer imported, use **Save** and reload the page.

**Expected:** the layer and its image come back. The bytes live in the project store, not in the document.

### 4 — A file that is not an image is refused, and says why

Rename any text file or small binary to `fake.png` and import it.

**Expected:** no layer is created, and the activity log says the import was refused with `IMAGE_IMPORT_UNRECOGNISED_FORMAT`. The format is read from the bytes, so a `.png` name does not get it through.

### 5 — An SVG is refused with its own reason

Save `<svg xmlns="http://www.w3.org/2000/svg"></svg>` as `art.svg` and import it (you may need to choose "All files" in the picker).

**Expected:** refused with `IMAGE_IMPORT_SVG_REFUSED` — a distinct reason, not the generic one from case 4. SVG can carry script, so it is excluded on purpose.

### 6 — A mislabelled file is imported honestly

Copy a real JPEG and rename it `photo.png`.

**Expected:** it imports **as JPEG**, and the activity log notes the file was labelled `image/png` while its bytes say otherwise. The label never wins, and the disagreement is not hidden.

### 7 — A lost source is marked on the canvas, not left blank

With an imported layer visible, open DevTools and delete the project from storage. MIO stores through **IndexedDB**, not localStorage — database `mio-web-lab`, object store `key_value`, key `projects:current-project`:

```javascript
indexedDB.open('mio-web-lab').onsuccess = (event) => {
  event.target.result.transaction('key_value', 'readwrite')
    .objectStore('key_value').delete('projects:current-project');
};
```

This removes the project that holds the pixels while leaving the creative document, which is exactly the state a stale reference describes. Reload the page and open the graphic workspace.

**Expected, in two places:**

- on the canvas, the raster layer is drawn as a **dashed amber outline** reading `MISSING SOURCE: PROJECT_ASSET_MISSING` — not an empty area;
- near the top, the amber notice `1 layer source missing from the project`, naming the layer.

A blank area where the image used to be is a **FAIL**. A transparent image and vanished pixels must not look alike.

### 8 — The notice does not cry wolf while the project loads

Reload the workspace with the project intact and watch the first moment after load.

**Expected:** **no** warning appears at any point — neither "missing" nor "could not be verified". A flash of either while the project is still loading is a **FAIL**: that is the false alarm the readiness states exist to prevent.

### 9 — Export the bundle and reopen it

With at least one shape layer and one imported raster layer, click **Bundle**.

**Expected:** permission is requested; on approval a `MIO_Poster.mioposter.json` is downloaded. Open it in a text editor.

- `kind` is `MIO_POSTER_BUNDLE_V1`;
- `layers` lists your layers in order;
- `render` is present, and `document` holds the full poster;
- the file does **not** contain the imported image's base64 — that stays in the project store.

### 10 — The PNG export no longer claims success it does not have

Click **PNG**.

**Expected:** a `MIO_Graphic.png` downloads and the activity log records the export. Previously this path could answer `true` before its own callback ran; the point here is that the log entry and the file agree.

---

## Results

| # | Case | Grade | Platform | Note |
| :-- | :--- | :--- | :--- | :--- |
| 1 | Import button present and filtered | | | |
| 2 | Image appears, corners correct | | | |
| 3 | Survives save and reload | | | |
| 4 | Non-image refused with reason | | | |
| 5 | SVG refused with its own reason | | | |
| 6 | Mislabelled file imported honestly | | | |
| 7 | Lost source marked on canvas and in notice | | | |
| 8 | No false alarm while loading | | | |
| 9 | Bundle exports and reopens | | | |
| 10 | PNG export reports truthfully | | | |

## What a full pass does and does not mean

Ten PASS grades turn `pixelOutputVerified` and, for case 2 and 9, `appearanceVerified` for **this** scenario on **this** platform. They do not make AC-06 complete, and they do not touch:

- **hand drawing with a pointer device**, which needs a tablet or stylus and is a separate scenario;
- the **Windows durability gate**, which is unrelated and still closed;
- any other AC.

And a passing run on one machine is one platform's result. Record which.

If a case fails, report the case number and what you saw rather than a diagnosis — the grades are the evidence, and I would rather read the symptom than a guess at the cause.
