# Assets

Original artwork, kept for later use. These files are not served by GitThing.

| File | Notes |
| --- | --- |
| `logo-fox-original.png` | The GitThing logo (512 × 512). The icons in `public/img/` are made from it. |
| `logo-cat-original.png` | An earlier logo idea, no longer used. |

The app uses small versions in `public/img/` (`logo-32.png`, `logo-64.png`,
`logo-128.png`, `logo-180.png`). They are cut to the black circle, with
transparent corners, so they look right on light and dark backgrounds.

The browser tab uses `public/img/favicon.svg`: only the white fox, cropped
below the start of the neck, with everything else see-through (the circle,
the eyes, the collar lines). Like GitHub's tab icon, it is white when the
browser is in dark mode and near-black in light mode. It holds a 64 × 64
mask made from the original, and its colors are plain CSS in the file.
