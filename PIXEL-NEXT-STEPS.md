# Pixel Tool Next Steps

## Current status

The local project already has a working `pixel.html` page and a `pixel.js`/`pixel.css` pair for:

- single image import
- pixelization into preset resolutions
- grid overlay preview
- background normalization
- exact background color removal
- undo

There is also partial ZIP batch-processing work already started in the current workspace, but it is **not fully stabilized yet**.

## Recommended cleanup first

Before continuing new features, stabilize the pixel tool files:

- `public/pixel.html`
- `public/pixel.css`
- `public/pixel.js`

Goals:

1. Keep all UI text in clean UTF-8 Chinese or English.
2. Avoid partial string replacements that introduce broken text.
3. Re-test:
   - page opens
   - image upload works
   - convert works
   - remove background works
   - undo works

## ZIP batch mode target workflow

Desired workflow:

1. Switch to ZIP mode.
2. Upload one ZIP archive.
3. Read all image entries in original order.
4. Show the first image as the template image.
5. Record all operations performed on the first image as a reusable pipeline.
6. Click `覆盖操作` to apply the same pipeline to the rest of the ZIP images.
7. Export a new ZIP while preserving:
   - original file names
   - original relative paths
   - original order

## ZIP mode implementation plan

### Step 1: UI mode switch

Add and stabilize:

- `singleModeBtn`
- `zipModeBtn`
- `zipInput`
- `zipSummary`
- `pipelineBox`
- `applyZipBtn`

Behavior:

- single mode:
  - upload single image
  - download PNG
- zip mode:
  - upload ZIP
  - download ZIP

### Step 2: ZIP import

Use browser-side ZIP parsing first.

Recommended library:

- JSZip

Implementation:

1. Load ZIP file.
2. Filter entries by image extension:
   - png
   - jpg
   - jpeg
   - webp
   - bmp
3. Preserve original order from the ZIP.
4. Use the first image as the template image on canvas.

### Step 3: Operation pipeline recording

Each operation on the first image should be recorded.

Suggested pipeline record format:

```json
[
  {
    "key": "pixelize",
    "label": "转换：64x64 / center / 16色",
    "data": {
      "resolution": { "w": 64, "h": 64 },
      "paletteLimit": 16,
      "samplingMode": "center"
    }
  },
  {
    "key": "normalizePalette",
    "label": "标准色吸附"
  },
  {
    "key": "normalizeBackground",
    "label": "统一背景：容差 24",
    "data": {
      "tolerance": 24
    }
  },
  {
    "key": "removeBackground",
    "label": "去除背景：RGB(0,255,0)",
    "data": {
      "color": { "r": 0, "g": 255, "b": 0 }
    }
  }
]
```

### Step 4: Apply pipeline to all ZIP images

For each image entry:

1. decode image
2. apply `pixelize`
3. apply `normalizePalette` if recorded
4. apply `normalizeBackground` if recorded
5. apply `removeBackground` if recorded
6. save as processed image blob

Important:

- The first image should also be reprocessed through the same pipeline for consistency.
- Do not reuse the preview canvas bitmap directly as the exported first file.

### Step 5: ZIP export

Create a new ZIP archive in browser memory:

- file names unchanged
- entry order unchanged
- path structure unchanged

Then enable the ZIP-mode download button.

## Important technical notes

### 1. Keep single-image code reusable

Refactor pixel operations into pure functions that can be called by:

- single mode canvas workflow
- ZIP batch workflow

### 2. Avoid mixing UI state with processing state

Keep separate state:

- preview state
- batch ZIP state
- pipeline state

### 3. Prefer deterministic processing

Do not rely on user interaction during ZIP replay.

That means:

- remove background in ZIP mode must use recorded exact color values
- or later recorded range values if range mode is reintroduced

## Suggested next coding order

1. Stabilize current pixel single-image page.
2. Implement ZIP import and first-image preview.
3. Record pipeline steps.
4. Implement `覆盖操作`.
5. Implement ZIP export.
6. Add better progress feedback.

## Nice-to-have after ZIP mode works

- progress bar for ZIP batch
- preview of first 3 entries in ZIP
- skip non-image files gracefully
- error summary if some frames fail
- save/load preset pipeline JSON
