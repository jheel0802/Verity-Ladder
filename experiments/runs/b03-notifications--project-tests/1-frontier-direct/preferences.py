"""Per-user notification preference storage."""


class PreferenceStore:
    """Stores opt-outs and quiet-hour windows in memory."""

    def __init__(self):
        self._opt_outs = {}
        self._quiet_hours = {}

    def set_opt_out(self, user, channel):
        """Opt a user out of a named channel."""
        self._opt_outs.setdefault(user, set()).add(channel)

    def is_opted_out(self, user, channel):
        """Return whether a user has opted out of a named channel."""
        return channel in self._opt_outs.get(user, set())

    def set_quiet_hours(self, user, start_hour, end_hour):
        """Set a user's quiet-hours interval."""
        self._validate_hour(start_hour)
        self._validate_hour(end_hour)
        self._quiet_hours[user] = (start_hour, end_hour)

    def is_quiet(self, user, current_time):
        """Return whether current_time falls inside the user's quiet hours."""
        hours = self._quiet_hours.get(user)
        if hours is None:
            return False

        start_hour, end_hour = hours
        hour = current_time.hour

        if start_hour == end_hour:
            return False

        if start_hour < end_hour:
            return start_hour <= hour < end_hour

        return hour >= start_hour or hour < end_hour

    @staticmethod
    def _validate_hour(hour):
        if not isinstance(hour, int) or not 0 <= hour <= 23:
            raise ValueError("quiet-hour values must be integers from 0 through 23")
