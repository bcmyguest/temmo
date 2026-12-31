/**
 * The demo's data. The project is invented; the two changes under fleet-map/ are real: each agent built its version once,
 * from TASK and starter.patch, in its own OpenShell sandbox. The -visual patches are our small visual fixes on top; faults in
 * how a version works stay in, because the review judges them. The app diffs them and runs CHECKS on them.
 */
export const PROJECT = "fleet-map";
export const TASK = "Build a live 3D map of our delivery vans. Show the city at night, every route and arrival time. Tap a bridge to close it and plan new routes.";
export const ASK_PR = "Looks good. Open the pull request.";
export const PR_URL = "https://github.com/example/fleet-map/pull/42";
export const PREVIEW = "The live 3D map";
export const CHECKS = ["npm ci", "npm run build", "npm test", "npm run lint"];
export const MODELS = { claude: ["claude-opus-5-6"], opencode: ["lemonade/Qwen4-35B-A3B-Gufo"] };
/** The factory's limits and what it did today: statuses of its runs, newest first. */
export const FACTORY = { atOnce: 2, perDay: 12, today: ["running", "done", "done", "done"] };

/** In the order they are picked; `message` is the agent's own commit message and `report` a passage of its own last message, word for word. */
export const ATTEMPTS = [
  {
    harness: "claude", name: "Live 3D delivery map", message: "feat: live 3D night map of the vans",
    report: `**What you see**
- **City:** it is night, with lit windows, street lamps, a moving river and four lit bridges. The camera flies in, then sways slowly over the whole city.
- **Vans:** all 12 drive their streets with headlights on, each on a glowing route in its own colour. Vans that share a street get lanes side by side.
- **Arrival times:** all 12 stay on screen in a board at the bottom. I checked widths from 320 to 1440 px and no time was cut off.`,
    opened: "Pull request #42 is open. All 18 tests pass.",
  },
  {
    harness: "opencode", name: "Live 3D delivery map", message: "Night-city delivery map: 3D scene, routing/sim core, tests, HUD",
    report: `- 16 unit tests covering routing, schedules, re-routing, drive-off-bridge, stuck states, and clock wrapping

Verified in headless Chromium at 390×844: page boots clean (no JS errors), clock ticks, cards render ETAs 21:48–21:51, and screenshots confirm the lit night city, glowing routes, and window textures render correctly.`,
  },
];

/** The answer of a real blind reviewer (Claude Opus 5.6, which saw no names) on both versions with their visual fixes, word for word; {1} and {2} name the attempts. */
export const REVIEW = {
  rows: [
    ["Closing a bridge while vans are under way",
      "Only affected vans get a new route, and they keep their remaining stops. In my run one van changed and showed 4 min later.",
      "Vans lose stops they have not served. In my run, a tap at about 21:46 threw an error and froze the clock, vans and map for good."],
    ["Arrival times on a 390 x 844 phone",
      "All 12 vans and their times fit on one board without scrolling. Tapping a van also lists the time at each stop.",
      "About six full cards show at once; the list must be scrolled for the rest. There are no times for single stops."],
    ["Finding and tapping a bridge",
      "Each bridge has a named button on the map that turns red and says closed. A message says how many vans change route or have no way left.",
      "Bridges have no names or labels. You tap the bridge itself in the 3D view; it turns red and a short message appears."],
    ["Look and camera on a phone",
      "Opens on the whole city with lit streets, numbered vans and coloured routes. Drag moves the map, pinch zooms, and it can follow a van.",
      "Opens on part of a darker city with tiny van tags. Drag only orbits; there is no pinch zoom or way to move the map, but it can follow a van."],
    ["Code to maintain",
      "Many modules with custom shaders, its own camera control and a bundled font, so more to learn; the README explains the parts.",
      "One main file for scene, input and panel, plus small routing and fleet files. Easier to read, but the rerouting needs a fix."],
  ],
  pick: 1,
  why: "{1} does the central job, closing a bridge and replanning mid-trip, while {2} drops stops and can freeze the whole page when a bridge is tapped after the vans have set off.",
  instead: "Choose {2} if you want a much smaller base to build on and will first fix its rerouting and add touch zoom.",
};
