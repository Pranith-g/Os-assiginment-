"""Tests for traffic_semaphore.py.  Run from the repository root:
    python -m unittest discover tests
Each mode runs in real (scaled) time, so the whole suite takes about 10 seconds."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import traffic_semaphore as ts  # noqa: E402


class VehicleInput(unittest.TestCase):
    def test_same_seed_same_vehicles(self):
        self.assertEqual(ts.make_vehicles(7), ts.make_vehicles(7))
        self.assertNotEqual(ts.make_vehicles(7), ts.make_vehicles(8))

    def test_counts_and_ranges(self):
        vs = ts.make_vehicles(7)
        self.assertEqual(len(vs), sum(ts.VEHICLES_PER_DIR.values()))
        for d in ts.DIRS:
            lane = [v for v in vs if v["dir"] == d]
            self.assertEqual(len(lane), ts.VEHICLES_PER_DIR[d])
            self.assertEqual(lane[0]["arrival"], 0.0)          # first car of every lane at t=0
            self.assertEqual([v["arrival"] for v in lane], sorted(v["arrival"] for v in lane))
        for v in vs:
            self.assertTrue(ts.SPEED_KMPH[0] <= v["speed"] <= ts.SPEED_KMPH[1])

    def test_matches_browser_port(self):
        # values produced by ui/src/engine/vehicles.js for seed 7 (Python-compatible RNG)
        vs = {v["id"]: v for v in ts.make_vehicles(7)}
        self.assertEqual(vs["N0"], {"id": "N0", "dir": "N", "arrival": 0.0, "speed": 26.5, "cross": 2.72, "turn": "L"})
        self.assertEqual(vs["E6"], {"id": "E6", "dir": "E", "arrival": 0.0, "speed": 28.5, "cross": 2.53, "turn": "L"})
        self.assertEqual(vs["W21"], {"id": "W21", "dir": "W", "arrival": 9.8, "speed": 35.9, "cross": 2.01, "turn": "L"})


class RightTurns(unittest.TestCase):
    def test_default_is_all_left(self):
        self.assertTrue(all(v["turn"] == "L" for v in ts.make_vehicles(7)))

    def test_mix_keeps_arrivals_and_speeds(self):
        plain, mixed = ts.make_vehicles(7), ts.make_vehicles(7, 0.25)
        strip = lambda vs: [{k: x for k, x in v.items() if k != "turn"} for v in vs]
        self.assertEqual(strip(plain), strip(mixed))
        self.assertTrue(any(v["turn"] == "R" for v in mixed))

    def test_right_turn_path(self):
        self.assertEqual(ts.needs({"dir": "N", "turn": "R"}), (0, 3))
        self.assertEqual(ts.needs({"dir": "N", "turn": "L"}), (0, 1))

    def test_mixed_safe_modes(self):
        vs = ts.make_vehicles(7, 0.25)
        for m in ("ordered", "signal"):
            with self.subTest(mode=m):
                r = ts.Intersection(m, [dict(v) for v in vs]).run()
                self.assertEqual((r["crossed"], r["collisions"], r["deadlock"]), (len(vs), 0, False))


class Fairness(unittest.TestCase):
    def test_jain_index(self):
        self.assertAlmostEqual(ts.jain_index([5, 5, 5, 5]), 1.0)
        self.assertAlmostEqual(ts.jain_index([8, 0, 0, 0]), 0.25)
        self.assertEqual(ts.jain_index([0, 0, 0, 0]), 1.0)


class Modes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        vs = ts.make_vehicles(7)
        cls.res, cls.sims = {}, {}
        for m in ("unsafe", "deadlock", "ordered", "signal"):
            sim = ts.Intersection(m, [dict(v) for v in vs])
            cls.res[m], cls.sims[m] = sim.run(), sim

    def test_unsafe_has_race_condition(self):
        r = self.res["unsafe"]
        self.assertGreater(r["collisions"], 0)
        self.assertEqual(r["crossed"], r["total"])

    def test_naive_order_deadlocks(self):
        r, sim = self.res["deadlock"], self.sims["deadlock"]
        self.assertTrue(r["deadlock"])
        self.assertEqual(r["crossed"], 0)
        chain = sim.deadlock_chain
        self.assertEqual(chain[0], chain[-1])                   # a closed cycle
        self.assertEqual(sorted(v[0] for v in chain[:-1]), ["E", "N", "S", "W"])

    def test_safe_modes(self):
        for m in ("ordered", "signal"):
            with self.subTest(mode=m):
                r = self.res[m]
                self.assertEqual(r["crossed"], r["total"])
                self.assertEqual(r["collisions"], 0)
                self.assertFalse(r["deadlock"])

    def test_signal_is_fairer_than_ordered(self):
        self.assertGreater(self.res["signal"]["fairness"], self.res["ordered"]["fairness"])

    def test_signal_respects_lights(self):
        # every vehicle crossed while its own phase was green
        sim = self.sims["signal"]
        greens = []      # (phase, start) of each green, from the log
        stamp = lambda line: float(line[3:line.index("s]")])    # "[t=  12.3s] ..."
        greens = [(line.split()[3], stamp(line)) for line in sim.log if "= GREEN" in line]
        crossings = [line for line in sim.log if "CROSSED" in line]
        self.assertEqual(len(crossings), len(sim.vehicles))
        for line in crossings:
            vid = line.split()[3]
            cross = next(v["cross"] for v in sim.vehicles if v["id"] == vid)
            entered = stamp(line) - cross                           # logged when it left
            phase = max((g for g in greens if g[1] <= entered + 0.3), key=lambda g: g[1])[0]
            self.assertEqual(phase, ts.PHASE[vid[0]], f"{vid} entered during {phase} green")

if __name__ == "__main__":
    unittest.main()
