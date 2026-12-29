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

    await expect(ipad.getByRole('button', { name: 'Boards', exact: true })).toBeFocused()

    await field(ipad).focus()
    await ipad.keyboard.press('Shift+Tab')
    await expect.poll(() => ringed(ipad)).toHaveLength(1)
    await field(ipad).tap()
    expect(await ringed(ipad)).toEqual([])

    await ipad.reload()
    await expect(selection_button(ipad)).toBeEnabled()
    await selection_button(ipad).focus()
    expect(await selection_button(ipad).evaluate((e) => e.matches(':focus-visible'))).toBe(true)
    expect(await ringed(ipad)).toHaveLength(1)
  })
})
