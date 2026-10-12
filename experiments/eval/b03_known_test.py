"""B-03 known tests: the project's own test suite. Models may see these, and they fix the interface:
EmailChannel() / SmsChannel() with an .outbox list of (recipient, text); PreferenceStore.set_opt_out(user, channel)
and .set_quiet_hours(user, start_hour, end_hour); Dispatcher({name: channel}, preferences, clock) with .failures.
Written from the feature description, before any model ran."""
from datetime import datetime

import pytest

from blog.triage_lab.notify import Channel, Dispatcher, EmailChannel, MissingField, PreferenceStore, SmsChannel, render


class Clock:
    def __init__(self, t):
        self.t = t

    def __call__(self):
        return self.t


def setup(t=datetime(2024, 5, 1, 12, 0)):
    email, sms, prefs, clock = EmailChannel(), SmsChannel(), PreferenceStore(), Clock(t)
    return Dispatcher({"email": email, "sms": sms}, prefs, clock), email, sms, prefs, clock


def test_render_fills_placeholders():
    assert render("Hi {name}", {"name": "Jo"}) == "Hi Jo"


def test_render_unknown_name_raises():
    with pytest.raises(MissingField):
        render("Hi {who}", {})


def test_email_send_goes_to_outbox():
    e = EmailChannel()
    e.send("a@x.com", "hello")
    assert e.outbox == [("a@x.com", "hello")]


def test_short_sms_is_sent_as_is():
    s = SmsChannel()
    s.send("555", "hello")
    assert s.outbox == [("555", "hello")]


def test_dispatch_sends_to_every_channel():
    d, email, sms, prefs, clock = setup()
    d.dispatch("u1", "Hi {name}", {"name": "Jo"})
    assert email.outbox == [("u1", "Hi Jo")] and sms.outbox == [("u1", "Hi Jo")]


def test_opted_out_channel_is_skipped():
    d, email, sms, prefs, clock = setup()
    prefs.set_opt_out("u1", "sms")
    d.dispatch("u1", "Hi", {})
    assert email.outbox and not sms.outbox


def test_quiet_hours_hold_until_flush():
    d, email, sms, prefs, clock = setup(datetime(2024, 5, 1, 23, 0))
    prefs.set_quiet_hours("u1", 22, 7)
    d.dispatch("u1", "Night", {}, channels=["email"])
    assert email.outbox == []
    clock.t = datetime(2024, 5, 2, 8, 0)
    d.flush_pending()
    assert email.outbox == [("u1", "Night")]


def test_failing_channel_is_recorded():
    class Down(Channel):
        name = "down"

        def send(self, recipient, text):
            raise RuntimeError("down")

    email = EmailChannel()
    d = Dispatcher({"down": Down(), "email": email}, PreferenceStore(), Clock(datetime(2024, 5, 1, 12, 0)))
    d.dispatch("u1", "Hi", {})
    assert len(d.failures) == 1 and email.outbox == [("u1", "Hi")]
