"""AI Triage lab: empty file for "Build feature". Open this file, right-click, Build feature in this file.
Not part of the bug hunt. See TRIAGE_ERRORS.md (Build a feature)."""


class LRUCache:
    """Least Recently Used (LRU) cache.

    Args:
        capacity (int): Maximum number of items the cache can hold. Must be a positive integer.

    Methods:
        get(key, default=None): Return the value for *key* if present, otherwise *default*.
                                 Access counts as a recent use.
        put(key, value): Insert or update *key* with *value*. Evicts the least recently used
                         item when the cache exceeds its capacity.
    """
    def __init__(self, capacity: int):
        if not isinstance(capacity, int) or capacity <= 0:
            raise ValueError("capacity must be a positive integer")
        self._capacity = capacity
        self._data = OrderedDict()

    def get(self, key, default=None):
        """Retrieve *key* from the cache, marking it as recently used."""
        if key in self._data:
            self._data.move_to_end(key)  # mark as most recently used
            return self._data[key]
        return default

    def put(self, key, value):
        """Insert or update *key* with *value*, evicting LRU if necessary."""
        if key in self._data:
            # Update existing key and mark as recently used
            self._data.move_to_end(key)
        self._data[key] = value
        if len(self._data) > self._capacity:
            # popitem(last=False) removes the least recently used item
            self._data.popitem(last=False)
from collections import OrderedDict
