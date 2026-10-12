class PreferenceStore:
    def __init__(self): self._out, self._quiet = set(), {}
    def set_opt_out(self, user, channel): self._out.add((user, channel))
    def is_opted_out(self, user, channel): return (user, channel) in self._out
    def set_quiet_hours(self, user, start, end): self._quiet[user] = (start, end)
    def is_quiet(self, user, now):
        if user not in self._quiet: return False
        s, e = self._quiet[user]; h = now.hour
        return s <= h < e if s < e else (h >= s or h < e)
