"""User notification preference storage."""

from datetime import datetime


class PreferenceStore:
    """Stores per-user channel opt-outs and quiet-hour settings."""

    def __init__(self) -> None:
        self._opt_outs: dict[object, set[str]] = {}
        self._quiet_hours: dict[object, tuple[int, int]] = {}

    def opt_out(self, user: object, channel_name: str) -> None:
        """Disable a channel for a user."""
        self._opt_outs.setdefault(user, set()).add(channel_name)

    def opt_in(self, user: object, channel_name: str) -> None:
        """Enable a channel for a user."""
        opted_out = self._opt_outs.get(user)
        if opted_out is None:
            return

        opted_out.discard(channel_name)
        if not opted_out:
            del self._opt_outs[user]

    def is_opted_out(self, user: object, channel_name: str) -> bool:
        """Return whether a user has disabled a channel."""
        return channel_name in self._opt_outs.get(user, set())

    def set_quiet_hours(self, user: object, start: int, end: int) -> None:
        """Set quiet hours using inclusive start and exclusive end hours."""
        self._validate_hour(start)
        self._validate_hour(end)
        self._quiet_hours[user] = (start, end)

    def clear_quiet_hours(self, user: object) -> None:
        """Remove a user's quiet-hour setting."""
        self._quiet_hours.pop(user, None)

    def is_quiet(self, user: object, when: datetime) -> bool:
        """Return whether a datetime falls within the user's quiet hours."""
        quiet_hours = self._quiet_hours.get(user)
        if quiet_hours is None:
            return False

        start, end = quiet_hours
        if start == end:
            return False

        hour = when.hour
        if start < end:
            return start <= hour < end

        return hour >= start or hour < end

    @staticmethod
    def _validate_hour(hour: int) -> None:
        if not isinstance(hour, int) or not 0 <= hour <= 23:
            raise ValueError("quiet-hour values must be integers from 0 through 23")
