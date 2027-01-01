from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import json
import math
import secrets
import struct
import threading
import time
import urllib.parse
from typing import Any, Optional, Union

from fastapi import HTTPException, Request, status

from .config import SESSION_COOKIE_NAME, SESSION_TTL_SEC, TRUSTED_PROXIES

# Memory-hard scrypt parameters (~64 MiB RAM per hash, ~150 ms on modern CPU)
SCRYPT_N = 65536
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_DKLEN = 32
SCRYPT_MAXMEM = 128 * 1024 * 1024
SCRYPT_MAX_ALLOWED_MEM = 256 * 1024 * 1024

# Legacy PBKDF2 fallback verification limit
PBKDF2_MAX_ITERATIONS = 2_000_000

COMMON_WEAK_PASSWORDS = frozenset(
    {
        "admin123",
        "admin1234",
        "password",
        "password123",
        "12345678",
        "123456789",
        "1234567890",
        "qwerty123",
        "00000000",
        "11111111",
        "tanklevel",
        "tanklevel123",
    }
)

TrustedNetwork = Union[ipaddress.IPv4Network, ipaddress.IPv6Network]


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    digest = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt.encode("utf-8"),
        n=SCRYPT_N,
        r=SCRYPT_R,
        p=SCRYPT_P,
        maxmem=SCRYPT_MAXMEM,
        dklen=SCRYPT_DKLEN,
    ).hex()
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${salt}${digest}"


def _is_power_of_two(val: int) -> bool:
    return val > 0 and (val & (val - 1)) == 0


def verify_password(password: str, stored_hash: str) -> bool:
    if not stored_hash or not isinstance(stored_hash, str):
        return False

    if stored_hash.startswith("scrypt$"):
        try:
            scheme, n_str, r_str, p_str, salt, expected_hex = stored_hash.split("$", 5)
            if scheme != "scrypt":
                return False
            n = int(n_str)
            r = int(r_str)
            p = int(p_str)
            if not (1024 <= n <= 1_048_576 and _is_power_of_two(n)):
                return False
            if not (1 <= r <= 32 and 1 <= p <= 8):
                return False
            if not salt or not expected_hex or len(expected_hex) % 2 != 0:
                return False
            dklen = len(expected_hex) // 2
            if not (16 <= dklen <= 128):
                return False
            est_mem = 128 * r * (n + p + 2)
            if est_mem > SCRYPT_MAX_ALLOWED_MEM:
                return False
            maxmem = min(SCRYPT_MAX_ALLOWED_MEM, max(SCRYPT_MAXMEM, est_mem + 1024 * 1024))
        except (ValueError, AttributeError):
            return False

        try:
            computed = hashlib.scrypt(
                password.encode("utf-8"),
                salt=salt.encode("utf-8"),
                n=n,
                r=r,
                p=p,
                maxmem=maxmem,
                dklen=dklen,
            ).hex()
        except ValueError:
            return False
        return hmac.compare_digest(computed, expected_hex)

    # Legacy PBKDF2-HMAC-SHA256 compatibility
    try:
        scheme, iter_str, salt, expected_hex = stored_hash.split("$", 3)
        if scheme != "pbkdf2_sha256":
            return False
        iterations = int(iter_str)
        if not (1 <= iterations <= PBKDF2_MAX_ITERATIONS):
            return False
    except (ValueError, AttributeError):
        return False

    computed = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt.encode("utf-8"),
        iterations,
    ).hex()
    return hmac.compare_digest(computed, expected_hex)


def needs_rehash(stored_hash: str) -> bool:
    if not stored_hash or not stored_hash.startswith("scrypt$"):
        return True
    try:
        _, n_str, r_str, p_str, _, _ = stored_hash.split("$", 5)
        n = int(n_str)
        r = int(r_str)
        p = int(p_str)
        return n < SCRYPT_N or r < SCRYPT_R or p < SCRYPT_P
    except (ValueError, AttributeError):
        return True


def get_hash_scheme(stored_hash: str) -> str:
    if not stored_hash:
        return "unknown"
    if stored_hash.startswith("scrypt$"):
        try:
            _, n_str, r_str, p_str, _, _ = stored_hash.split("$", 5)
            return f"scrypt (N={int(n_str)}, r={int(r_str)}, p={int(p_str)})"
        except (ValueError, AttributeError):
            return "scrypt"
    if stored_hash.startswith("pbkdf2_sha256$"):
        return "pbkdf2_sha256"
    return "unknown"


def validate_password_strength(password: str) -> str:
    if len(password) < 8:
        raise ValueError("新密碼長度至少需 8 個字元")
    if len(password) > 128:
        raise ValueError("新密碼長度不可超過 128 個字元")
    if password.strip().lower() in COMMON_WEAK_PASSWORDS:
        raise ValueError("此密碼過於常見，請改用更複雜的密碼")

    categories = 0
    if any(ch.islower() for ch in password):
        categories += 1
    if any(ch.isupper() for ch in password):
        categories += 1
    if any(ch.isdigit() for ch in password):
        categories += 1
    if any(not ch.isalnum() for ch in password):
        categories += 1

    if categories < 2:
        raise ValueError("新密碼須至少包含 2 種字元類型（大寫英文、小寫英文、數字或符號）")
    return password


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def create_session_token(secret: str, ttl_sec: int = SESSION_TTL_SEC) -> str:
    now = int(time.time())
    payload = {
        "sub": "admin",
        "iat": now,
        "exp": now + ttl_sec,
        "jti": secrets.token_hex(8),
    }
    payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(secret.encode("utf-8"), payload_b64.encode("ascii"), hashlib.sha256).digest()
    return f"{payload_b64}.{_b64url_encode(sig)}"


def verify_session_token(token: Optional[str], secret: str) -> bool:
    if not token or "." not in token:
        return False
    parts = token.split(".", 1)
    if len(parts) != 2:
        return False
    payload_b64, sig_b64 = parts
    expected_sig = hmac.new(
        secret.encode("utf-8"), payload_b64.encode("ascii"), hashlib.sha256
    ).digest()
    try:
        provided_sig = _b64url_decode(sig_b64)
    except Exception:
        return False
    if not hmac.compare_digest(provided_sig, expected_sig):
        return False
    try:
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
    except Exception:
        return False
    if payload.get("sub") != "admin":
        return False
    exp = payload.get("exp")
    if not isinstance(exp, (int, float)) or time.time() >= exp:
        return False
    return True


def extract_token_from_request(request: Request) -> Optional[str]:
    cookie_token = request.cookies.get(SESSION_COOKIE_NAME)
    if cookie_token:
        return cookie_token
    auth_header = request.headers.get("Authorization", "")
    if auth_header.lower().startswith("bearer "):
        return auth_header[7:].strip() or None
    return None


def is_authenticated(request: Request) -> bool:
    secret = request.app.state.db.get_setting("session_secret")
    if not secret:
        return False
    token = extract_token_from_request(request)
    return verify_session_token(token, secret)


def require_admin(request: Request) -> None:
    if not is_authenticated(request):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="請先輸入管理員密碼解鎖設定",
        )


def parse_trusted_proxies(spec: str) -> Optional[tuple[TrustedNetwork, ...]]:
    """Parse comma-separated CIDRs/IPs. Returns None for '*', () for 'none'/empty."""
    cleaned = (spec or "").strip()
    if not cleaned or cleaned.lower() == "none":
        return ()
    if cleaned == "*":
        return None

    networks: list[TrustedNetwork] = []
    for item in cleaned.split(","):
        token = item.strip()
        if not token:
            continue
        try:
            networks.append(ipaddress.ip_network(token, strict=False))
        except ValueError:
            continue
    return tuple(networks)


def is_trusted_proxy(host: str, networks: Optional[tuple[TrustedNetwork, ...]]) -> bool:
    if host == "testclient":
        return True
    if networks is None:
        return True
    try:
        addr = ipaddress.ip_address(host)
    except ValueError:
        return False
    return any(addr in net for net in networks)


def is_private_or_loopback(ip: str) -> bool:
    if ip == "testclient":
        return True
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return bool(addr.is_private or addr.is_loopback or addr.is_link_local)


def _normalize_ip_token(raw: str) -> Optional[str]:
    token = raw.strip()
    if not token:
        return None
    if token.startswith("[") and "]" in token:
        bracket_end = token.find("]")
        token = token[1:bracket_end]
    elif token.count(":") == 1 and "." in token:
        token = token.rsplit(":", 1)[0]
    try:
        return str(ipaddress.ip_address(token))
    except ValueError:
        return None


def get_client_ip(
    request: Request,
    trusted_proxies: Optional[tuple[TrustedNetwork, ...]] = None,
) -> str:
    peer = request.client.host if (request.client and request.client.host) else "unknown"
    if trusted_proxies is None:
        if hasattr(request.app.state, "trusted_proxies"):
            trusted = request.app.state.trusted_proxies
        else:
            trusted = parse_trusted_proxies(TRUSTED_PROXIES)
    else:
        trusted = trusted_proxies

    if not is_trusted_proxy(peer, trusted):
        return peer

    xff = request.headers.get("x-forwarded-for", "")
    if xff:
        hops = []
        for part in xff.split(","):
            norm = _normalize_ip_token(part)
            if norm is not None:
                hops.append(norm)
        if hops:
            # Walk right-to-left: pick first hop not belonging to trusted proxies
            for hop in reversed(hops):
                if not is_trusted_proxy(hop, trusted):
                    return hop
            # All hops are trusted (e.g., LAN client behind Lucky proxy)
            return hops[0]

    real_ip = _normalize_ip_token(request.headers.get("x-real-ip", ""))
    if real_ip is not None:
        return real_ip

    return peer


class LoginRateLimiter:
    """SQLite-persisted per-IP escalating lockout + global distributed brute-force guard."""

    GLOBAL_KEY = "__global__"

    def __init__(
        self,
        db: Optional[Any] = None,
        max_attempts: int = 5,
        window_sec: int = 600,
        lockout_schedule: tuple[int, ...] = (300, 900, 3600, 86400),
        global_max_attempts: int = 15,
        global_window_sec: int = 600,
        global_lockout_schedule: tuple[int, ...] = (300, 900, 3600, 21600),
        strike_reset_sec: int = 86400,
    ) -> None:
        self.db = db
        self.max_attempts = max_attempts
        self.window_sec = window_sec
        self.lockout_schedule = lockout_schedule
        self.global_max_attempts = global_max_attempts
        self.global_window_sec = global_window_sec
        self.global_lockout_schedule = global_lockout_schedule
        self.strike_reset_sec = strike_reset_sec
        self._lock = threading.Lock()
        self._mem_state: dict[str, dict[str, Any]] = {}
        self._last_prune_at: float = 0.0

    @staticmethod
    def _ip_key(ip: str) -> str:
        return f"ip:{ip}"

    def _get_state(self, scope_key: str) -> Optional[dict[str, Any]]:
        if self.db is not None:
            return self.db.get_rate_state(scope_key)
        row = self._mem_state.get(scope_key)
        return dict(row) if row is not None else None

    def _save_state(
        self,
        scope_key: str,
        failures: list[float],
        strike_count: int,
        locked_until: float,
        updated_at: float,
    ) -> None:
        if self.db is not None:
            self.db.upsert_rate_state(
                scope_key=scope_key,
                failure_timestamps=failures,
                strike_count=strike_count,
                locked_until=locked_until,
                updated_at=updated_at,
            )
        else:
            self._mem_state[scope_key] = {
                "scope_key": scope_key,
                "failure_timestamps": list(failures),
                "strike_count": int(strike_count),
                "locked_until": float(locked_until),
                "updated_at": float(updated_at),
            }

    def _delete_state(self, scope_key: str) -> None:
        if self.db is not None:
            self.db.delete_rate_state(scope_key)
        else:
            self._mem_state.pop(scope_key, None)

    def _check_scope_locked(self, scope_key: str, now: float) -> int:
        row = self._get_state(scope_key)
        if not row:
            return 0
        locked_until = float(row.get("locked_until", 0.0))
        if locked_until > now:
            return int(math.ceil(locked_until - now))
        return 0

    def _record_scope_failure(
        self,
        scope_key: str,
        now: float,
        max_attempts: int,
        window_sec: int,
        schedule: tuple[int, ...],
    ) -> tuple[int, int]:
        row = self._get_state(scope_key)
        prev_failures: list[float] = []
        strike_count = 0
        locked_until = 0.0

        if row:
            updated_at = float(row.get("updated_at", 0.0))
            if now - updated_at <= self.strike_reset_sec:
                strike_count = int(row.get("strike_count", 0))
            prev_failures = [float(ts) for ts in row.get("failure_timestamps", [])]
            locked_until = float(row.get("locked_until", 0.0))

        cutoff = now - window_sec
        attempts = [ts for ts in prev_failures if ts > cutoff]
        attempts.append(now)

        if locked_until > now:
            self._save_state(scope_key, attempts, strike_count, locked_until, now)
            return int(math.ceil(locked_until - now)), len(attempts)

        if len(attempts) >= max_attempts:
            idx = min(strike_count, len(schedule) - 1)
            lock_sec = int(schedule[idx])
            new_locked_until = now + lock_sec
            self._save_state(scope_key, [], strike_count + 1, new_locked_until, now)
            return lock_sec, max_attempts

        self._save_state(scope_key, attempts, strike_count, 0.0, now)
        return 0, len(attempts)

    def _maybe_prune(self, now: float) -> None:
        if now - self._last_prune_at < 300:
            return
        self._last_prune_at = now
        cutoff = now - self.strike_reset_sec
        if self.db is not None:
            self.db.prune_rate_states(cutoff_ts=cutoff, max_rows=2000)
        else:
            expired = [
                k
                for k, v in self._mem_state.items()
                if float(v.get("locked_until", 0.0)) <= now
                and float(v.get("updated_at", 0.0)) < cutoff
            ]
            for k in expired:
                self._mem_state.pop(k, None)

    def check_locked(self, ip: str) -> tuple[int, str]:
        now = time.time()
        with self._lock:
            ip_retry = self._check_scope_locked(self._ip_key(ip), now)
            if ip_retry > 0:
                return ip_retry, "ip"
            if not is_private_or_loopback(ip):
                global_retry = self._check_scope_locked(self.GLOBAL_KEY, now)
                if global_retry > 0:
                    return global_retry, "global"
            return 0, ""

    def record_failure(self, ip: str) -> tuple[int, str, int]:
        now = time.time()
        with self._lock:
            self._maybe_prune(now)
            ip_lock_sec, ip_fail_count = self._record_scope_failure(
                self._ip_key(ip),
                now,
                self.max_attempts,
                self.window_sec,
                self.lockout_schedule,
            )
            global_lock_sec = 0
            if not is_private_or_loopback(ip):
                global_lock_sec, _ = self._record_scope_failure(
                    self.GLOBAL_KEY,
                    now,
                    self.global_max_attempts,
                    self.global_window_sec,
                    self.global_lockout_schedule,
                )

            if ip_lock_sec > 0:
                return ip_lock_sec, "ip", ip_fail_count
            if global_lock_sec > 0:
                return global_lock_sec, "global", ip_fail_count
            return 0, "", ip_fail_count

    def get_recent_failure_level(self, ip: str) -> int:
        now = time.time()
        with self._lock:
            ip_row = self._get_state(self._ip_key(ip))
            global_row = self._get_state(self.GLOBAL_KEY)

            ip_recent = 0
            ip_strikes = 0
            if ip_row:
                cutoff = now - self.window_sec
                ip_recent = sum(1 for ts in ip_row.get("failure_timestamps", []) if ts > cutoff)
                if now - float(ip_row.get("updated_at", 0.0)) <= self.strike_reset_sec:
                    ip_strikes = int(ip_row.get("strike_count", 0))

            global_recent = 0
            if global_row and not is_private_or_loopback(ip):
                g_cutoff = now - self.global_window_sec
                global_recent = sum(
                    1 for ts in global_row.get("failure_timestamps", []) if ts > g_cutoff
                )

            return ip_recent + (ip_strikes * 2) + (global_recent // 3)

    def reset(self, ip: str) -> None:
        with self._lock:
            self._delete_state(self._ip_key(ip))
            self._delete_state(self.GLOBAL_KEY)

    def get_active_lockouts(self) -> list[dict[str, Any]]:
        now = time.time()
        with self._lock:
            if self.db is not None:
                rows = self.db.list_active_lockouts(now)
            else:
                rows = [
                    row
                    for row in self._mem_state.values()
                    if float(row.get("locked_until", 0.0)) > now
                ]

        result: list[dict[str, Any]] = []
        for row in rows:
            scope_key = str(row["scope_key"])
            locked_until = float(row["locked_until"])
            retry_after = max(1, int(math.ceil(locked_until - now)))
            if scope_key == self.GLOBAL_KEY:
                scope = "global"
                target = "外網全域保護"
            else:
                scope = "ip"
                target = scope_key[3:] if scope_key.startswith("ip:") else scope_key
            result.append(
                {
                    "scope": scope,
                    "target": target,
                    "strike_count": int(row.get("strike_count", 0)),
                    "locked_until": locked_until,
                    "retry_after_sec": retry_after,
                }
            )
        result.sort(key=lambda item: item["locked_until"], reverse=True)
        return result

    def clear_all(self) -> int:
        with self._lock:
            if self.db is not None:
                return int(self.db.clear_all_rate_states())
            count = len(self._mem_state)
            self._mem_state.clear()
            return count


def compute_pow_difficulty(failure_level: int, base_difficulty: int = 14) -> int:
    base = max(1, min(20, int(base_difficulty)))
    if failure_level <= 1:
        return base
    if failure_level <= 3:
        return min(20, base + 2)
    if failure_level <= 6:
        return min(20, base + 4)
    return min(20, base + 6)


def has_leading_zero_bits(digest: bytes, bits: int) -> bool:
    if bits <= 0:
        return True
    full_bytes = bits // 8
    rem_bits = bits % 8
    if full_bytes > len(digest):
        return False
    for idx in range(full_bytes):
        if digest[idx] != 0:
            return False
    if rem_bits > 0:
        mask = (0xFF << (8 - rem_bits)) & 0xFF
        if (digest[full_bytes] & mask) != 0:
            return False
    return True


class PowChallengeManager:
    """Single-use HMAC-signed SHA-256 Proof-of-Work (Hashcash) challenges."""

    def __init__(self, max_used_cache: int = 10_000) -> None:
        self._lock = threading.Lock()
        self._used: dict[str, float] = {}
        self.max_used_cache = max_used_cache

    def _prune_used(self, now: float) -> None:
        expired = [cid for cid, exp in self._used.items() if exp <= now]
        for cid in expired:
            self._used.pop(cid, None)
        if len(self._used) > self.max_used_cache:
            overflow = len(self._used) - self.max_used_cache
            for cid, _ in sorted(self._used.items(), key=lambda kv: kv[1])[:overflow]:
                self._used.pop(cid, None)

    def issue(
        self,
        secret: str,
        client_ip: str,
        difficulty: int,
        ttl_sec: int = 120,
    ) -> dict[str, Any]:
        now = int(time.time())
        exp = now + ttl_sec
        payload = {
            "cid": secrets.token_hex(16),
            "ip": client_ip,
            "diff": int(difficulty),
            "iat": now,
            "exp": exp,
        }
        payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
        sig = hmac.new(
            secret.encode("utf-8"),
            b"pow:" + payload_b64.encode("ascii"),
            hashlib.sha256,
        ).digest()
        challenge = f"{payload_b64}.{_b64url_encode(sig)}"
        return {
            "challenge": challenge,
            "difficulty": int(difficulty),
            "expires_at": exp,
        }

    def verify_and_consume(
        self,
        secret: str,
        client_ip: str,
        challenge: Optional[str],
        nonce: Optional[str],
        min_difficulty: int,
    ) -> tuple[bool, str]:
        if not challenge or not nonce or "." not in challenge:
            return False, "missing_pow"
        parts = challenge.split(".", 1)
        if len(parts) != 2:
            return False, "invalid_format"
        payload_b64, sig_b64 = parts

        expected_sig = hmac.new(
            secret.encode("utf-8"),
            b"pow:" + payload_b64.encode("ascii"),
            hashlib.sha256,
        ).digest()
        try:
            provided_sig = _b64url_decode(sig_b64)
        except Exception:
            return False, "invalid_signature"
        if not hmac.compare_digest(provided_sig, expected_sig):
            return False, "invalid_signature"

        try:
            payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        except Exception:
            return False, "invalid_payload"

        cid = payload.get("cid")
        ch_ip = payload.get("ip")
        diff = payload.get("diff")
        exp = payload.get("exp")
        now = time.time()

        if not isinstance(cid, str) or not cid:
            return False, "invalid_cid"
        if not isinstance(exp, (int, float)) or now >= exp:
            return False, "expired"
        if ch_ip != client_ip:
            return False, "ip_mismatch"
        if not isinstance(diff, int) or diff < int(min_difficulty):
            return False, "insufficient_difficulty"

        with self._lock:
            self._prune_used(now)
            if cid in self._used:
                return False, "replayed"
            self._used[cid] = float(exp)

        digest = hashlib.sha256(f"{challenge}:{nonce}".encode("utf-8")).digest()
        if not has_leading_zero_bits(digest, diff):
            return False, "invalid_nonce"
        return True, "ok"


# Standard RFC 6238 TOTP (SHA-1, 6 digits, 30s period)
TOTP_PERIOD_SEC = 30
TOTP_DIGITS = 6


def generate_totp_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode("ascii").rstrip("=")


def build_totp_uri(secret: str, account: str = "admin", issuer: str = "TankLevel") -> str:
    label = urllib.parse.quote(f"{issuer}:{account}")
    params = urllib.parse.urlencode(
        {
            "secret": secret,
            "issuer": issuer,
            "algorithm": "SHA1",
            "digits": str(TOTP_DIGITS),
            "period": str(TOTP_PERIOD_SEC),
        }
    )
    return f"otpauth://totp/{label}?{params}"


def compute_totp(secret: str, step: int) -> str:
    normalized = secret.strip().replace(" ", "").upper()
    padding = "=" * (-len(normalized) % 8)
    key = base64.b32decode(normalized + padding, casefold=True)
    counter = struct.pack(">Q", int(step))
    digest = hmac.new(key, counter, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code_int = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return str(code_int % (10**TOTP_DIGITS)).zfill(TOTP_DIGITS)


def verify_totp(
    secret: str,
    code: str,
    window: int = 1,
    last_used_step: Optional[int] = None,
    now: Optional[float] = None,
) -> tuple[bool, Optional[int]]:
    if not secret or not code:
        return False, None
    cleaned = code.strip().replace(" ", "").replace("-", "")
    if len(cleaned) != TOTP_DIGITS or not cleaned.isdigit():
        return False, None

    current_time = float(now if now is not None else time.time())
    current_step = int(current_time // TOTP_PERIOD_SEC)
    for delta in range(-window, window + 1):
        candidate_step = current_step + delta
        if candidate_step < 0:
            continue
        if last_used_step is not None and candidate_step <= last_used_step:
            continue
        try:
            expected = compute_totp(secret, candidate_step)
        except Exception:
            return False, None
        if hmac.compare_digest(cleaned, expected):
            return True, candidate_step
    return False, None
