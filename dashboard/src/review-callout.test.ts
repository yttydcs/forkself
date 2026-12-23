import { expect, it } from 'vitest'
import { calloutPosition, dockPosition } from './review-callout'

const stage = { left: 400, right: 1200, top: 80, bottom: 680 }
const map = { left: 962, right: 1190, top: 90, bottom: 244 }
const dock = { left: 416, right: 1184, top: 620, bottom: 668 }

it('opens the list above the floating button and uses the full height left of the map', () => {
  const list = dockPosition(stage, map, dock, 360)
  expect(list.left).toBe(dock.left)
  expect(list.bottom).toBe(dock.top - 10)
  expect(list.bottom - list.maxHeight).toBe(stage.top + 10)
})

it('keeps a narrow list between the upper right map and an expanding multiline composer', () => {
  const narrow = { ...stage, right: 790 }
  const nav = { ...map, left: 552, right: 780 }
  const bar = { ...dock, right: 774 }
  const list = dockPosition(narrow, nav, bar, 344)
  expect(list.bottom - list.maxHeight).toBe(nav.bottom + 10)
  const taller = dockPosition(narrow, nav, { ...bar, top: bar.top - 64 }, 344)
  expect(taller.maxHeight).toBe(list.maxHeight - 64)
  expect(taller.bottom).toBe(list.bottom - 64)
  const collapsed = dockPosition(narrow, { ...nav, bottom: nav.bottom - 90 }, bar, 344)
  expect(collapsed.maxHeight).toBe(list.maxHeight + 90)
})

it('tries the other side of an annotation if the upper right map would cover the card', () => {
  const mark = { left: 790, right: 830, top: 130, bottom: 170 }
  const available = { ...stage, bottom: dock.top }
  expect(calloutPosition(available, mark, 300, 120, map)).toEqual({ left: 478, top: 130 })
  const lower = { ...mark, top: 540, bottom: 560 }
  expect(calloutPosition(available, lower, 300, 120, map)).toEqual({ left: 842, top: 488 })
})

it('places a mobile note below the mark or returns to the dock if neither side is clear', () => {
  const narrow = { ...stage, right: 790, bottom: dock.top }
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
