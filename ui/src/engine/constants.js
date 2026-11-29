// Every value below is copied from traffic_semaphore.py (INPUT section).
export const DIRS = ['N', 'E', 'S', 'W'];
export const VEHICLES_PER_DIR = { N: 6, E: 5, S: 6, W: 5 };
export const ARRIVAL_GAP = [1.5, 4.0];      // seconds between vehicles in the same lane
export const SPEED_KMPH = [20, 40];         // vehicle speed range
export const CROSS_DISTANCE_M = 20;         // intersection width + vehicle length
export const GREEN = 10, YELLOW = 3, ALL_RED = 2; // traffic signal timing (seconds)
export const NEEDS = { N: [0, 1], E: [1, 2], S: [2, 3], W: [3, 0] };        // left turn (default)
export const RIGHT_NEEDS = { N: [0, 3], E: [1, 0], S: [2, 1], W: [3, 2] };  // right turn (--right-turns)
export const MIXED_RIGHT_SHARE = 0.25;  // share of right turns when the UI is set to "Mixed"
/** The two quadrants vehicle v crosses, in the order it reaches them. */
export const needsOf = (v) => (v.turn === 'R' ? RIGHT_NEEDS : NEEDS)[v.dir];
export const PHASE = { N: 'NS', S: 'NS', E: 'EW', W: 'EW' };
export const MODES = ['unsafe', 'deadlock', 'ordered', 'signal'];
export const HOLD_MOVE = 0.5;   // self.sleep(0.5): time to move into the first quadrant
export const WATCHDOG_PERIOD = 1.0; // watchdog sleeps 1.0 s between wait-for graph scans
// acquire(timeout=0.05) real seconds with SCALE 0.025 -> waiters re-poll every 2 sim seconds
export const POLL_PERIOD = 0.05 / 0.025;
