import pytest
from datetime import datetime, timedelta

from blog.triage_lab.notify import (
    render,
    MissingField,
    EmailChannel,
    SmsChannel,
    PreferenceStore,
    Dispatcher,
)


def test_template_render_basic():
    assert render("Hello {name}", {"name": "Bob"}) == "Hello Bob"


def test_template_render_missing():
    with pytest.raises(MissingField):
        render("Hi {x}", {})


def test_template_render_escaped_braces():
    assert render("{{Hello}} {who}", {"who": "World"}) == "{Hello} World"


def test_sms_split():
    long_text = "x" * 200
    channel = SmsChannel()
    channel.send("123", long_text)
    # Should be split into 2 parts with prefixes
    assert len(SmsChannel.outbox) >= 2
    first = SmsChannel.outbox[-2][1]
    second = SmsChannel.outbox[-1][1]
    assert first.startswith("(1/2) ")
    assert second.startswith("(2/2) ")
    # Ensure total length of each part <=160
    assert len(first) <= 160
    assert len(second) <= 160


def test_dispatcher_basic_and_retry(monkeypatch):
    class FlakyChannel(EmailChannel):
        call = 0

        def send(self, recipient, text):
            FlakyChannel.call += 1
            if FlakyChannel.call < 2:
                raise RuntimeError("fail")
            super().send(recipient, text)

    flaky = FlakyChannel()
    store = PreferenceStore()
    d = Dispatcher({"email": flaky}, store, lambda: datetime(2023, 1, 1, 12, 0))
    d.dispatch("user@example.com", "Msg {n}", {"n": 1})
    # Should succeed after one retry
    assert ("user@example.com", "Msg 1") in EmailChannel.outbox
    assert len(d.failures) == 0


def test_dispatcher_opt_out_and_quiet(monkeypatch):
    store = PreferenceStore()
    store.opt_out("u", "email")
    store.set_quiet("u", 22, 6)  # quiet from 22:00 to 06:00
    email = EmailChannel()
    d = Dispatcher({"email": email}, store, lambda: datetime(2023, 1, 1, 23, 0))
    d.dispatch("u", "Hello {x}", {"x": 5})
    # Opted out -> nothing queued
    assert len(email.outbox) == 0
    # Now enable email and test quiet queuing
    store = PreferenceStore()
    email = EmailChannel()
    d = Dispatcher({"email": email}, store, lambda: datetime(2023, 1, 1, 23, 0))
    store.set_quiet("u", 22, 6)
    d.dispatch("u", "Night {y}", {"y": 9})
    assert len(d.pending) == 1
    # Advance time out of quiet and flush
    d.clock = lambda: datetime(2023, 1, 2, 7, 0)
    d.flush_pending()
    assert ("u", "Night 9") in EmailChannel.outbox
    assert len(d.pending) == 0


def test_dispatcher_duplicate_suppression():
    store = PreferenceStore()
    email = EmailChannel()
    d = Dispatcher({"email": email}, store, lambda: datetime(2023, 1, 1, 12, 0))
    d.dispatch("u", "Hello {x}", {"x": 1})
    # second call within 10 minutes – should be dropped
    d.dispatch("u", "Hello {x}", {"x": 1})
    assert len(EmailChannel.outbox) == 1
    # after 11 minutes, should be sent again
    d.clock = lambda: datetime(2023, 1, 1, 12, 11)
    d.dispatch("u", "Hello {x}", {"x": 1})
    assert len(EmailChannel.outbox) == 2
