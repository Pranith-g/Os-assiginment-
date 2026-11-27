// World geometry. Units: H = half the size of the intersection box (box = 2H x 2H).
// Screen convention: +x east, +y south. The box is split into quadrants
//   Q0 top-left, Q1 top-right, Q2 bottom-right, Q3 bottom-left   (as in the Python docstring)
// A vehicle from N enters Q0 and turns left through Q1 (exit east); E: Q1 -> Q2 (exit south);
// S: Q2 -> Q3 (exit west); W: Q3 -> Q0 (exit north). Each path is the N path rotated
// clockwise by 90 degrees per direction, so the four paths form the closed chain that
// makes circular wait possible.
export const H = 1;
export const R = 2.7;           // world half-extent of the shorter screen side
export const R_PATH = 5.9;      // paths start/end this far out (covers wide canvases)
export const CAR_L = 0.42;      // car length
export const CAR_W = 0.24;      // car width
export const GAP = 0.13;        // gap between queued cars
export const STOP_GAP = 0.07;   // distance from stop line to box edge
export const IN_OFF = 0.75;     // inbound lane offset from centre
export const OUT_OFF = 0.25;    // outbound lane offset from centre
const ARC_R = IN_OFF - OUT_OFF; // turning radius (0.5)

const ROT = { N: 0, E: 1, S: 2, W: 3 };
export const rotate = (x, y, k) => {
  for (let i = 0; i < k; i++) [x, y] = [-y, x];
  return [x, y];
};
export const rotAngle = (a, k) => a + (k * Math.PI) / 2;

// Canonical N path pieces
const START = R_PATH + CAR_L;
const LA = START - IN_OFF;                 // straight down from y=-START to y=-IN_OFF
const ARC = (Math.PI / 2) * ARC_R;         // quarter turn
const LB = START + OUT_OFF;                // straight east from x=-OUT_OFF to x=START
export const PATH_LEN = LA + ARC + LB;

function canonical(s) {
  if (s <= LA) return [-IN_OFF, -START + s, Math.PI / 2];
  if (s <= LA + ARC) {
    const a = (s - LA) / ARC_R;            // 0..pi/2
    const cx = -OUT_OFF, cy = -IN_OFF;     // arc centre
    const ang = Math.PI - a;               // from pi down to pi/2
    return [cx + ARC_R * Math.cos(ang), cy + ARC_R * Math.sin(ang), Math.PI / 2 - a];
  }
  const u = s - LA - ARC;
  return [-OUT_OFF + u, -OUT_OFF, 0];
}

/** Position {x, y, a} of a car centre at arc length s along direction d's path. */
export function pointAt(d, s) {
  const [cx, cy, ca] = canonical(Math.max(-2, Math.min(PATH_LEN + 2, s)));
  const k = ROT[d];
  const [x, y] = rotate(cx, cy, k);
  return { x, y, a: rotAngle(ca, k) };
}

// Key arc-length positions (same for every direction thanks to the symmetry)
export const S_BOX_IN = START - H;                              // front of car at box edge
export const S_STOP = S_BOX_IN - STOP_GAP - CAR_L / 2;          // centre when waiting at the stop line
export const S_HOLD = LA + ARC - 0.05;                          // inside the first quadrant, facing the second
export const S_BOUNDARY = LA + ARC + OUT_OFF;                   // first -> second quadrant boundary
export const S_CLEAR = LA + ARC + OUT_OFF + H + CAR_L / 2 + 0.05; // rear has left the box
export const QUEUE_STEP = CAR_L + GAP;

/** Polyline of the full path, for drawing guides. */
export function pathPolyline(d, step = 0.05) {
  const pts = [];
  for (let s = 0; s <= PATH_LEN; s += step) pts.push(pointAt(d, s));
  return pts;
}

// Quadrant rectangles [x, y, w, h]
export const QUADS = [
  [-H, -H, H, H], // Q0
  [0, -H, H, H],  // Q1
  [0, 0, H, H],   // Q2
  [-H, 0, H, H],  // Q3
];
export const quadCenter = (q) => { const r = QUADS[q]; return { x: r[0] + r[2] / 2, y: r[1] + r[3] / 2 }; };

// Traffic light placement for each approach (beside the inbound lane, before the box)
export function lightPose(d) {
  const k = ROT[d];
  const [x, y] = rotate(-H - 0.34, -H - 0.36, k);
  return { x, y, a: rotAngle(0, k) };
}
