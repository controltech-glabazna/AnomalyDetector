"""Rules of the test: an alarm that a healthy machine raises too is false, whenever it comes."""

import numpy as np

from anomaly.evaluate import SETS, Fault, evaluate_faults

BEARING = 2
FAULT = Fault(BEARING, start=1000, end=1300, running=True)


def alarm(*periods):
    on = np.zeros(5000, dtype=bool)
    for start, end in periods:
        on[start : end + 1] = True
    return on


def evaluate(own, twin=()):
    result = evaluate_faults(alarm(*own), [FAULT], alarm(*twin))
    r = result["table"][(BEARING, True)]
    return {"caught": r.during, "delays": r.delays, "after repair": r.after_repair, "covered": r.covered,
            **{k: result[k] for k in ("in_fault", "lingering", "false")}}


def test_alarm_only_with_the_fault_catches_it():
    r = evaluate([(1040, 1350)])
    assert (r["caught"], r["delays"], r["in_fault"], r["false"]) == (1, [40], 1, 0)


def test_the_same_alarm_on_the_healthy_twin_does_not_catch_the_fault():
    r = evaluate([(1040, 1100)], twin=[(1042, 1100)])
    assert (r["caught"], r["in_fault"], r["false"]) == (0, 0, 1)


def test_a_later_alarm_of_its_own_still_catches_the_fault():
    r = evaluate([(1040, 1100), (1200, 1350)], twin=[(1040, 1100)])
    assert (r["caught"], r["delays"], r["false"]) == (1, [200], 1)


def test_alarm_after_a_repair_lingers_only_when_it_is_not_on_the_twin():
    assert evaluate([(1500, 1550)])["lingering"] == 1
    r = evaluate([(1500, 1550)], twin=[(1500, 1550)])
    assert (r["lingering"], r["false"]) == (0, 1)
    r = evaluate([(1330, 1400)], twin=[(1330, 1400)])
    assert (r["after repair"], r["false"]) == (0, 1)


def test_the_twin_alarm_counts_as_the_same_from_5_s_before_it_to_its_end():
    twin = [(1500, 1550)]
    for start, false in ((1494, 0), (1495, 1), (1550, 1), (1551, 0)):
        assert evaluate([(start, 1600)], twin=twin)["false"] == false, start


def test_alarm_running_from_before_covers_the_fault():
    r = evaluate([(900, 1200)])
    assert (r["caught"], r["covered"], r["false"]) == (0, 1, 1)


def test_final_seeds_are_used_nowhere_else():
    def seeds(spec):
        return {seed for _, seed in spec["parts"]} | set(spec.get("start_seeds", []))

    others = set().union(*(seeds(spec) for name, spec in SETS.items() if name != "final")) | {101}
    assert seeds(SETS["final"]).isdisjoint(others)
