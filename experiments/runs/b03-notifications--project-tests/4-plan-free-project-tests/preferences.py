class PreferenceStore:
    """Stores per‑user opt‑out settings and quiet‑hour ranges."""

    def __init__(self):
        # user -> set of channel names they have opted out of
        self._opt_out = {}
        # user -> (start_hour, end_hour) tuple; None means no quiet period
        self._quiet = {}

    def set_opt_out(self, user, channel):
        """Mark ``user`` as opted out of ``channel``."""
        self._opt_out.setdefault(user, set()).add(channel)

    def set_quiet_hours(self, user, start_hour, end_hour):
        """Define quiet hours for ``user``. Hours are 0‑23 inclusive start, exclusive end."""
        if not (0 <= start_hour <= 23 and 0 <= end_hour <= 23):
            raise ValueError("Hours must be between 0 and 23 inclusive")
        # Equal start and end means no quiet period
        if start_hour == end_hour:
            self._quiet.pop(user, None)
        else:
            self._quiet[user] = (start_hour, end_hour)

    def is_opted_out(self, user, channel):
        """Return ``True`` if ``user`` has opted out of ``channel``."""
        return channel in self._opt_out.get(user, set())

    def is_quiet(self, user, when):
        """Return ``True`` if ``when`` falls within ``user``'s quiet‑hour range."""
        if user not in self._quiet:
            return False
        start, end = self._quiet[user]
        hour = when.hour
        if start < end:
            return start <= hour < end
        else:  # wraps midnight
            return hour >= start or hour < end
