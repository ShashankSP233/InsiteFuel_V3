"""Throttles repeated failed sign-ins (password guessing).

Failures are counted per username and per client address over a sliding
window. Once a key reaches its limit, sign-ins for it are refused until its
oldest counted failure leaves the window, even with the right password.
State lives in memory, which suits the single server process the app runs
as; a restart clears it.
"""
import threading
import time
from collections import deque


class LoginGuard:
    def __init__(self, max_failures: int, address_factor: int, window_seconds: float, clock=time.monotonic):
        self.max_failures = max_failures
        self.address_max_failures = max_failures * address_factor
        self.window = window_seconds
        self.clock = clock
        self._failures: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    @staticmethod
    def keys(username: str, address: str | None) -> list[tuple[str, bool]]:
        """(key, is_address) pairs for one attempt."""
        keys = [(f"user:{username.strip().lower()}", False)]
        if address:
            keys.append((f"addr:{address}", True))
        return keys

    def _recent(self, key: str, now: float) -> deque[float]:
        times = self._failures.get(key)
        if times is None:
            return deque()
        while times and times[0] <= now - self.window:
            times.popleft()
        if not times:
            del self._failures[key]
        return times

    def retry_after(self, username: str, address: str | None) -> int:
        """Seconds until a sign-in may be tried again; 0 if it may now."""
        now = self.clock()
        wait = 0.0
        with self._lock:
            for key, is_address in self.keys(username, address):
                limit = self.address_max_failures if is_address else self.max_failures
                times = self._recent(key, now)
                if len(times) >= limit:
                    # Allowed again once enough old failures leave the window.
                    wait = max(wait, times[len(times) - limit] + self.window - now)
        return int(wait) + 1 if wait > 0 else 0

    def record_failure(self, username: str, address: str | None) -> None:
        now = self.clock()
        with self._lock:
            for key, _ in self.keys(username, address):
                self._recent(key, now)
                self._failures.setdefault(key, deque()).append(now)

    def record_success(self, username: str) -> None:
        """A correct password clears that username's count (not the address's)."""
        with self._lock:
            self._failures.pop(self.keys(username, None)[0][0], None)

    def clear(self) -> None:
        with self._lock:
            self._failures.clear()
