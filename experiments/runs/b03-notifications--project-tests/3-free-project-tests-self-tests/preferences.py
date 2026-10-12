from typing import Dict, Set, Tuple


class PreferenceStore:
    """Stores per‑user opt‑out settings and quiet‑hour windows."""

    def __init__(self):
        self._opt_out: Dict[str, Set[str]] = {}
        self._quiet: Dict[str, Tuple[int, int]] = {}

    # Opt‑out handling -------------------------------------------------
    def set_opt_out(self, user: str, channel: str) -> None:
        self._opt_out.setdefault(user, set()).add(channel)

    def is_opt_out(self, user: str, channel: str) -> bool:
        return channel in self._opt_out.get(user, set())

    # Quiet‑hour handling -----------------------------------------------
    def set_quiet_hours(self, user: str, start_hour: int, end_hour: int) -> None:
        self._quiet[user] = (start_hour % 24, end_hour % 24)

    def is_quiet(self, user: str, now) -> bool:
        """Return True if ``now`` falls inside the user's quiet window."""
        if user not in self._quiet:
            return False
        start, end = self._quiet[user]
        hour = now.hour
        if start < end:
            return start <= hour < end
        # Wrap‑around case (e.g., 22 → 7)
        return hour >= start or hour < end
