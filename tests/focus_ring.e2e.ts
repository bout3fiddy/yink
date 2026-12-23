// The focus ring is for a person who is not pressing the page. By touch alone no control is ever
// ringed, not even one the page focuses itself after a text field had the keyboard, and no
// floating stone or field has a line drawn round it.

import { expect, test, type Page } from './journey'
import {
  attach_shapes,
  board_pad,
  chat_open,
  draw,
  field,
  select_stroke,
  selection_button,
} from './whiteboard_board'
import { strip_open } from './top_strip'

// Every element on show with a ring or a hairline round it, by its class.
function ringed(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const own = '.strip, .title, .chat, .chat *, .chat-toggle *, .rail, .rail *'
    const line = /\b0px 0px 0px (1|1\.5|2)px\b/
    return [...document.querySelectorAll<HTMLElement>(own)]
      .filter((element) => {
        const style = getComputedStyle(element)
        const outlined = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0
        return element.checkVisibility() && (outlined || line.test(style.boxShadow))
      })
      .map((element) => element.className)
  })
}

test('touch never draws a focus ring; Tab does', async ({ browser }) => {
  await board_pad(browser, async ({ ipad }) => {
    await draw(ipad)
    await select_stroke(ipad)
    await chat_open(ipad)
    await field(ipad).tap()
    await expect(field(ipad)).toBeFocused()
    expect(await ringed(ipad)).toEqual([])

    // The page gives the focus back to the attachment control. The browser counts that as focus
    // from the keyboard, since a text field had it before.
    await attach_shapes(ipad)
    expect(await ringed(ipad)).toEqual([])
    await field(ipad).press('a')
    await selection_button(ipad).focus()
    expect(await selection_button(ipad).evaluate((e) => e.matches(':focus-visible'))).toBe(true)
    expect(await ringed(ipad)).toEqual([])

    await strip_open(ipad)
    await ipad.getByRole('button', { name: 'Boards', exact: true }).tap()
    expect(await ringed(ipad)).toEqual([])
    await ipad.keyboard.press('Escape')

    // The list gives the focus back a frame after it closes.
    await expect(ipad.getByRole('button', { name: 'Boards', exact: true })).toBeFocused()

    // By keys, what has the focus is ringed, until a finger is used again.
    await field(ipad).focus()
    await ipad.keyboard.press('Shift+Tab')
    await expect.poll(() => ringed(ipad)).toHaveLength(1)
    await field(ipad).tap()
    expect(await ringed(ipad)).toEqual([])

    // Before any press the browser decides, for focus moved with no key the page can hear.
    // The button takes the focus only once the board has loaded and it is enabled.
    await ipad.reload()
    await expect(selection_button(ipad)).toBeEnabled()
    await selection_button(ipad).focus()
    expect(await selection_button(ipad).evaluate((e) => e.matches(':focus-visible'))).toBe(true)
    expect(await ringed(ipad)).toHaveLength(1)
  })
})
