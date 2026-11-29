"""
Problem Statement 12 - Traffic Control at an Intersection using Semaphores
OS concepts: semaphores, mutex, critical section, race condition,
             deadlock (Coffman conditions, circular wait), deadlock prevention,
             deadlock detection (wait-for graph), starvation / fairness.

Intersection model (simplified): the junction is split into 4 conflict zones
(quadrants Q0..Q3). A vehicle approaching from a direction must pass through
TWO of them, and the zones are arranged so that the four paths form a closed
chain (the classic gridlock situation):
            N
        +---+---+
        | Q0| Q1|        approach from N uses Q0 -> Q1
     W  +---+---+  E     approach from E uses Q1 -> Q2
        | Q3| Q2|        approach from S uses Q2 -> Q3
        +---+---+        approach from W uses Q3 -> Q0
            S
Each quadrant is a binary semaphore (only one vehicle in it at a time).
With --right-turns P, a share P of the vehicles turns right instead. A right turn
also crosses two quadrants, but the other way round the chain:
        N right: Q0 -> Q3    E right: Q1 -> Q0    S right: Q2 -> Q1    W right: Q3 -> Q2

Four modes are simulated with the SAME input, so they can be compared:
  unsafe   - no semaphores at all          -> race condition / collisions
  deadlock - semaphores, naive order       -> circular wait -> DEADLOCK (detected)
  ordered  - semaphores, global order      -> deadlock prevented (no lights)
  signal   - semaphores + traffic lights   -> safe, fair, deadlock-free (main solution)

Run:  python traffic_semaphore.py               (runs all 4 modes + comparison table)
      python traffic_semaphore.py --mode signal  (only the main solution, full log)
      python traffic_semaphore.py --runs 5       (repeat each mode, show run-to-run spread)
      python traffic_semaphore.py --json out.json (also save vehicles, results and logs)
      python traffic_semaphore.py --right-turns 0.25 (about 1 in 4 vehicles turns right)
Tests: python -m unittest discover tests
"""
import argparse
import json
import random
import statistics
import threading
import time

# ------------------------------------------------------------------ INPUT
DIRS = ["N", "E", "S", "W"]
VEHICLES_PER_DIR = {"N": 6, "E": 5, "S": 6, "W": 5}   # vehicles approaching per direction
ARRIVAL_GAP = (1.5, 4.0)          # seconds between vehicles in the same lane
SPEED_KMPH = (20, 40)             # vehicle speed range
CROSS_DISTANCE_M = 20             # intersection width + vehicle length
GREEN, YELLOW, ALL_RED = 10, 3, 2  # traffic signal timing (seconds)
SCALE = 0.025                     # 1 simulated second = 25 ms real time

NEEDS = {"N": (0, 1), "E": (1, 2), "S": (2, 3), "W": (3, 0)}          # left turn (default)
RIGHT_NEEDS = {"N": (0, 3), "E": (1, 0), "S": (2, 1), "W": (3, 2)}    # right turn
PHASE = {"N": "NS", "S": "NS", "E": "EW", "W": "EW"}


def jain_index(values):
    """Jain's fairness index: (sum x)^2 / (n * sum x^2). 1.0 = every value equal,
    1/n = one value takes everything. All-zero input (nobody waited) counts as fair."""
    values = list(values)
    sq = sum(x * x for x in values)
    return 1.0 if sq == 0 else sum(values) ** 2 / (len(values) * sq)


def needs(v):
    """The two quadrants vehicle v crosses, in the order it reaches them."""
    return (RIGHT_NEEDS if v.get("turn") == "R" else NEEDS)[v["dir"]]


def make_vehicles(seed, right_turns=0.0):
    rnd = random.Random(seed)
    # turns come from a separate stream, so arrivals and speeds are the same for any share
    turn_rnd = random.Random(seed * 7919 + 1)
    vehicles, vid = [], 0
    for d in DIRS:
        t = 0.0                                   # first car of every lane arrives at t=0
        for _ in range(VEHICLES_PER_DIR[d]):
            speed = rnd.uniform(*SPEED_KMPH)
            vehicles.append({"id": f"{d}{vid}", "dir": d, "arrival": round(t, 1),
                             "speed": round(speed, 1),
                             "cross": round(CROSS_DISTANCE_M / (speed / 3.6), 2),
                             "turn": "R" if turn_rnd.random() < right_turns else "L"})
            vid += 1
            t += rnd.uniform(*ARRIVAL_GAP)
    return vehicles


class Intersection:
    def __init__(self, mode, vehicles):
        self.mode = mode
        self.vehicles = vehicles
        # --- semaphores (Solution step 1)
        self.quad_sem = [threading.Semaphore(1) for _ in range(4)]      # intersection quadrants
        self.lane_sem = {d: threading.Semaphore(1) for d in DIRS}       # 1 vehicle per direction inside
        # --- mutex protecting all shared data (Solution step 4)
        self.mutex = threading.Lock()
        self.light_cv = threading.Condition(self.mutex)                 # vehicles wait for green here
        self.light = {"NS": "RED", "EW": "RED"}
        self.green_end = 0.0
        self.next_ticket = {d: 0 for d in DIRS}                         # FIFO order per lane
        self.serving = {d: 0 for d in DIRS}
        self.occupancy = [0, 0, 0, 0]
        self.holder = {}                                                # quadrant -> vehicle
        self.wanting = {}                                               # vehicle -> quadrant
        self.collisions = 0
        self.deadlock_chain = None
        self.results, self.log = [], []
        self.done, self.abort = threading.Event(), threading.Event()
        self.t0 = None

    # ---------------------------------------------------------- helpers
    def now(self):
        return (time.monotonic() - self.t0) / SCALE

    def sleep(self, sim_seconds):
        self.done.wait(sim_seconds * SCALE)

    def say(self, msg):                  # caller may or may not hold mutex
        self.log.append(f"[t={self.now():6.1f}s] {msg}")

    def take(self, q, vid):
        """P(wait) on a quadrant semaphore, recording state for deadlock detection."""
        with self.mutex:
            self.wanting[vid] = q
        while not self.quad_sem[q].acquire(timeout=0.05):
            if self.abort.is_set():
                with self.mutex:
                    self.wanting.pop(vid, None)
                return False
        if self.abort.is_set():                 # deadlock was declared: give it back, stop
            self.quad_sem[q].release()
            with self.mutex:
                self.wanting.pop(vid, None)
            return False
        with self.mutex:
            self.wanting.pop(vid, None)
            self.holder[q] = vid
        return True

    def give(self, q):
        """V(signal) on a quadrant semaphore."""
        with self.mutex:
            self.holder.pop(q, None)
        self.quad_sem[q].release()

    def enter(self, q, vid):             # critical section entry: collision check
        with self.mutex:
            self.occupancy[q] += 1
            if self.occupancy[q] > 1:
                self.collisions += 1
                self.say(f"!! COLLISION in Q{q} ({vid} entered while occupied)")

    def leave(self, q):
        with self.mutex:
            self.occupancy[q] -= 1

    # ---------------------------------------------------------- traffic light thread
    def controller(self):
        while not self.done.is_set():
            for phase, other in (("NS", "EW"), ("EW", "NS")):
                with self.light_cv:
                    self.light[phase], self.light[other] = "GREEN", "RED"
                    self.green_end = self.now() + GREEN
                    self.say(f"SIGNAL  {phase} = GREEN, {other} = RED")
                    self.light_cv.notify_all()
                self.sleep(GREEN)
                if self.done.is_set():          # simulation finished: stop quietly
                    return
                with self.light_cv:
                    self.light[phase] = "YELLOW"
                    self.say(f"SIGNAL  {phase} = YELLOW")
                self.sleep(YELLOW)
                if self.done.is_set():
                    return
                with self.light_cv:
                    self.light[phase] = "RED"
                    self.say("SIGNAL  ALL RED (clearance)")
                self.sleep(ALL_RED)
                if self.done.is_set():
                    return

    # ---------------------------------------------------------- deadlock detector thread
    def watchdog(self):
        """Builds a wait-for graph (vehicle -> vehicle holding the quadrant it wants)
        and looks for a cycle = deadlock."""
        while not self.done.is_set():
            self.sleep(1.0)
            with self.mutex:
                graph = {v: self.holder.get(q) for v, q in self.wanting.items()}
                for start in graph:
                    chain, cur = [start], graph.get(start)
                    while cur is not None and cur not in chain:
                        chain.append(cur)
                        cur = graph.get(cur)
                    if cur == start and len(chain) > 1:
                        self.deadlock_chain = chain + [start]
                        detail = ", ".join(
                            f"{v} holds Q{[q for q, h in self.holder.items() if h == v][0]}"
                            f" waits Q{self.wanting[v]}" for v in chain)
                        self.say(f"XX DEADLOCK DETECTED (circular wait): {detail}")
                        self.abort.set()
                        return

    # ---------------------------------------------------------- vehicle thread
    def vehicle(self, v):
        vid, d, need = v["id"], v["dir"], needs(v)
        self.sleep(v["arrival"])
        if self.abort.is_set():
            return
        arrival = self.now()
        rec = {**v, "wait": None, "status": "aborted"}
        turn = " turning right" if v["turn"] == "R" else ""
        self.say(f"ARRIVE  {vid} from {d} at {v['speed']} km/h{turn}")

        if self.mode == "unsafe":                          # no synchronisation
            entered = self.now()
            for q in need:
                self.enter(q, vid)
            self.sleep(v["cross"])
            for q in need:
                self.leave(q)

        elif self.mode in ("deadlock", "ordered"):
            order = need if self.mode == "deadlock" else sorted(need)   # <- the only difference
            got = []
            for i, q in enumerate(order):
                if not self.take(q, vid):
                    for g in got:
                        self.give(g)
                    self.results.append(rec)
                    return
                got.append(q)
                if i == 0:
                    self.say(f"HOLD    {vid} acquired Q{q}, needs Q{order[1]}")
                    self.sleep(0.5)                        # time to move into first quadrant
            entered = self.now()
            for q in need:
                self.enter(q, vid)
            self.sleep(v["cross"])
            for q in need:
                self.leave(q)
            for q in got:
                self.give(q)

        else:                                              # "signal" - main solution
            with self.light_cv:
                ticket = self.next_ticket[d]
                self.next_ticket[d] += 1
                self.light_cv.wait_for(lambda: self.serving[d] == ticket)       # FIFO in lane
            self.lane_sem[d].acquire()                     # previous car from my lane has left
            with self.light_cv:                            # wait for green with time to clear
                self.light_cv.wait_for(lambda: self.light[PHASE[d]] == "GREEN"
                                       and self.green_end - self.now() >= v["cross"])
            for q in sorted(need):                         # ordered acquisition (extra safety)
                self.take(q, vid)
            entered = self.now()
            with self.light_cv:
                self.serving[d] += 1                       # next car in my lane may queue up
                self.light_cv.notify_all()
            for q in need:
                self.enter(q, vid)
            self.sleep(v["cross"])
            for q in need:
                self.leave(q)
            for q in sorted(need):
                self.give(q)
            self.lane_sem[d].release()

        rec["wait"] = round(entered - arrival, 1)
        rec["status"] = "crossed"
        with self.mutex:
            self.say(f"CROSSED {vid} waited {rec['wait']:.1f}s, crossing took {v['cross']}s")
            self.results.append(rec)

    # ---------------------------------------------------------- run
    def run(self):
        self.t0 = time.monotonic()
        helpers = [threading.Thread(target=self.watchdog, daemon=True)]
        if self.mode == "signal":
            helpers.append(threading.Thread(target=self.controller, daemon=True))
        cars = [threading.Thread(target=self.vehicle, args=(v,)) for v in self.vehicles]
        for t in helpers + cars:
            t.start()
        for c in cars:
            c.join()
        total = self.now()
        self.done.set()
        return self.summary(total)

    def summary(self, total):
        crossed = [r for r in self.results if r["status"] == "crossed"]
        waits = [r["wait"] for r in crossed] or [0]
        per_dir = {d: [r["wait"] for r in crossed if r["dir"] == d] for d in DIRS}
        per_dir_avg = {d: (sum(w) / len(w) if w else 0) for d, w in per_dir.items()}
        return {
            "mode": self.mode, "crossed": len(crossed), "total": len(self.vehicles),
            "collisions": self.collisions, "deadlock": self.deadlock_chain is not None,
            "avg_wait": sum(waits) / len(waits), "max_wait": max(waits),
            "per_dir": per_dir_avg,
            "fairness": jain_index(per_dir_avg.values()),   # across directions, 1.0 = even
            "time": total, "throughput": 60 * len(crossed) / total if total else 0,
        }


def print_log(sim, limit):
    lines = sim.log if limit is None else sim.log[:limit]
    for line in lines:
        print("  " + line)
    if limit is not None and len(sim.log) > limit:
        print(f"  ... ({len(sim.log) - limit} more log lines)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", default="all", choices=["all", "unsafe", "deadlock", "ordered", "signal"])
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--runs", type=int, default=1,
                    help="repeat each mode N times; thread scheduling makes some modes vary")
    ap.add_argument("--json", metavar="PATH", help="also write vehicles, results and logs as JSON")
    ap.add_argument("--right-turns", type=float, default=0.0, metavar="P",
                    help="share of vehicles that turn right, 0..1 (default 0: all turn left)")
    args = ap.parse_args()
    if not 0 <= args.right_turns <= 1:
        ap.error("--right-turns must be between 0 and 1")
    if args.runs < 1:
        ap.error("--runs must be at least 1")

    vehicles = make_vehicles(args.seed, args.right_turns)
    mixed = any(v["turn"] == "R" for v in vehicles)
    print("INPUT")
    print(f"  Vehicles per direction : {VEHICLES_PER_DIR}  (total {len(vehicles)})")
    print(f"  Speeds                 : {SPEED_KMPH[0]}-{SPEED_KMPH[1]} km/h, crossing distance {CROSS_DISTANCE_M} m")
    print(f"  Signal timing          : green {GREEN}s, yellow {YELLOW}s, all-red {ALL_RED}s")
    if mixed:
        print(f"  Turns                  : {sum(v['turn'] == 'R' for v in vehicles)} right, "
              f"{sum(v['turn'] == 'L' for v in vehicles)} left")
    print(f"  {'Vehicle':<8}{'Dir':<5}{'Arrival(s)':>11}{'Speed':>8}{'Cross(s)':>10}" + ("  Turn" if mixed else ""))
    for v in vehicles:
        print(f"  {v['id']:<8}{v['dir']:<5}{v['arrival']:>11}{v['speed']:>8}{v['cross']:>10}"
              + (f"  {'right' if v['turn'] == 'R' else 'left'}" if mixed else ""))

    modes = ["unsafe", "deadlock", "ordered", "signal"] if args.mode == "all" else [args.mode]
    results, logs, repeats = [], {}, {}
    for m in modes:
        print(f"\n=================== MODE: {m.upper()} ===================")
        sim = Intersection(m, [dict(v) for v in vehicles])
        res = sim.run()
        print_log(sim, None if args.mode != "all" else (40 if m == "signal" else 14))
        results.append(res)
        logs[m] = sim.log
        repeats[m] = [res] + [Intersection(m, [dict(v) for v in vehicles]).run()
                              for _ in range(args.runs - 1)]

    print("\n=================== COMPARISON ===================")
    print(f"{'Mode':<10}{'Crossed':>9}{'Collisions':>12}{'Deadlock':>10}"
          f"{'AvgWait':>9}{'MaxWait':>9}{'Veh/min':>9}")
    for r in results:
        print(f"{r['mode']:<10}{str(r['crossed']) + '/' + str(r['total']):>9}{r['collisions']:>12}"
              f"{'YES' if r['deadlock'] else 'no':>10}{r['avg_wait']:>8.1f}s{r['max_wait']:>8.1f}s"
              f"{r['throughput']:>9.1f}")
    print("\nAverage wait per direction (s):")
    for r in results:
        print(f"  {r['mode']:<10}" + "  ".join(f"{d}:{r['per_dir'][d]:5.1f}" for d in DIRS))

    print("\nFairness across directions (Jain's index of the averages above, 1.00 = even):")
    for r in results:
        note = "  (nobody waited)" if r["crossed"] and r["avg_wait"] == 0 else \
               "  (deadlock: nobody crossed)" if r["deadlock"] else ""
        print(f"  {r['mode']:<10}{r['fairness']:5.2f}{note}")

    if args.runs > 1:
        print(f"\n=================== {args.runs} RUNS PER MODE ===================")
        print("Threads are scheduled by the OS, so the order in which waiting cars win a")
        print("semaphore can change between runs. Spread of the average wait:")
        print(f"{'Mode':<10}{'AvgWait mean':>14}{'min':>8}{'max':>8}{'stdev':>8}{'Collisions':>12}{'Deadlocks':>11}")
        for m, rs in repeats.items():
            w = [r["avg_wait"] for r in rs]
            print(f"{m:<10}{statistics.mean(w):>13.1f}s{min(w):>7.1f}s{max(w):>7.1f}s"
                  f"{statistics.pstdev(w):>7.1f}s{sum(r['collisions'] for r in rs) / len(rs):>12.1f}"
                  f"{sum(r['deadlock'] for r in rs):>8}/{len(rs)}")

    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump({"seed": args.seed, "vehicles": vehicles, "results": results,
                       "runs": {m: rs for m, rs in repeats.items()} if args.runs > 1 else None,
                       "logs": logs}, f, indent=2)
        print(f"\nSaved {args.json}")


if __name__ == "__main__":
    main()
