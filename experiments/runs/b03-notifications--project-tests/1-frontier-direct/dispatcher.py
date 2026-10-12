"""Notification dispatch coordination."""

from datetime import timedelta

from .templates import render


class Dispatcher:
    """Dispatch rendered notifications through configured channels."""

    def __init__(self, channels, preferences, clock):
        self.channels = dict(channels)
        self.preferences = preferences
        self.clock = clock
        self.failures = []
        self._pending = []
        self._recent = {}

    def dispatch(self, user, template, context, channels=None):
        """Render and dispatch a notification to the selected channels."""
        text = render(template, context)
        now = self.clock()

        if self._is_repeat(user, text, now):
            return

        self._recent[(user, text)] = now
        channel_names = list(self.channels) if channels is None else list(channels)

        for channel_name in channel_names:
            channel = self.channels[channel_name]

            if self.preferences.is_opted_out(user, channel_name):
                continue

            if self.preferences.is_quiet(user, now):
                self._pending.append((user, channel_name, text))
                continue

            self._send(user, channel_name, channel, text)

    def flush_pending(self):
        """Send queued notifications whose recipients are no longer quiet."""
        remaining = []

        for user, channel_name, text in self._pending:
            if self.preferences.is_opted_out(user, channel_name):
                continue

            if self.preferences.is_quiet(user, self.clock()):
                remaining.append((user, channel_name, text))
                continue

            self._send(user, channel_name, self.channels[channel_name], text)

        self._pending = remaining

    def _is_repeat(self, user, text, now):
        previous = self._recent.get((user, text))
        if previous is None:
            return False

        elapsed = now - previous
        return timedelta(0) <= elapsed < timedelta(minutes=10)

    def _send(self, user, channel_name, channel, text):
        last_error = None

        for _ in range(4):
            try:
                channel.send(user, text)
                return
            except Exception as error:
                last_error = error

        self.failures.append((user, channel_name, text, last_error))
