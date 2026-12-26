// Every part of a run. A new part is added here and nowhere else.

import type { Kit } from '../world/run'
import { flag } from '../world/options'
import { again_kit } from './again'
import { agents_kit } from './agents'
import { astray_kit } from './agents/astray'
import { alike_kit } from './alike'
import { boards_kit } from './boards'
import { explore_kit } from './explore'
import { people_kit } from './people'
import { probes_kit } from './probes'
import { requests_kit } from './requests'
import { drawing_kit } from './requests/drawing'
import { forged_kit } from './requests/forged'
import { rights_kit } from './rights'
import { roads_kit } from './roads'
import { screens_kit } from './screens'
import { tailnet_kit } from './requests/tailnet'
import { setup_kit } from './setup'
import { stories_kit } from './stories'
import { troubles_kit } from './troubles'
import { updates_kit } from './updates'
import { versions_kit } from './versions'

// The roads come first: the devices of a run need to know whether it has them. What was set up by
// hand comes last, as it may take away what others put there.
export const kits_all: readonly Kit[] = [
  roads_kit, boards_kit, people_kit, probes_kit, troubles_kit, drawing_kit, forged_kit,
  requests_kit, rights_kit, versions_kit, updates_kit, agents_kit, again_kit, alike_kit,
  astray_kit, screens_kit, tailnet_kit, setup_kit, stories_kit,
  ...flag('explore') ? [explore_kit] : [],
]
