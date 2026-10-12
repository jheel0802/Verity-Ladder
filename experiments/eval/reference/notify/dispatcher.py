from datetime import timedelta
from .templates import render
class Dispatcher:
    def __init__(self, channels, preferences, clock):
        self.channels, self.preferences, self.clock = dict(channels), preferences, clock
        self.pending, self.failures, self._last = [], [], {}
    def dispatch(self, user, template, context, channels=None):
        text = render(template, context)
        now = self.clock()
        last = self._last.get((user, text))
        if last is not None and now - last < timedelta(minutes=10): return
        self._last[(user, text)] = now
        for name in (self.channels if channels is None else channels):
            if self.preferences.is_opted_out(user, name): continue
            if self.preferences.is_quiet(user, now): self.pending.append((user, name, text))
            else: self._send(user, name, text)
    def flush_pending(self):
        now, keep = self.clock(), []
        for user, name, text in self.pending:
            if self.preferences.is_quiet(user, now): keep.append((user, name, text))
            else: self._send(user, name, text)
        self.pending = keep
    def _send(self, user, name, text):
        for _ in range(3):
            try:
                self.channels[name].send(user, text); return
            except Exception as e:
                err = e
        self.failures.append((user, name, text, err))
