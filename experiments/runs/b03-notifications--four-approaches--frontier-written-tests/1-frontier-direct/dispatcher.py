"""Notification dispatch coordination."""

from collections.abc import Callable, Iterable, Mapping
from datetime import datetime, timedelta

from .channels import Channel
from .preferences import PreferenceStore
from .templates import render


class Dispatcher:
    """Renders, filters, queues, and delivers notifications."""

    def __init__(
        self,
        channels: Iterable[Channel] | Mapping[str, Channel],
        preferences: PreferenceStore,
        clock: Callable[[], datetime],
    ) -> None:
        if isinstance(channels, Mapping):
            self.channels = dict(channels)
        else:
            self.channels = {
                self._channel_name(channel): channel
                for channel in channels
            }

        self.preferences = preferences
        self.clock = clock
        self.pending: list[tuple[object, str, list[Channel]]] = []
        self.failures: list[tuple[object, str, str]] = []
        self._recent: dict[tuple[object, str], datetime] = {}

    def dispatch(
        self,
        user: object,
        template: str,
        context: Mapping[str, object],
        channels: Iterable[str | Channel] | None = None,
    ) -> bool:
        """Render and dispatch a notification.

        Returns ``False`` when the notification is a duplicate from the last
        ten minutes; otherwise returns ``True``.
        """
        text = render(template, context)
        now = self.clock()
        key = (user, text)
        previous = self._recent.get(key)

        if previous is not None and now - previous < timedelta(minutes=10):
            return False

        self._recent[key] = now
        selected = self._select_channels(channels)
        eligible = [
            channel
            for channel in selected
            if not self.preferences.is_opted_out(
                user, self._channel_name(channel)
            )
        ]

        if not eligible:
            return True

        if self.preferences.is_quiet(user, now):
            self.pending.append((user, text, eligible))
            return True

        self._deliver(user, text, eligible)
        return True

    def flush_pending(self) -> int:
        """Deliver queued notifications whose users are no longer quiet.

        Returns the number of queued notifications released from the queue.
        """
        now = self.clock()
        remaining: list[tuple[object, str, list[Channel]]] = []
        flushed = 0

        for user, text, queued_channels in self.pending:
            if self.preferences.is_quiet(user, now):
                remaining.append((user, text, queued_channels))
                continue

            channels = [
                channel
                for channel in queued_channels
                if not self.preferences.is_opted_out(
                    user, self._channel_name(channel)
                )
            ]
            self._deliver(user, text, channels)
            flushed += 1

        self.pending = remaining
        return flushed

    def _select_channels(
        self, requested: Iterable[str | Channel] | None
    ) -> list[Channel]:
        if requested is None:
            return list(self.channels.values())

        selected: list[Channel] = []
        for item in requested:
            if isinstance(item, str):
                selected.append(self.channels[item])
            else:
                selected.append(item)

        return selected

    def _deliver(
        self, user: object, text: str, channels: Iterable[Channel]
    ) -> None:
        for channel in channels:
            delivered = False

            for _ in range(3):
                try:
                    channel.send(user, text)
                except Exception:
                    continue

                delivered = True
                break

            if not delivered:
                self.failures.append((user, self._channel_name(channel), text))

    @staticmethod
    def _channel_name(channel: Channel) -> str:
        name = getattr(channel, "name", None)
        if isinstance(name, str) and name:
            return name

        class_name = channel.__class__.__name__
        if class_name.endswith("Channel"):
            class_name = class_name[:-7]
        return class_name.lower()
