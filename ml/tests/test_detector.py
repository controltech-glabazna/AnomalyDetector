"""Alarm delay and z-score."""

from anomaly.detector import AlarmState, ZScoreDetector


def test_alarm_starts_after_3_seconds_and_ends_after_10():
    alarm = AlarmState()
    states = [alarm.update(True) for _ in range(3)]
    assert states == [False, False, True]
    # a short drop below the limit does not end the alarm
    assert all(alarm.update(False) for _ in range(9))
    assert alarm.update(True) is True
    states = [alarm.update(False) for _ in range(10)]
    assert states[-1] is False and all(states[:-1])


def test_alarm_ignores_short_spikes():
    alarm = AlarmState()
    for pattern in ([True, True, False] * 5):
        assert alarm.update(pattern) is False


def test_zscore_reports_jump_but_not_noise():
    det = ZScoreDetector()
    det.prime({"speed": [1500.0] * 59, "pressure": [4.0] * 59, "current": [14.0] * 59,
               "temperature": [60.0] * 59, "rms": [1.5] * 59})
    normal = {"speed": 1500.4, "pressure": 4.01, "current": 14.03, "temperature": 60.04, "rms": 1.51}
    assert det.update(normal)["above"] is False
    jump = dict(normal, temperature=90.0)
    assert det.update(jump)["above"] is True
