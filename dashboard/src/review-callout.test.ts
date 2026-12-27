import { expect, it } from 'vitest'
import { calloutPosition, dockPosition } from './review-callout'

const stage = { left: 400, right: 1200, top: 80, bottom: 680 }
const map = { left: 962, right: 1190, top: 90, bottom: 244 }
const dock = { left: 860, right: 1040, top: 40, bottom: 80 }

it('opens the list below the header and left of the map where possible', () => {
  const list = dockPosition(stage, map, dock, 360)
  expect(list.left + 360).toBe(map.left - 10)
  expect(list.top).toBe(stage.top + 10)
  expect(list.top + list.maxHeight).toBe(stage.bottom - 10)
  expect(dockPosition(stage, undefined, dock, 360).left + 360).toBe(dock.right)
})

it('fits a narrow list below the navigator and adapts to a collapsed map', () => {
  const narrow = { ...stage, right: 790 }
  const nav = { ...map, left: 552, right: 780 }
  const bar = { ...dock, right: 724 }
  const list = dockPosition(narrow, nav, bar, 344)
  expect(list.left).toBe(narrow.left + 10)
  expect(list.top).toBe(nav.bottom + 10)
  const collapsed = dockPosition(narrow, { ...nav, bottom: nav.bottom - 90 }, bar, 344)
  expect(collapsed.maxHeight).toBe(list.maxHeight + 90)
  expect(dockPosition({ ...narrow, bottom: 300 }, nav, bar, 344).top).toBe(stage.top + 10)
})

it('tries the other side of an annotation if the upper right map would cover the card', () => {
  const mark = { left: 790, right: 830, top: 130, bottom: 170 }
  const available = { ...stage, bottom: 620 }
  expect(calloutPosition(available, mark, 300, 120, map)).toEqual({ left: 478, top: 130 })
  const lower = { ...mark, top: 540, bottom: 560 }
  expect(calloutPosition(available, lower, 300, 120, map)).toEqual({ left: 842, top: 488 })
})

it('places a mobile note below the mark or returns to the dock if neither side is clear', () => {
  const narrow = { ...stage, right: 790, bottom: 620 }
  const nav = { ...map, left: 552, right: 780 }
  const mark = { left: 584, right: 610, top: 300, bottom: 326 }
  expect(calloutPosition(narrow, mark, 304, 120, nav)).toEqual({ left: 474, top: 338 })
  expect(calloutPosition(narrow, mark, 304, 304, nav)).toBeUndefined()
})

it('positions a note beside the entire selection without crossing pane boundaries', () => {
  const box = { left: 420, right: 540, top: 600, bottom: 638 }
  expect(calloutPosition(stage, box, 300, 120)).toEqual({ left: 552, top: 548 })
  expect(calloutPosition(stage, { ...box, left: 1090, right: 1150 }, 300, 120)).toEqual({ left: 778, top: 548 })
})

it('uses free space above or below a wide selection, and the dock when the selection fills the pane', () => {
  const wide = { left: 450, right: 1100, top: 90, bottom: 500 }
  expect(calloutPosition(stage, wide, 300, 120)).toEqual({ left: 450, top: 512 })
  expect(calloutPosition(stage, { ...wide, top: 380, bottom: 670 }, 300, 120)).toEqual({ left: 450, top: 248 })
  expect(calloutPosition(stage, stage, 300, 120)).toBeUndefined()
  expect(calloutPosition(stage, { ...wide, left: 1220, right: 1600 }, 300, 120)).toBeUndefined()
})
