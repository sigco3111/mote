/** Hand-drawn 24 px line icons. One stroke weight, round ends, a little asymmetry so they feel drawn and not generated. */
import type { ToolId } from '../contracts';

const svg = (body: string, extra = ''): string =>
  `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${body}</svg>`;

export const TOOL_ICON: Record<ToolId, string> = {
  // a broken stone and the three streaks it leaves
  meteor: svg('<path d="M5 13.300 8.300 11.200 12 12.300l1.500 3.500-1.500 3.900-4 1.200-3.600-2.300-.8-3.200z"/><path d="M8.300 11.200 9 14.700l-4.600 1.900M9 14.700l4.500 1.100"/><path d="M13.600 9.900 20.900 2.900M9.700 7.600 13.600 3.700M16.500 13.900l3.900-3.900" class="mv-tail"/>'),
  // a cone with its top blown off, lava in the notch, fire above
  volcano: svg('<path d="M2.300 20.800c3.700-1.300 5-6 6.300-9.900h6.800c1.300 3.900 2.600 8.600 6.300 9.900z"/><path d="M10 10.900c.1 2.300 1 2 1.200 4.100.1 1.200 1.400 1.200 1.500 0 .2-1.500 1.200-1.800 1.300-4.100"/><path d="M12 7.900V2.900M8.800 8.200 7 5M15.200 8.200 17 5" class="mv-up"/>'),
  // a funnel of turning air that touches down
  twister: svg('<path d="M6.200 6.700C4.800 6.300 4 5.800 4 5.200 4 4 7.600 3 12 3s8 1 8 2.200-3.600 2.200-8 2.200" class="mv-w1"/><path d="M6.400 9.800c1.300.8 3.500 1.200 6 1.200 1.900 0 3.700-.3 5-.8" class="mv-w2"/><path d="M8.700 13.700c1 .5 2.300.8 3.700.8 1.100 0 2.100-.2 2.900-.5" class="mv-w3"/><path d="M10.400 17.200c.6.200 1.300.3 2 .3.500 0 1 0 1.400-.1M11.500 20.700h1.300" class="mv-w2"/>'),
  // heavy cloud, one stroke, rain on both sides
  storm: svg('<path d="M7 13.700a4 4 0 0 1-.4-8 5.400 5.400 0 0 1 10.300-.5 4.300 4.300 0 0 1 .5 8.500"/><path d="M13.100 9.700 9.800 15.300h4.300L11.300 21.200" class="mv-bolt"/><path d="M6.700 17.200 5.900 19.600M17.900 17.200l-.8 2.400"/>'),
  // the breaker, just before it falls
  wave: svg('<path d="M2.300 19.800c5.400 0 5-6.100 6.500-10C10 6.600 12.400 4.600 15.500 4.600c3.400 0 5.800 2 6.300 4.900-1.900-1.700-5-1.800-6.200.2-1.300 2.200.1 5 3 5.900" class="mv-roll"/><path d="M2.300 19.800h19.400M12.100 13.900c.2 1.500.9 2.700 2.100 3.500"/>'),
  // the dark middle, its bright disc, the light bent over it
  hole: svg('<circle cx="12" cy="12" r="3.700" fill="#05060a" fill-opacity=".8"/><g class="mv-disc"><path d="M8.100 12.600c-3.600 1.900-5.800 3.900-5.300 5 .7 1.500 5.900.3 11.500-2.600s9.600-6.300 8.900-7.800c-.5-1-2.900-.9-6.300.100" transform="translate(-.9 -.3)"/></g><path d="M5.900 9.200a6.800 6.800 0 0 1 9.600-3" />'),
  // the great tree with its roots
  life: svg('<path d="M12 20.300v-7.200M12 16.900l3-2.700M12 15.100l-2.500-2.200"/><path d="M7.300 14.100a4.400 4.400 0 0 1-1.300-8.300 6.100 6.100 0 0 1 11.900 0 4.400 4.400 0 0 1-1.200 8.300" class="mv-grow"/><path d="M12 20.300c-1.300-.3-2.800 0-4.300 1M12 20.300c1.300-.3 2.800 0 4.300 1"/>'),
  // a house, and time that turns back round it
  mend: svg('<path d="M6.400 13.200 12 8.500l5.600 4.700M7.800 12.300v7.700h8.400v-7.700M10.700 20v-3.500h2.600V20"/><path d="M3.700 10.300A8.900 8.900 0 0 1 19 6.700M19.500 3v3.900h-3.900" class="mv-disc"/>'),
  // a paper lantern on its way up
  feast: svg('<path d="M7.500 4.700c2.800-1.700 6.200-1.700 9 0 .7 3.700.1 7.200-1.600 10.200H9.100C7.400 11.900 6.800 8.400 7.500 4.700z"/><path d="M10.100 14.900v1.800h3.800v-1.800M12 8.300c1.500 1.500 1.500 3 0 3.900-1.500-.9-1.500-2.400 0-3.900z"/><path d="M12 19v2.200M8.300 18.700l-.9 1.700M15.700 18.700l.9 1.700" class="mv-down"/>'),
  // ground that swells under the hand
  raise: svg('<path d="M2.500 16.700c3.500 0 4.300-6.500 9.500-6.500s6 6.500 9.500 6.500" class="mv-swell"/><path d="M2.500 20.600c4.300 0 5.800-2.800 9.500-2.800s5.200 2.800 9.500 2.800"/><path d="M12 6.900V2.600M9.900 4.700 12 2.600l2.100 2.100" class="mv-up"/>'),
  dig: svg('<path d="M2.500 9.700c3.500 0 4.300 6.500 9.500 6.500s6-6.500 9.500-6.500"/><path d="M2.500 15.800c4.300 0 5.800 4 9.500 4s5.200-4 9.500-4"/><path d="M12 3v6.900M9.900 7.800 12 9.900l2.100-2.100" class="mv-down"/>'),
  rain: svg('<path d="M7.200 14.200a3.900 3.900 0 0 1-.5-7.800 5.200 5.200 0 0 1 9.900-.5 4.200 4.200 0 0 1 .7 8.300z"/><path d="M8.900 17.300l-1 2.900M13 17.300l-1 2.900M17.100 17.300l-1 2.900" class="mv-down"/>'),
  seed: svg('<path d="M12 20.500V11.600"/><path d="M12 14.200c0-3.500-2.500-5.600-6.900-5.600 0 3.700 2.700 5.700 6.900 5.600z"/><path d="M12 11.600c0-4.300 2.500-7.200 7.400-7.400.2 4.700-2.600 7.500-7.400 7.400z"/>'),
};

/** Name, one plain sentence, and the colour of the light in the explorer's lantern. */
export const POWER: Record<ToolId, [name: string, line: string, colour: string]> = {
  meteor: ['Meteor', 'Click, and look up', '#ff9550'],
  volcano: ['Volcano', 'Click, then stand back', '#ff6a4a'],
  twister: ['Twister', 'Hold, and lead it with your hand', '#cfd8c2'],
  storm: ['Storm', 'Hold for lightning where you point', '#93b9ff'],
  wave: ['Great wave', 'The sea steps back. Then it comes', '#56d3de'],
  hole: ['Black hole', 'Hold, then let go', '#b897ff'],
  life: ['Life', 'Click, and everything grows again', '#a2e070'],
  mend: ['Rewind', 'Click the ruins: time runs backwards', '#ffd98a'],
  feast: ['Festival', 'Night falls, and the lanterns rise', '#ffb45e'],
  raise: ['Shape', 'Hold to raise the land, with Shift to sink it', '#e8bf84'],
  dig: ['Sink', 'The land gives way', '#e8bf84'],
  rain: ['Rain', 'A gentle shower', '#93b9ff'],
  seed: ['Seed', 'Trees, by the handful', '#a2e070'],
};

export const ICON = {
  sound: svg('<path d="M4 9.700v4.600h3.200l4.300 3.600V6.100L7.200 9.700z"/><path class="on" d="M15.200 9.200a4 4 0 0 1 0 5.600M17.900 6.700a7.600 7.600 0 0 1 0 10.600"/><path class="off" d="M15.600 9.700l4.600 4.600M20.200 9.700l-4.600 4.600"/>'),
  menu: svg('<path d="M4.500 8h8.300M17.200 8h2.300M4.500 16h2.300M11.200 16h8.300"/><circle cx="15" cy="8" r="2.200"/><circle cx="9" cy="16" r="2.200"/>'),
  // the whole planet, seen from outside, a little tilted like the real thing
  globe: svg('<circle cx="12" cy="12" r="8.300"/><g transform="rotate(18 12 12)"><path d="M12 3.700c-2.700 2.200-4 5-4 8.300s1.300 6.100 4 8.300c2.700-2.200 4-5 4-8.300s-1.300-6.100-4-8.300z"/><path d="M4.600 8.500c2.300.8 4.800 1.200 7.400 1.200s5.100-.4 7.400-1.200M4.600 15.500c2.300-.8 4.800-1.200 7.400-1.200s5.100.4 7.400 1.200"/></g>'),
  photo: svg('<path d="M3.500 8.300c0-.9.700-1.600 1.600-1.600h2.300l1.500-2.200h6.200l1.500 2.200h2.300c.9 0 1.600.7 1.600 1.600v9c0 .9-.7 1.600-1.600 1.600H5.100c-.9 0-1.600-.7-1.600-1.600z"/><circle cx="12" cy="12.700" r="3.400"/>'),
  clip: svg('<rect x="3.200" y="6" width="12.600" height="12" rx="2.400"/><path d="M15.800 10.600l5-2.800v8.400l-5-2.800"/>'),
  full: svg('<path d="M4 9V5.200C4 4.500 4.500 4 5.200 4H9M15 4h3.800c.7 0 1.200.5 1.200 1.200V9M20 15v3.800c0 .7-.5 1.200-1.200 1.200H15M9 20H5.200C4.500 20 4 19.500 4 18.800V15"/>'),
  hide: svg('<path d="M3 12s3.300-5.800 9-5.800S21 12 21 12s-3.300 5.800-9 5.800S3 12 3 12z"/><circle cx="12" cy="12" r="2.500"/>'),
  person: svg('<circle cx="12" cy="7.200" r="3.400"/><path d="M5.200 20.300c0-4.700 2.600-7.600 6.800-7.600s6.800 2.900 6.800 7.600"/>'),
  jump: svg('<path d="M12 18.500V6.200M6.800 11.300 12 6l5.200 5.300"/>'),
  down: svg('<path d="M12 5.500v12.300M6.800 12.700 12 18l5.200-5.300"/>'),
  close: svg('<path d="M6.700 6.500 17.400 17.300M17.200 6.700 6.600 17.500"/>'),
};
