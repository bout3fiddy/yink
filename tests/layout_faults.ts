// What any screen of the app must never do, whatever it shows and at any size: a box that runs
// into another, or touches it so its edge or shadow lies over the next, or runs past the place
// that holds it, or makes the page pan sideways. The person found folded cards on Home lying on
// one another on the iPad on 2026-12-11: a rule for a fold's cards named a wrapper the fold no
// longer had, so the gap between the cards shown and the cards opened was lost. They asked for
// a test of the general case, so it is a check of every box on a screen, not of that rule.

import { expect, test, type Page } from "@playwright/test";

// Every fault on the screen now, in words, none when it is laid out right. A box is anything
// drawn as one: a shadow, a border, or a fill with round corners. Two boxes neither of which
// holds the other must stand apart, a few pixels at least, unless they lie in one row of
// controls joined on purpose; what floats (a sheet, a menu, the canvas) is left out, as is
// what is leaving.
export async function layout_faults(
  page: Page,
  scope = "main, .bottom-sheet, .chat, .rail",
): Promise<string[]> {
  return page.evaluate((scope) => {
    const faults: string[] = [];
    const apart_px = 2;
    const name = (node: Element) =>
      `${node.tagName.toLowerCase()}.${[...node.classList].join(".")} "${(node.textContent ?? "").trim().slice(0, 40)}"`;

    const floats = (node: Element) => {
      const position = getComputedStyle(node).position;
      return (
        position === "absolute" || position === "fixed" || position === "sticky"
      );
    };

    const shown = (node: Element) => {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return (
        rect.width > 1 &&
        rect.height > 1 &&
        style.clipPath !== "inset(50%)" &&
        style.visibility !== "hidden" &&
        Number(style.opacity) > 0 &&
        node.closest("[data-leaving], [data-held], .tl-container") === null
      );
    };
    // Status marks can be visible even when the words they repeat are
    // hidden from assistive technology. Keep them in the mark check below.
    const seen = (node: Element) =>
      shown(node) && node.closest('[aria-hidden="true"]') === null;

    const drawn = (node: Element) => {
      const style = getComputedStyle(node);
      const filled = !/rgba\(.*, 0\)|transparent/.test(style.backgroundColor);
      const round = parseFloat(style.borderTopLeftRadius) > 0;
      const bordered =
        style.borderTopStyle !== "none" &&
        parseFloat(style.borderTopWidth) > 0 &&
        style.borderBottomStyle !== "none" &&
        parseFloat(style.borderBottomWidth) > 0;
      return style.boxShadow !== "none" || bordered || (filled && round);
    };

    const roots = [...document.querySelectorAll(scope)].filter(seen);
    const page = document.scrollingElement!;

    if (page.scrollWidth > page.clientWidth + 1)
      faults.push("the page pans sideways");

    for (const root of roots) {
      // Transforms can change a 1px rectangle by a fraction. The clip
      // itself must hide assistive controls and words on every screen.
      for (const node of root.querySelectorAll(".visually-hidden")) {
        if (getComputedStyle(node).clipPath !== "inset(50%)")
          faults.push(`${name(node)} is not clipped`);
      }
      // What overflows a box that lets it show harms nothing; a box that scrolls pans, and one
      // that clips cuts it off.
      const holds = getComputedStyle(root).overflowX !== "visible";

      if (holds && root.scrollWidth > root.clientWidth + 1) {
        const edge = root.getBoundingClientRect().left + root.clientWidth;
        const wide = [...root.querySelectorAll("*")].find(
          (node) => seen(node) && node.getBoundingClientRect().right > edge + 1,
        );
        faults.push(
          `${name(root)} pans sideways${wide === undefined ? "" : `: ${name(wide)}`}`,
        );
      }

      const boxes: Element[] = [];
      const walk = (node: Element) => {
        for (const child of node.children) {
          if (floats(child) || !seen(child)) continue;

          if (drawn(child)) boxes.push(child);

          walk(child);
        }
      };
      walk(root);

      const outer = root.getBoundingClientRect();

      // A row that scrolls sideways, as Carry on's cards, holds more than it shows on purpose.
      const scrolls = (box: Element) => {
        for (
          let node = box.parentElement;
          node !== null && node !== root;
          node = node.parentElement
        )
          if (/auto|scroll/.test(getComputedStyle(node).overflowX)) return true;

        return false;
      };

      for (const box of boxes) {
        if (scrolls(box)) continue;

        const rect = box.getBoundingClientRect();

        if (rect.left < outer.left - 0.5 || rect.right > outer.right + 0.5)
          faults.push(`${name(box)} runs past ${name(root)}`);
      }

      // What scrolls passes under what stays, as a thread under the chat's head: only boxes
      // that scroll together are held apart.
      const scroller = (box: Element) => {
        for (
          let node = box.parentElement;
          node !== null;
          node = node.parentElement
        )
          if (
            node === root ||
            /auto|scroll/.test(getComputedStyle(node).overflowY)
          )
            return node;

        return root;
      };

      for (const [i, a] of boxes.entries()) {
        for (const b of boxes.slice(i + 1)) {
          if (a.contains(b) || b.contains(a) || scroller(a) !== scroller(b))
            continue;

          const [p, q] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
          const gap = Math.max(
            p.left - q.right,
            q.left - p.right,
            p.top - q.bottom,
            q.top - p.bottom,
          );

          if (gap >= apart_px) continue;

          // Controls joined in one row on purpose, a segmented choice, share a parent and
          // a line; boxes stacked in a list never may.
          const joined =
            a.parentElement === b.parentElement &&
            Math.abs(p.top - q.top) < 0.5 &&
            Math.abs(p.bottom - q.bottom) < 0.5 &&
            gap >= -0.5;

          if (joined) continue;

          faults.push(
            `${name(a)} and ${name(b)} ${gap < -0.5 ? "overlap" : "touch"} (${gap.toFixed(1)}px apart)`,
          );
        }
      }
    }

    // Words under or over a box keep room from it: the person found "Guests see you as" 4px
    // under the name field on 2026-12-13. The lines of text are measured, not their elements.
    const text_apart_px = 6;

    for (const root of roots) {
      const boxes: Element[] = [];
      const gather = (node: Element) => {
        for (const child of node.children) {
          if (floats(child) || !seen(child)) continue;

          if (drawn(child)) boxes.push(child);

          gather(child);
        }
      };
      gather(root);
      // What scrolls passes under what stays; only words and boxes that move together count.
      const mover = (node: Element) => {
        for (let up = node.parentElement; up !== null; up = up.parentElement)
          if (up === root || /auto|scroll/.test(getComputedStyle(up).overflowY))
            return up;

        return root;
      };
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);

      for (
        let node = walker.nextNode();
        node !== null;
        node = walker.nextNode()
      ) {
        const owner = node.parentElement;
        if (
          owner === null ||
          (node.textContent ?? "").trim() === "" ||
          !seen(owner)
        )
          continue;

        const range = document.createRange();
        range.selectNodeContents(node);
        const t = range.getBoundingClientRect();

        for (const box of boxes) {
          if (box.contains(owner) || owner.contains(box) || floats(owner))
            continue;

          if (mover(owner) !== mover(box)) continue;

          const b = box.getBoundingClientRect();
          const across = Math.min(t.right, b.right) - Math.max(t.left, b.left);
          const gap = Math.max(t.top - b.bottom, b.top - t.bottom);

          if (across > 0 && gap >= -0.5 && gap < text_apart_px)
            faults.push(
              `${name(owner)} is ${gap.toFixed(1)}px from ${name(box)}, under ${text_apart_px}px`,
            );
        }
      }
    }

    // A mark hung off its holder, as an agent's status at a disc's corner or a count on an icon,
    // shows whole: the person found the status marks on Home's agent cards cut off by the line
    // that held them on 2026-12-13. A mark is a part placed absolutely, an element or a ::before
    // or ::after, that draws something and lies partly outside the box it is placed in. Whatever
    // clips round that box, the box itself too, must hold the mark whole, unless the box is only
    // partly in it, as a row scrolled half out of sight. Marks hidden from a screen reader are
    // still seen, and a touch area drawn as nothing is not a mark.
    const px = (value: string) =>
      /^-?[\d.]+px$/.test(value) ? parseFloat(value) : null;
    const paints = (style: CSSStyleDeclaration) =>
      style.backgroundColor !== "rgba(0, 0, 0, 0)" ||
      style.backgroundImage !== "none" ||
      style.boxShadow !== "none" ||
      ["Top", "Right", "Bottom", "Left"].some(
        (side) =>
          parseFloat(
            style.getPropertyValue(`border-${side.toLowerCase()}-width`),
          ) > 0 &&
          style.getPropertyValue(`border-${side.toLowerCase()}-style`) !==
            "none",
      ) ||
      /^["'].+["']$/.test(style.content);
    type Box = { left: number; right: number; top: number; bottom: number };
    const padding = (node: Element): Box => {
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        left: rect.left + parseFloat(style.borderLeftWidth),
        right: rect.right - parseFloat(style.borderRightWidth),
        top: rect.top + parseFloat(style.borderTopWidth),
        bottom: rect.bottom - parseFloat(style.borderBottomWidth),
      };
    };
    // Where a box clips: its padding box, out by its clip margin where it clips, and without end
    // along a side it lets show.
    const clip_edge = (node: Element): Box => {
      const style = getComputedStyle(node);
      const edge = padding(node);
      const margin =
        parseFloat(style.getPropertyValue("overflow-clip-margin")) || 0;
      const sides = (
        overflow: string,
        low: "left" | "top",
        high: "right" | "bottom",
      ) => {
        if (overflow === "visible")
          [edge[low], edge[high]] = [-Infinity, Infinity];
        if (overflow === "clip")
          [edge[low], edge[high]] = [edge[low] - margin, edge[high] + margin];
      };
      sides(style.overflowX, "left", "right");
      sides(style.overflowY, "top", "bottom");
      return edge;
    };
    const within = (box: Box, edge: Box) =>
      box.left >= edge.left - 0.5 &&
      box.right <= edge.right + 0.5 &&
      box.top >= edge.top - 0.5 &&
      box.bottom <= edge.bottom + 0.5;

    const pseudo_box = (
      holder: Element,
      style: CSSStyleDeclaration,
    ): Box | null => {
      const width = px(style.width);
      const height = px(style.height);
      if (width === null || height === null || style.transform !== "none")
        return null;
      const pad = padding(holder);
      const left = px(style.left);
      const right = px(style.right);
      const top = px(style.top);
      const bottom = px(style.bottom);
      const x =
        left !== null
          ? pad.left + left
          : right !== null
            ? pad.right - right - width
            : null;
      const y =
        top !== null
          ? pad.top + top
          : bottom !== null
            ? pad.bottom - bottom - height
            : null;
      if (x === null || y === null) return null;
      return { left: x, right: x + width, top: y, bottom: y + height };
    };

    const marks: { label: string; holder: Element; box: Box }[] = [];
    for (const root of roots) {
      for (const node of root.querySelectorAll("*")) {
        if (!shown(node)) continue;
        const style = getComputedStyle(node);
        const holder = (node as HTMLElement).offsetParent;
        const draws =
          paints(style) ||
          node.textContent?.trim() ||
          node.querySelector("svg, img, canvas");
        if (style.position === "absolute" && holder !== null && draws) {
          const rect = node.getBoundingClientRect();
          const box = {
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
          };
          marks.push({ label: name(node), holder, box });
        }
        if (style.position === "static") continue;
        for (const which of ["::before", "::after"]) {
          const mark = getComputedStyle(node, which);
          if (
            /^(none|normal)$/.test(mark.content) ||
            mark.position !== "absolute"
          )
            continue;
          if (mark.display === "none" || !paints(mark)) continue;
          const box = pseudo_box(node, mark);
          if (box !== null)
            marks.push({ label: `${name(node)}${which}`, holder: node, box });
        }
      }
    }

    for (const { label, holder, box } of marks) {
      if (within(box, padding(holder))) continue;
      const whole = holder.getBoundingClientRect();
      for (
        let up: Element | null = holder;
        up !== null && up !== document.body;
      ) {
        const clip = getComputedStyle(up);
        if (clip.overflowX !== "visible" || clip.overflowY !== "visible") {
          const edge = clip_edge(up);
          if (up !== holder && !within(whole, edge)) break;
          // A mark longer than the box that cuts it is a line drawn to be cut to that box, as the
          // chat's step track draws its line from stop to stop.
          const long =
            box.right - box.left > edge.right - edge.left ||
            box.bottom - box.top > edge.bottom - edge.top;
          if (!within(box, edge) && !long) {
            faults.push(`${label} is cut off by ${name(up)}`);
          }
          if (!within(box, edge)) break;
        }
        up = up.parentElement;
      }
    }

    return faults;
  }, scope);
}

// A picture of the screen for the record, once nothing on it lies over or runs past anything
// else: every journey that pictures a screen checks it so.
export async function shot_checked(page: Page, file: string) {
  await settled(page);
  expect.soft(await layout_faults(page), file).toEqual([]);
  await page.screenshot({ path: test.info().outputPath(file) });
}

// Once whatever glides has come to rest, as a fold opening or rows making room; what moves for
// as long as an agent works never rests, so it is not waited on. What a finger holds is left
// out of the check: it lies over the rest on purpose.
export async function settled(page: Page) {
  await page.waitForFunction(
    () =>
      !document.getAnimations().some(
        (animation) =>
          animation.playState === "running" &&
          animation.effect?.getTiming().iterations !== Infinity,
      ),
    undefined,
    { timeout: 15_000 },
  );
}
