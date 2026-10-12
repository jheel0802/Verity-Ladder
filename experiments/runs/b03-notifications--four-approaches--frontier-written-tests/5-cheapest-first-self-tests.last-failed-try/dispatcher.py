from datetime import datetime, timedelta
from typing import Dict, List, Optional, Tuple, Set

from .channels import Channel
from .templates import render, MissingField
from .preferences import PreferenceStore


class Dispatcher:
    def __init__(self, channels: Dict[str, Channel],
                 preferences: PreferenceStore,
                 clock):
        self.channels = channels
        self.preferences = preferences
        self.clock = clock
        self.pending: List[Tuple[str, str, str]] = []  # (user, channel_name, text)
        self.failures: List[Tuple[str, str, str, Exception]] = []
        self._recent_sent: Dict[Tuple[str, str], datetime] = {}

    def _is_duplicate(self, user: str, text: str, now: datetime) -> bool:
        key = (user, text)
        ts = self._recent_sent.get(key)
        return ts is not None and now - ts < timedelta(minutes=10)

    def _record_sent(self, user: str, text: str, now: datetime) -> None:
        self._recent_sent[(user, text)] = now

    def dispatch(self, user: str, template: str,
                 context: dict,
                 channels: Optional[Set[str]] = None) -> None:
        now = self.clock()
        try:
            text = render(template, context)
        except MissingField as exc:
            raise exc

        if self._is_duplicate(user, text, now):
            return

        target_channels = channels if channels is not None else set(self.channels.keys())
        for name in target_channels:
            if name not in self.channels:
                continue
            if self.preferences.is_opted_out(user, name):
                continue
            if self.preferences.is_quiet(user, now):
                self.pending.append((user, name, text))
                continue
            self._send_with_retry(user, name, text, now)

    def _send_with_retry(self, user: str, channel_name: str,
                         text: str, now: datetime) -> None:
        channel = self.channels[channel_name]
        attempts = 0
        while attempts < 3:
            try:
                channel.send(user, text)
                self._record_sent(user, text, now)
                return
            except Exception as exc:
                attempts += 1
                if attempts >= 3:
                    self.failures.append((user, channel_name, text, exc))

    def flush_pending(self) -> None:
        now = self.clock()
        still_pending = []
        for user, name, text in self.pending:
            if self.preferences.is_opted_out(user, name):
                continue
            if self.preferences.is_quiet(user, now):
                still_pending.append((user, name, text))
                continue
            if self._is_duplicate(user, text, now):
                continue
            self._send_with_retry(user, name, text, now)
        self.pending = still_pending
