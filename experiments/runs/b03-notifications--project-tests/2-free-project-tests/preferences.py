class PreferenceStore:
    """Stores per‑user opt‑out and quiet‑hour preferences."""

    def __init__(self):
        self._opt_out = {}   # user -> set(channel_name)
        self._quiet = {}     # user -> (start_hour, end_hour)

    # ------------------------------------------------------------------ opt‑out
    def set_opt_out(self, user, channel_name):
        """Mark ``channel_name`` as opted‑out for ``user``."""
        self._opt_out.setdefault(user, set()).add(channel_name)

    def is_opted_out(self, user, channel_name):
        """Return ``True`` if the user has opted out of the channel."""
        return channel_name in self._opt_out.get(user, set())

    # ---------------------------------------------------------------- quiet‑hours
    def set_quiet_hours(self, user, start_hour, end_hour):
        """
        Define quiet hours for ``user``.

        Hours are given in 24‑hour clock integers. The interval may wrap past
        midnight (e.g. start=22, end=7).
        """
        self._quiet[user] = (start_hour, end_hour)

    def is_quiet(self, user, now):
        """Return ``True`` if ``now`` falls inside the user's quiet‑hour window."""
        if user not in self._quiet:
            return False
        start, end = self._quiet[user]
        hour = now.hour
        if start < end:
            return start <= hour < end
        # Wrap‑around case
        return hour >= start or hour < end
