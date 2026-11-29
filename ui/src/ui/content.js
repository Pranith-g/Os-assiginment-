// Text for the "How it works" drawer and Teacher mode.
export const TERMS = [
  { group: 'Synchronisation' },
  {
    key: 'semaphore', title: 'Semaphore', tag: 'Q0-Q3',
    text: 'A counter that guards a shared resource. A car calls P (wait) to take it, which sets the value to 0, and V (signal) to give it back. Each quadrant of the junction is a binary semaphore: only one car can be inside it.',
    where: 'The four glowing quadrants and the semaphore table.', show: 'ordered', dom: ['kernel-card'],
  },
  {
    key: 'mutex', title: 'Mutex', tag: 'lock',
    text: 'A lock that only one thread may hold at a time. The program uses one mutex to protect shared data: the occupancy counters, who holds which quadrant and the collision count, so the watchdog never reads half-updated values.',
    where: 'The shared state shown in the semaphore table and live metrics.', show: null, dom: ['kernel-card', 'metrics-card'],
  },
  {
    key: 'critical', title: 'Critical section', tag: 'junction',
    text: 'Code that touches shared data and must not run in two threads at once. Here it is the junction itself: while a car is inside, no other car may use the same quadrant.',
    where: 'The outlined junction box.', show: null, dom: [],
  },
  {
    key: 'race', title: 'Race condition', tag: 'unsafe',
    text: 'When the result depends on who gets there first. Without semaphores, two cars can enter the same quadrant at the same moment, and every overlap is a collision.',
    where: 'Unsafe mode: red bursts and the collision counter.', show: 'unsafe', dom: [],
  },
  { group: 'The four Coffman conditions (all four are needed for deadlock)' },
  {
    key: 'mutual', title: 'Mutual exclusion', tag: '1',
    text: 'A resource can be held by only one car at a time. A quadrant is either free or held, never shared.',
    where: 'Held quadrants (amber).', show: 'deadlock', dom: ['kernel-card'],
  },
  {
    key: 'holdwait', title: 'Hold and wait', tag: '2',
    text: 'A car keeps the quadrant it already has while it waits for the next one. N0 holds Q0 and waits for Q1.',
    where: 'Cars that hold one quadrant and point at the next.', show: 'deadlock', dom: [],
  },
  {
    key: 'nopreempt', title: 'No preemption', tag: '3',
    text: 'Nobody can take a quadrant away from the car holding it. Only the holder can release it, with V.',
    where: 'Lock icons on held quadrants.', show: 'deadlock', dom: [],
  },
  {
    key: 'circular', title: 'Circular wait', tag: '4',
    text: 'A closed chain of cars where each waits for the next: N0 waits for E6, E6 for S11, S11 for W17, W17 for N0. Break any link and the deadlock cannot happen. Ordered mode breaks it by always taking the lower-numbered quadrant first.',
    where: 'The wait-for arrows. In Deadlock mode they close into a ring.', show: 'deadlock', dom: [],
  },
  { group: 'Fixes' },
  {
    key: 'ordering', title: 'Lock ordering', tag: 'ordered',
    text: 'Every car acquires quadrants in increasing number. A cycle would need someone to take a lower number after a higher one, so circular wait is impossible. Safe, but not fair: N and W both start with Q0 and some cars wait a long time.',
    where: 'Ordered mode: long-waiting cars glow amber or red.', show: 'ordered', dom: [],
  },
  {
    key: 'signal', title: 'Signal controller', tag: 'signal',
    text: 'A controller thread gives green to N-S or E-W, then yellow and an all-red clearance. Cars queue first-come-first-served in their lane and only enter if the green lasts long enough to clear the junction. Safe, deadlock free and fair.',
    where: 'Signal mode: lights with countdown rings.', show: 'signal', dom: [],
  },
];

export const TEACHER = {
  collision: (ev) => ({
    title: 'First collision: a race condition',
    text: `${ev.vid} entered Q${ev.q} while ${ev.others.join(', ')} was still inside. Nothing protects the quadrants in this mode, so whoever arrives first just goes.`,
    say: 'Without a semaphore the outcome depends only on timing. That is a race condition, and each red burst is one more collision.',
  }),
  deadlock: (chain, t) => ({
    title: 'Deadlock detected',
    text: `Each car holds one quadrant and waits for the next: ${chain.join(' → ')}. The watchdog found this cycle in the wait-for graph at t = ${t.toFixed(1)} s.`,
    say: 'All four Coffman conditions hold: mutual exclusion, hold and wait, no preemption and circular wait. Nobody can move, so the watchdog aborts the run.',
  }),
  ewgreen: () => ({
    title: 'Phase change: East-West gets green',
    text: 'The controller gave N-S yellow for 3 s, then 2 s of all-red clearance, and now E-W is green. East and west cars waited at the light instead of fighting over quadrants.',
    say: 'The lights decide who may compete for the semaphores, so there are no collisions and no circular wait. Waiting is shared fairly between directions.',
  }),
  starve: (vid, w) => ({
    title: 'Safe, but not fair',
    text: `${vid} has been waiting ${w.toFixed(0)} s. Lock ordering removed circular wait, so there is no deadlock, but N and W cars both need Q0 first and nothing decides whose turn it is.`,
    say: 'Preventing deadlock is not the same as being fair. Some cars wait much longer than others: this is starvation.',
  }),
};
