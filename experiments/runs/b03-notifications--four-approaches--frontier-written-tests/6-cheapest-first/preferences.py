from typing import Dict, Set, Tuple


class PreferenceStore:
    """
    Stores per‑user notification preferences:
      * opt‑out channels
      * quiet hours (start_hour, end_hour) – hours are 0‑23 and may wrap past midnight.
    """

    def __init__(self) -> None:
        self._opt_out: Dict[str, Set[str]] = {}
        self._quiet_hours: Dict[str, Tuple[int, int]] = {}

    # Opt‑out management -------------------------------------------------
    def opt_out(self, user: str, channel_name: str) -> None:
        self._opt_out.setdefault(user, set()).add(channel_name)

    def opt_in(self, user: str, channel_name: str) -> None:
        self._opt_out.get(user, set()).discard(channel_name)

    def is_opted_out(self, user: str, channel_name: str) -> bool:
        return channel_name in self._opt_out.get(user, set())

    # Quiet‑hour management -----------------------------------------------
    def set_quiet_hours(self, user: str, start_hour: int, end_hour: int) -> None:
        if not (0 <= start_hour <= 23 and 0 <= end_hour <= 23):
            raise ValueError("Hours must be in 0‑23 range")
        self._quiet_hours[user] = (start_hour, end_hour)

    def clear_quiet_hours(self, user: str) -> None:
        self._quiet_hours.pop(user, None)

    def is_quiet(self, user: str, now) -> bool:
        """Return ``True`` if ``now`` falls inside the user's quiet period."""
        if user not in self._quiet_hours:
            return False
        start, end = self._quiet_hours[user]
        hour = now.hour
        if start <= end:
            return start <= hour < end
        # Wrap‑around case (e.g., 22 → 6)
        return hour >= start or hour < end
