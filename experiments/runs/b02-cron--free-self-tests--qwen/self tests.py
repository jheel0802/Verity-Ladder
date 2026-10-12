import pytest
from datetime import datetime
from blog.triage_lab.feat_targets import parse_cron, next_run, CronSchedule

def test_parse_cron_valid():
    # Test basic parsing
    m, h, dom, mon, dow, dom_r, dow_r = parse_cron("* * * * *")
    assert m == set(range(60))
    assert h == set(range(24))
    assert dom == set(range(1, 32))
    assert mon == set(range(1, 13))
    assert dow == set(range(7))
    assert not dom_r
    assert not dow_r

def test_parse_cron_invalid():
    with pytest.raises(ValueError):
        parse_cron("* * * *") # Too few fields
    with pytest.raises(ValueError):
        parse_cron("60 * * * *") # Minute out of range
    with pytest.raises(ValueError):
        parse_cron("* 24 * * *") # Hour out of range
    with pytest.raises(ValueError):
        parse_cron("* * 0 * *") # Day out of range
    with pytest.raises(ValueError):
        parse_cron("* * * 13 *") # Month out of range
    with pytest.raises(ValueError):
        parse_cron("* * * * 8") # Day of week out of range (0-7)

def test_next_run_basic():
    # Every minute
    after = datetime(2023, 1, 1, 12, 0, 0)
    result = next_run("* * * * *", after)
    assert result == datetime(2023, 1, 1, 12, 1, 0)

def test_next_run_specific_time():
    # At 12:30
    after = datetime(2023, 1, 1, 12, 0, 0)
    result = next_run("30 12 * * *", after)
    assert result == datetime(2023, 1, 1, 12, 30, 0)
    
    after = datetime(2023, 1, 1, 12, 31, 0)
    result = next_run("30 12 * * *", after)
    assert result == datetime(2023, 1, 2, 12, 30, 0)

def test_next_run_ranges_and_lists():
    # Minutes 0-10, 30, 45
    after = datetime(2023, 1, 1, 12, 0, 0)
    result = next_run("0-10,30,45 * * * *", after)
    assert result == datetime(2023, 1, 1, 12, 0, 0)
    
    after = datetime(2023, 1, 1, 12, 11, 0)
    result = next_run("0-10,30,45 * * * *", after)
    assert result == datetime(2023, 1, 1, 12, 30, 0)

def test_next_run_steps():
    # Every 15 minutes
    after = datetime(2023, 1, 1, 12, 0, 0)
    result = next_run("*/15 * * * *", after)
    assert result == datetime(2023, 1, 1, 12, 0, 0)
    
    after = datetime(2023, 1, 1, 12, 1, 0)
    result = next_run("*/15 * * * *", after)
    assert result == datetime(2023, 1, 1, 12, 15, 0)

def test_next_run_names():
    # JAN, MON
    after = datetime(2023, 1, 1, 0, 0, 0)
    result = next_run("0 0 * JAN MON", after)
    # Jan 1, 2023 is a Sunday. Next Monday is Jan 2.
    assert result == datetime(2023, 1, 2, 0, 0, 0)

def test_next_run_dom_dow_logic():
    # When both DOM and DOW are restricted, match if EITHER matches.
    # DOM=1, DOW=1 (Monday)
    # Jan 1, 2023 is Sunday. Jan 2 is Monday.
    # So Jan 1 matches DOM, Jan 2 matches DOW.
    after = datetime(2022, 12, 31, 0, 0, 0)
    result = next_run("0 0 1 * 1", after)
    assert result == datetime(2023, 1, 1, 0, 0, 0) # Matches DOM
    
    after = datetime(2023, 1, 1, 0, 0, 0)
    result = next_run("0 0 1 * 1", after)
    assert result == datetime(2023, 1, 2, 0, 0, 0) # Matches DOW (Monday)
