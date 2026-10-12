from datetime import datetime, timedelta
from typing import Any, Callable, Iterable, Mapping, List, Tuple

from .channels import Channel
from .preferences import PreferenceStore
from .templates import render


class Dispatcher:
    """
    Dispatches rendered notifications to channels respecting preferences,
    quiet hours, deduplication, retries and failure recording.
    """

    def __init__(
        self,
        channels: Mapping[str, Channel],
        preferences: PreferenceStore,
        clock: Callable[[], datetime],
    ) -> None:
        self._channels: Mapping[str, Channel] = channels
        self._preferences = preferences
        self._clock = clock
        self.failures: List[Tuple[Any, str, str, Exception]] = []
        self._pending: List[dict] = []  # queued messages during quiet hours
        self._last_sent: dict[Tuple[Any, str], datetime] = {}

    def dispatch(
        self,
        user: Any,
        template: str,
        context: Mapping[str, Any],
        channels: Iterable[str] | None = None,
    ) -> None:
        now = self._clock()
        rendered = render(template, context)

        # Deduplication check
        last = self._last_sent.get((user, rendered))
        if last is not None and now - last < timedelta(minutes=10):
            return
        # Record this dispatch (sent or queued) for future deduplication
        self._last_sent[(user, rendered)] = now

        # Determine which channels to use
        selected = list(channels) if channels is not None else list(self._channels.keys())

        for name in selected:
            if name not in self._channels:
                raise KeyError(name)
            channel = self._channels[name]

            # Opt‑out check
            if self._preferences.is_opted_out(user, name):
                continue

            # Quiet‑hours handling
            if self._preferences.is_quiet(user, now):
                self._pending.append(
                    {
                        "user": user,
                        "channel_name": name,
                        "recipient": user,
                        "text": rendered,
                    }
                )
                continue

            # Normal send with retries
            self._attempt_send(channel, user, rendered)

    def flush_pending(self) -> None:
        """Send any queued messages whose quiet‑hour window has ended."""
        now = self._clock()
        still_pending: List[dict] = []
        for item in self._pending:
            user = item["user"]
            if self._preferences.is_quiet(user, now):
                still_pending.append(item)
                continue
            channel = self._channels.get(item["channel_name"])
            if channel is None:
                # Unknown channel – skip (should not happen)
                continue
            self._attempt_send(channel, item["recipient"], item["text"])
        self._pending = still_pending

    # --------------------------------------------------------------------- #
    # Internal helpers
    # --------------------------------------------------------------------- #

    def _attempt_send(self, channel: Channel, recipient: Any, text: str) -> None:
        attempts = 0
        while attempts < 3:
            try:
                channel.send(recipient, text)
                return
            except Exception as exc:  # pragma: no cover
                attempts += 1
                if attempts >= 3:
                    self.failures.append((recipient, channel.name, text, exc))
                    return
                # otherwise retry
