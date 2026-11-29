import { PyRandom } from './random.js';
import { DIRS, VEHICLES_PER_DIR, ARRIVAL_GAP, SPEED_KMPH, CROSS_DISTANCE_M } from './constants.js';

const round = (x, n) => Number(x.toFixed(n)); // matches Python round() for non-tie doubles

// Port of make_vehicles(seed)
export function makeVehicles(seed) {
  const rnd = new PyRandom(seed);
  const vehicles = [];
  let vid = 0;
  for (const d of DIRS) {
    let t = 0.0; // first car of every lane arrives at t=0
    for (let k = 0; k < VEHICLES_PER_DIR[d]; k++) {
      const speed = rnd.uniform(SPEED_KMPH[0], SPEED_KMPH[1]);
      vehicles.push({
        id: `${d}${vid}`, dir: d, arrival: round(t, 1),
        speed: round(speed, 1),
        cross: round(CROSS_DISTANCE_M / (speed / 3.6), 2),
        index: vid,
      });
      vid++;
      t += rnd.uniform(ARRIVAL_GAP[0], ARRIVAL_GAP[1]);
    }
  }
  return vehicles;
}
