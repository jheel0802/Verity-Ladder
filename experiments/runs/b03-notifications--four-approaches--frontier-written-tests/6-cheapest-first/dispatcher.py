from datetime import datetime, timedelta
from typing import Callable, Dict, List, Tuple, Optional, Set

from .templates import render, MissingField
from .channels import Channel
from .preferences import PreferenceStore


class Dispatcher:
    """
    Dispatches rendered notifications to channels respecting user preferences,
    quiet hours, retry logic and duplicate suppression.
    """

    def __init__(
        self,
        channels: Dict[str, Channel],
        preferences: PreferenceStore,
        clock: Callable[[], datetime],
    ) -> None:
        self.channels = channels
        self.preferences = preferences
        self.clock = clock

        self._pending: List[Tuple[str, str, str, datetime]] = []  # (user, channel, text, queued_at)
        self.failures: List[Tuple[str, str, str, Exception]] = []  # (user, channel, text, exc)
        self._recent: Dict[Tuple[str, str], datetime] = {}  # (user, text) -> last_sent

    # ------------------------------------------------------------------
    def dispatch(
        self,
        user: str,
        template: str,
        context: dict,
        channels: Optional[Set[str]] = None,
    ) -> None:
        """
        Render ``template`` once and attempt to send it via the selected channels.
        """
        try:
            text = render(template, context)
        except MissingField as exc:
            # Propagate missing field errors – they are programmer mistakes.
            raise exc

        now = self.clock()
        target_channels = (
            set(channels) if channels is not None else set(self.channels.keys())
        )

        for ch_name in target_channels:
            if ch_name not in self.channels:
                continue  # unknown channel – silently ignore

            if self.preferences.is_opted_out(user, ch_name):
                continue

            # Duplicate suppression (10‑minute window)
            recent_key = (user, text)
            last_sent = self._recent.get(recent_key)
            if last_sent and now - last_sent < timedelta(minutes=10):
                continue

            if self.preferences.is_quiet(user, now):
                self._pending.append((user, ch_name, text, now))
                continue

            self._send_with_retry(user, ch_name, text, now)

    # ------------------------------------------------------------------
    def _send_with_retry(
        self, user: str, channel_name: str, text: str, timestamp: datetime
    ) -> None:
        channel = self.channels[channel_name]
        attempts = 0
        while attempts < 3:
            try:
                channel.send(user, text)
                # Record successful send for duplicate suppression
                self._recent[(user, text)] = timestamp
                return
            except Exception as exc:  # pylint: disable=broad-except
                attempts += 1
                if attempts >= 3:
                    self.failures.append((user, channel_name, text, exc))

    # ------------------------------------------------------------------
    def flush_pending(self) -> None:
        """
        Attempt to send all pending messages whose users are no longer in quiet hours.
        """
        now = self.clock()
        still_pending: List[Tuple[str, str, str, datetime]] = []

        for user, ch_name, text, queued_at in self._pending:
            if self.preferences.is_quiet(user, now):
                still_pending.append((user, ch_name, text, queued_at))
                continue

            # Duplicate suppression check against recent sends
            recent_key = (user, text)
            last_sent = self._recent.get(recent_key)
            if last_sent and now - last_sent < timedelta(minutes=10):
                continue

            self._send_with_retry(user, ch_name, text, now)

        self._pending = still_pending
