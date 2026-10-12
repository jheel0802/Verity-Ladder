from datetime import timedelta

from .channels import Channel
from .templates import render, MissingField


class Dispatcher:
    """
    Renders templates and routes messages to channels respecting preferences,
    quiet hours, retry logic, and duplicate suppression.
    """

    def __init__(self, channels: dict, preferences, clock):
        """
        ``channels``: mapping of channel name -> Channel instance.
        ``preferences``: PreferenceStore instance.
        ``clock``: callable returning a ``datetime`` representing the current time.
        """
        self.channels = channels
        self.preferences = preferences
        self.clock = clock
        self.pending = []  # List of (user, channel_name, text) tuples
        self.failures = []  # List of (channel_name, user, text, exception) tuples
        self._sent = {}  # (user, text) -> datetime of last dispatch

    def dispatch(self, user, template, context, channels=None):
        """
        Render ``template`` with ``context`` and send to the selected channels.
        ``channels``: optional iterable of channel names; if omitted, all channels
        are used in the order of ``self.channels``.
        """
        text = render(template, context)
        now = self.clock()

        # Duplicate suppression within 10 minutes
        key = (user, text)
        last_sent = self._sent.get(key)
        if last_sent and now - last_sent < timedelta(minutes=10):
            return
        self._sent[key] = now

        # Resolve channel list
        if channels is None:
            channel_items = list(self.channels.items())
        else:
            channel_items = [(name, self.channels[name]) for name in channels]

        for name, channel in channel_items:
            if self.preferences.is_opted_out(user, name):
                continue

            if self.preferences.is_quiet(user, now):
                self.pending.append((user, name, text))
                continue

            self._attempt_send(channel, name, user, text)

    def flush_pending(self):
        """Attempt to send any pending messages whose quiet period has ended."""
        now = self.clock()
        remaining = []
        for user, name, text in self.pending:
            # Re‑check opt‑out and quiet status at send time
            if self.preferences.is_opted_out(user, name):
                continue
            if self.preferences.is_quiet(user, now):
                remaining.append((user, name, text))
                continue

            channel = self.channels.get(name)
            if channel is None:
                # Unknown channel – skip (should not happen in normal flow)
                continue
            self._attempt_send(channel, name, user, text)

        self.pending = remaining

    def _attempt_send(self, channel: Channel, name: str, user, text):
        """Try to send up to three times; record failure on persistent error."""
        last_exc = None
        for _ in range(3):
            try:
                channel.send(user, text)
                return
            except Exception as exc:
                last_exc = exc
        # All attempts failed
        self.failures.append((name, user, text, last_exc))
