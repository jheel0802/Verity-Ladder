from typing import Dict, Tuple, Set
from datetime import datetime


class PreferenceStore:
    def __init__(self):
        self._opt_out: Dict[str, Set[str]] = {}
        self._quiet: Dict[str, Tuple[int, int]] = {}

    def opt_out(self, user: str, channel_name: str) -> None:
        self._opt_out.setdefault(user, set()).add(channel_name)

    def is_opted_out(self, user: str, channel_name: str) -> bool:
        return channel_name in self._opt_out.get(user, set())

    def set_quiet(self, user: str, start_hour: int, end_hour: int) -> None:
        self._quiet[user] = (start_hour % 24, end_hour % 24)

    def is_quiet(self, user: str, now: datetime) -> bool:
        if user not in self._quiet:
            return False
        start, end = self._quiet[user]
        hour = now.hour
        if start < end:
            return start <= hour < end
        # wraps past midnight
        return hour >= start or hour < end
