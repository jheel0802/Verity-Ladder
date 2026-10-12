from datetime import datetime, timedelta

import pytest

from blog.triage_lab.notify import (
    Channel,
    Dispatcher,
    EmailChannel,
    MissingField,
    PreferenceStore,
    SmsChannel,
    render,
)


# Helper clock ---------------------------------------------------------
class Clock:
    def __init__(self, start: datetime):
        self.t = start

    def __call__(self):
        return self.t


def test_render_basic_and_literal_braces():
    assert render("Hello {name}", {"name": "Bob"}) == "Hello Bob"
    assert render("{{Hello}} {x}", {"x": "Y"}) == "{Hello} Y"
    with pytest.raises(MissingField):
        render("Missing {who}", {})


def test_email_and_sms_simple_send():
    e = EmailChannel()
    s = SmsChannel()
    e.send("a@b.c", "msg")
    s.send("123", "short")
    assert e.outbox == [("a@b.c", "msg")]
    assert s.outbox == [("123", "short")]


def test_sms_long_message_is_split():
    s = SmsChannel()
    long = "x" * 350
    s.send("555", long)
    # Expect three parts: (1/3), (2/3), (3/3)
    assert len(s.outbox) == 3
    for i, (rec, part) in enumerate(s.outbox, 1):
        assert rec == "555"
        assert part.startswith(f"({i}/3) ")


def test_opt_out_and_quiet_hours():
    clock = Clock(datetime(2024, 5, 1, 23, 0))
    prefs = PreferenceStore()
    prefs.set_opt_out("u", "sms")
    prefs.set_quiet_hours("u", 22, 7)

    d, email, sms, _, _ = (
        Dispatcher({"email": EmailChannel(), "sms": SmsChannel()}, prefs, clock),
        EmailChannel(),
        SmsChannel(),
        None,
        None,
    )
    # Re‑create dispatcher with proper channel instances
    d = Dispatcher({"email": email, "sms": sms}, prefs, clock)

    d.dispatch("u", "Night", {}, channels=["email", "sms"])
    assert email.outbox == [] and sms.outbox == []  # held due to quiet hours

    clock.t = datetime(2024, 5, 2, 8, 0)
    d.flush_pending()
    assert email.outbox == [("u", "Night")]
    assert sms.outbox == []  # sms was opted‑out


def test_duplicate_suppression_within_10_minutes():
    clock = Clock(datetime(2024, 5, 1, 12, 0))
    d = Dispatcher(
        {"email": EmailChannel()}, PreferenceStore(), clock
    )
    d.dispatch("u", "Hi {name}", {"name": "Bob"})
    assert d.channels["email"].outbox == [("u", "Hi Bob")]

    # Dispatch same message 5 minutes later – should be suppressed
    clock.t += timedelta(minutes=5)
    d.dispatch("u", "Hi {name}", {"name": "Bob"})
    assert len(d.channels["email"].outbox) == 1

    # After 11 minutes a new dispatch should go through
    clock.t += timedelta(minutes=6)
    d.dispatch("u", "Hi {name}", {"name": "Bob"})
    assert len(d.channels["email"].outbox) == 2


def test_retry_and_failure_recording():
    class Flaky(Channel):
        name = "flaky"
        def __init__(self):
            self.attempts = 0
            self.outbox = []

        def send(self, recipient, text):
            self.attempts += 1
            if self.attempts < 3:
                raise RuntimeError("temporary")
            self.outbox.append((recipient, text))

    flaky = Flaky()
    email = EmailChannel()
    d = Dispatcher({"flaky": flaky, "email": email}, PreferenceStore(), Clock(datetime.now()))
    d.dispatch("u", "Test", {})
    # Flaky succeeded on third attempt, no failure recorded
    assert flaky.outbox == [("u", "Test")]
    assert d.failures == []

    # Now a permanently failing channel
    class Down(Channel):
        name = "down"
        def send(self, recipient, text):
            raise RuntimeError("down")

    d = Dispatcher({"down": Down()}, PreferenceStore(), Clock(datetime.now()))
    d.dispatch("u", "Hi", {})
    assert d.failures == ["down"]
