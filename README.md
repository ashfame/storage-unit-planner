# Storage Unit Planner

A browser app for planning how your things stack inside storage units, in 3D.

- Define **storage units** by label and inside dimensions (Length × Breadth × Height).
- Add **items** one by one with their dimensions and a quantity.
- **Drag** items around in 3D, across units too. With gravity on, an item dropped
  over another one lands on top of it.
- **Turn** (`R`), **tip forward** (`T`) or **tip sideways** (`F`) the selected item;
  this also works while dragging. Mark an item *keep upright* to allow turning only.
- Anything that sticks out of its unit or overlaps another item is shown in
  **red**, with the reason, and counted in the sidebar. Items resting on less than half
  of their base get **amber stripes**.
- **Place 1 / Place all / Auto-pack everything** find free, well-supported spots for you.
  They fill from the back wall forwards, floor to ceiling. When there is no room left,
  Place 1 puts the item in the back-left corner of the floor, marked red, and Place all
  stops and tells you how many it placed.
- Undo/redo (`Ctrl+Z` / `Ctrl+Shift+Z`). The plan is saved in your browser. Use
  Export/Import (JSON) to back it up or move it to another device.

Axes: Length runs left to right, Breadth runs from the back wall to the front (door),
and Height runs from floor to ceiling. The unit selector (cm, in, …) is only a label:
numbers are never converted.

## Controls

| Action | How |
| --- | --- |
| Move an item | Drag it |
| Orbit / pan / zoom | Drag empty space / right-drag / scroll |
| Turn, tip forward, tip sideways | `R`, `T`, `F` or the buttons in the selection panel |
| Nudge | Arrow keys (one grid step, `Shift` for ×10), `PgUp`/`PgDn` with gravity off |
| Exact position | *From left / From back / From floor* fields in the selection panel |
| Move to another unit | Drag it there, or use the *In* dropdown |
| Take out of the unit | `Delete` |
| Deselect | `Esc` |

## Development

No build step: plain ES modules, with [three.js](https://threejs.org) r188 included in `vendor/three/`.

```sh
npm start   # serves the app at http://localhost:8000 (python3 http.server)
npm test    # unit tests for the geometry, packing and data model (node --test)
```

- `js/geometry.js`: orientations, collision and bounds checks, gravity, free-spot search
- `js/model.js`: plan data, quantities, status (conflicts and warnings), import validation, sample plan
- `js/viewer.js`: three.js scene and pointer interaction
- `js/main.js`: UI, undo history, persistence and keyboard shortcuts

The site deploys to GitHub Pages from the `main` branch root.
