from datetime import datetime
from typing import Any, Dict, Set, Tuple

class PreferenceStore:
    """
    Stores per‑user channel opt‑out flags and quiet‑hour windows.
    """

    def __init__(self) -> None:
        # Mapping user -> set of channel names opted out of
        self._opt_out: Dict[Any, Set[str]] = {}
        # Mapping user -> (start_hour, end_hour)
        self._quiet_hours: Dict[Any, Tuple[int, int]] = {}

    def set_opt_out(self, user: Any, channel: str, opted_out: bool = True) -> None:
        """Set or clear an opt‑out for *user* on *channel*."""
        if opted_out:
            self._opt_out.setdefault(user, set()).add(channel)
        else:
            channels = self._opt_out.get(user)
            if channels and channel in channels:
                channels.remove(channel)
                if not channels:
                    del self._opt_out[user]

    def is_opted_out(self, user: Any, channel: str) -> bool:
        """Return ``True`` if *user* has opted out of *channel*."""
        return channel in self._opt_out.get(user, set())

    def set_quiet_hours(self, user: Any, start_hour: int, end_hour: int) -> None:
        """
        Set quiet‑hour window for *user*.
        Hours are inclusive‑start / exclusive‑end in local time.
        ``start_hour == end_hour`` means quiet all day.
        """
        if not (0 <= start_hour <= 23) or not (0 <= end_hour <= 23):
            raise ValueError("Hours must be in 0..23")
        self._quiet_hours[user] = (start_hour, end_hour)

    def is_quiet(self, user: Any, now: datetime) -> bool:
        """Return ``True`` if *user* is currently within quiet hours."""
        if user not in self._quiet_hours:
            return False
        start, end = self._quiet_hours[user]
        if start == end:
            return True  # quiet all day
        hour = now.hour
        if start < end:
            return start <= hour < end
        # Wrap‑around case
        return hour >= start or hour < end
