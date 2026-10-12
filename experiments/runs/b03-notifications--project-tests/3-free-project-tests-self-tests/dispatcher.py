from datetime import datetime, timedelta
from typing import Callable, Dict, List, Optional, Tuple

from .channels import Channel
from .preferences import PreferenceStore
from .templates import MissingField, render


class Dispatcher:
    """
    Dispatches rendered messages to channels respecting preferences,
    quiet hours, retry logic and duplicate suppression.
    """

    def __init__(
        self,
        channels: Dict[str, Channel],
        preferences: PreferenceStore,
        clock: Callable[[], datetime],
    ):
        self.channels = channels
        self.prefs = preferences
        self.clock = clock
        self.failures: List[str] = []          # names of channels that finally failed
        self._pending: List[Tuple[str, str, str]] = []  # (user, channel_name, text)
        self._recent: Dict[Tuple[str, str], datetime] = {}  # (user, text) -> timestamp

    # -----------------------------------------------------------------
    def dispatch(
        self,
        user: str,
        template: str,
        context: dict,
        channels: Optional[List[str]] = None,
    ) -> None:
        now = self.clock()
        rendered = render(template, context)

        # Duplicate suppression (10‑minute window)
        key = (user, rendered)
        last = self._recent.get(key)
        if last and now - last < timedelta(minutes=10):
            return
        self._recent[key] = now

        target_channels = (
            channels if channels is not None else list(self.channels.keys())
        )
        for name in target_channels:
            if name not in self.channels:
                continue
            if self.prefs.is_opt_out(user, name):
                continue
            if self.prefs.is_quiet(user, now):
                self._pending.append((user, name, rendered))
                continue
            self._send_with_retry(user, name, rendered)

    # -----------------------------------------------------------------
    def _send_with_retry(self, user: str, channel_name: str, text: str) -> None:
        channel = self.channels[channel_name]
        attempts = 0
        while attempts < 3:
            try:
                channel.send(user, text)
                return
            except Exception:
                attempts += 1
        # All attempts failed – record the failure.
        if channel_name not in self.failures:
            self.failures.append(channel_name)

    # -----------------------------------------------------------------
    def flush_pending(self) -> None:
        now = self.clock()
        still_pending: List[Tuple[str, str, str]] = []
        for user, name, text in self._pending:
            if self.prefs.is_quiet(user, now):
                still_pending.append((user, name, text))
                continue
            self._send_with_retry(user, name, text)
        self._pending = still_pending
