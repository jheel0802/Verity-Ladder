from datetime import timedelta

from .templates import render, MissingField
from .channels import Channel
from .preferences import PreferenceStore


class Dispatcher:
    """
    Dispatches rendered messages to channels respecting preferences,
    quiet hours, retries, pending queue, and duplicate suppression.
    """

    def __init__(self, channels: dict, preferences: PreferenceStore, clock):
        """
        :param channels: Mapping of channel name -> Channel instance.
        :param preferences: PreferenceStore instance.
        :param clock: Callable returning the current ``datetime``.
        """
        self.channels = channels
        self.preferences = preferences
        self.clock = clock

        self.failures = []          # List of channel names that exhausted retries
        self._pending = []          # Queue of messages held during quiet hours
        self._recent = {}           # (user, rendered_text) -> datetime of last send

    # ---------------------------------------------------------------- dispatch
    def dispatch(self, user, template, context, channels=None):
        """
        Render ``template`` with ``context`` and send to the selected channels.

        :param user: Identifier of the recipient.
        :param template: Template string with ``{placeholders}``.
        :param context: Mapping used for rendering.
        :param channels: Optional list of channel names; defaults to all.
        """
        now = self.clock()
        rendered = render(template, context)

        # Duplicate suppression (10‑minute window)
        key = (user, rendered)
        last_sent = self._recent.get(key)
        if last_sent and now - last_sent < timedelta(minutes=10):
            return
        self._recent[key] = now

        selected = channels if channels is not None else list(self.channels.keys())

        for name in selected:
            channel = self.channels.get(name)
            if channel is None:
                continue

            if self.preferences.is_opted_out(user, name):
                continue

            if self.preferences.is_quiet(user, now):
                # Hold for later delivery
                self._pending.append({
                    "user": user,
                    "channel_name": name,
                    "text": rendered,
                })
                continue

            self._send_with_retry(channel, user, rendered)

    # ----------------------------------------------------------- retry helper
    def _send_with_retry(self, channel: Channel, recipient: str, text: str):
        attempts = 0
        while attempts < 3:
            try:
                channel.send(recipient, text)
                return
            except Exception:
                attempts += 1
        # Record permanent failure
        self.failures.append(getattr(channel, "name", ""))

    # ---------------------------------------------------------------- flush
    def flush_pending(self):
        """Attempt to send all messages that were held during quiet hours."""
        now = self.clock()
        remaining = []

        for item in self._pending:
            user = item["user"]
            if self.preferences.is_quiet(user, now):
                remaining.append(item)
                continue

            channel = self.channels.get(item["channel_name"])
            if channel is None:
                continue

            self._send_with_retry(channel, user, item["text"])

        self._pending = remaining
