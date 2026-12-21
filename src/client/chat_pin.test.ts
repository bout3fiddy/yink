import { afterEach, describe, expect, test } from 'bun:test'
import { chat_pin_clear, chat_pin_get, chat_pin_set } from './chat_pin'

afterEach(() => {
  chat_pin_clear()
})

describe('chat_pin', () => {
  test('keeps the open chat board across board navigation until cleared or switched', () => {
    expect(chat_pin_get()).toBeNull()
    chat_pin_set('339ae6b8b1000024', 'Liquid Software')
    expect(chat_pin_get()).toEqual({ board: '339ae6b8b1000024', title: 'Liquid Software' })

    chat_pin_set('f895441f74000027', 'Architecture')
    expect(chat_pin_get()).toEqual({ board: 'f895441f74000027', title: 'Architecture' })

    chat_pin_clear()
    expect(chat_pin_get()).toBeNull()
  })
})
