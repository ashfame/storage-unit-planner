# Storage Unit Planner

A browser app for planning how your things stack inside storage units, in 3D.

**[Open the app → ashfame.github.io/storage-unit-planner](https://ashfame.github.io/storage-unit-planner/)**

![Option A: Unit A and a Closet. A bookshelf pushed into the closet is red because it is too deep for it; a piano and a bike that are not placed yet wait in the Not placed area](docs/screenshots/option-a-conflicts-and-not-placed.webp)

<sub>**Option A** (Unit A + Closet): the selected bookshelf is red because it is 80 cm deep
and the closet is only 60 cm, with the reason listed. The piano and the bike are not placed yet,
so they wait in the **Not placed** area, ready to be dragged into a unit.</sub>

### Same items, different layouts

The same 18 items packed into two other sets of storage units. Each layout keeps its own
arrangement, and the sidebar shows how many items are placed in each one.

| Option B: one big unit | Option C: Unit C + Unit D |
| --- | --- |
| ![Option B: all 18 items packed into one 250 × 200 × 250 cm unit](docs/screenshots/option-b-big-unit.webp) | ![Option C: all 18 items packed into Unit C, with Unit D still empty](docs/screenshots/option-c-two-units.webp) |
| Everything fits in a single 250 × 200 × 250 cm unit, with 42% of its volume used. | Everything fits in Unit C, so Unit D could be skipped. |

## Features

- Define **storage units** by label and inside dimensions (Length × Breadth × Height).
- Add **items** one by one with their dimensions and a quantity. The item list is shared
  by the whole plan.
- Compare options with **layouts**: each layout is its own set of storage units (say
  "Unit A + Unit B" vs "Unit C + Unit D") with its own arrangement of the same items.
  Click a layout to switch; both arrangements are kept. Layouts can be created empty,
  duplicated, renamed and deleted.
- Items that are in no unit wait in the **Not placed** area on the floor next to the
  units, so nothing ever disappears from view. Drag them into a unit, or drag an item
  onto the area to take it out.
- **Drag** items around in 3D, across units too. With gravity on, an item dropped
  over another one lands on top of it.
- **Turn** (`R`), **tip forward** (`T`) or **tip sideways** (`F`) the selected item;
  this also works while dragging. Mark an item *keep upright* to allow turning only.
- Anything that sticks out of its unit or overlaps another item is shown in
  **red**, with the reason, and counted in the sidebar. Items resting on less than half
  of their base get **amber stripes**.
- **Place 1 / Place all / Auto-pack everything** find free, well-supported spots for you
  in the current layout. They fill from the back wall forwards, floor to ceiling. When
  there is no room left, the items stay in the Not placed area: Place 1 selects the one
  that did not fit, Place all stops and tells you how many it placed, and Auto-pack tells
  you how many it packed.
- Undo/redo (`Ctrl+Z` / `Ctrl+Shift+Z`). Switching layouts is not an undo step. The plan
  is saved in your browser (plans saved by older versions are picked up automatically).
  Use Export/Import (JSON) to back it up or move it to another device; older exports
  still import.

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
| Take out of the unit | `Delete`, drag it onto the *Not placed* area, or pick *Not placed* in the *In* dropdown |
| Put a waiting item into a unit | Drag it from the *Not placed* area, or use the *In* dropdown |
| Switch layout | Click it in the *Layouts* list |
| Deselect | `Esc` |

## Development

No build step: plain ES modules, with [three.js](https://threejs.org) r188 included in `vendor/three/`.

```sh
npm start   # serves the app at http://localhost:8000 (python3 http.server)
npm test    # unit tests for the geometry, packing and data model (node --test)
```

- `js/geometry.js`: orientations, collision and bounds checks, gravity, free-spot search
- `js/model.js`: plan data, layouts, quantities, status (conflicts and warnings), import validation and migration, sample plan
- `js/viewer.js`: three.js scene (units and the Not placed area) and pointer interaction
- `js/main.js`: UI, undo history, persistence and keyboard shortcuts

The site deploys to GitHub Pages from the `main` branch root.
