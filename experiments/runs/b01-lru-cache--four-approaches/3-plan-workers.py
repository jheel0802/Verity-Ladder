"""AI Triage lab: empty file for "Build feature". Open this file, right-click, Build feature in this file.
Not part of the bug hunt. See TRIAGE_ERRORS.md (Build a feature)."""


class LRUCache:
    def __init__(self, capacity):
        if not isinstance(capacity, int) or isinstance(capacity, bool) or capacity < 1:
            raise ValueError("capacity must be a positive integer")
        self.capacity = capacity
        self._data = OrderedDict()

    def get(self, key, default=None):
        if key in self._data:
            value = self._data.pop(key)
            self._data[key] = value  # re-insert as most-recently used
            return value
        return default

    def put(self, key, value):
        if key in self._data:
            self._data.pop(key)
        elif len(self._data) >= self.capacity:
            self._data.popitem(last=False)  # evict least-recently used
        self._data[key] = value
from collections import OrderedDict
