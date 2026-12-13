import { expect, test } from "bun:test";
import { boards_label } from "./session_rail";

test("the button for the list says what waits behind it", () => {
  expect(boards_label(0)).toBe("Boards");
  expect(boards_label(3)).toBe("Boards, 3 unread");
});
