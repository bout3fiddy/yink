// Where the pen is when it is on no board: Home, where the app opens, its Settings, the packs
// this computer keeps, or a project's page of work. All are at the pen's own address, so a
// saved icon opens on Home, and the others are told apart by a word in the query, which every
// way to this Mac carries as it is.

import { createContext, type RefObject } from "react";
import { assert } from "../shared/assert";
import { project_id_pattern } from "../shared/board_project";
import { path_draw } from "../shared/constants";

export type Screen = "board" | "home" | "settings" | "packs" | "project";

// A place on no board. A project's page is named by the project's id.
export type Place = "home" | "settings" | "packs" | `project-${string}`;

export const path_home = path_draw;
export const path_settings = `${path_draw}?at=settings`;
export const path_packs = `${path_draw}?at=packs`;
const project_word = "project-";

// The project a place is the page of, or null for Home, Settings and Packs.
export function place_project(place: Place): string | null {
  return place.startsWith(project_word)
    ? place.slice(project_word.length)
    : null;
}

// Which place an address of the pen's own names. Any other query, as a pairing code, is left as
// it is and names Home.
export function place_named(search: string): Place {
  assert(
    search === "" || search.startsWith("?"),
    "a query begins with its mark",
  );
  const at = new URLSearchParams(search).get("at") ?? "";

  if (at === "settings" || at === "packs") return at;

  const project = at.startsWith(project_word)
    ? at.slice(project_word.length)
    : "";
  return project_id_pattern.test(project) ? `project-${project}` : "home";
}

// The pen's own address for a place, keeping whatever else the query holds: a pairing code
// stays in the address while its page is open (main.tsx).
export function place_path(to: Place, search: string): string {
  assert(
    search === "" || search.startsWith("?"),
    "a query begins with its mark",
  );
  const query = new URLSearchParams(search);

  if (to === "home") query.delete("at");
  else query.set("at", to);

  const kept = query.toString();
  assert(
    place_named(kept === "" ? "" : `?${kept}`) === to,
    "an address names its place",
  );
  return kept === "" ? path_draw : `${path_draw}?${kept}`;
}

// How Home opens the list of boards on a phone, where the list cannot stand beside it: from a
// button at its top left, where a board has its own. Null where the list stands beside Home.
export type RailOpener = {
  toggle: RefObject<HTMLButtonElement>;
  rail: string;
  open: boolean;
  waiting: number;
  onOpen: () => void;
};
export const RailOpenContext = createContext<RailOpener | null>(null);
